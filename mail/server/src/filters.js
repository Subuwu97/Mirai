// Gmail-style filters and the vacation responder.
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, json, now } from './db.js';
import { addressOf, isLocal, resolveLocal } from './directory.js';
import { enqueueOutbound } from './outbound.js';

const lc = (s) => String(s || '').toLowerCase();
// "a, b" or "a OR b" both mean "either"
const anyOf = (pattern) => lc(pattern).split(/\s*(?:,|\bor\b|\|)\s*/).map((s) => s.trim()).filter(Boolean);

export function messageInfo(parsedOrRow) {
  const p = parsedOrRow;
  if (p.headers) { // mailparser result
    const list = (f) => [].concat(f || []).flatMap((x) => x.value || []).map((a) => `${a.name || ''} <${lc(a.address)}>`);
    return {
      from: list(p.from).join(', '), to: [...list(p.to), ...list(p.cc)].join(', '), subject: p.subject || '',
      text: `${p.subject || ''}\n${p.text || ''}`, attachment: (p.attachments || []).some((a) => !a.related), size: p.size || 0,
      fromAddr: lc(p.from?.value?.[0]?.address), listId: p.headers.get('list-id'),
    };
  }
  const addrs = (j) => json(j).map((a) => `${a.name || ''} <${lc(a.address)}>`);
  return {
    from: `${p.from_name || ''} <${lc(p.from_addr)}>`, to: [...addrs(p.to_json), ...addrs(p.cc_json)].join(', '), subject: p.subject || '',
    text: `${p.subject || ''}\n${p.text_body || ''}`, attachment: !!p.has_attachments, size: p.size || 0, fromAddr: lc(p.from_addr),
  };
}

export function matches(criteria, info) {
  const c = criteria || {};
  let tested = false;
  if (c.from) { tested = true; if (!anyOf(c.from).some((x) => lc(info.from).includes(x))) return false; }
  if (c.to) { tested = true; if (!anyOf(c.to).some((x) => lc(info.to).includes(x))) return false; }
  if (c.subject) { tested = true; if (!anyOf(c.subject).some((x) => lc(info.subject).includes(x))) return false; }
  if (c.has) { tested = true; if (!lc(c.has).split(/\s+/).filter(Boolean).every((w) => lc(info.text).includes(w))) return false; }
  if (c.not) { tested = true; if (lc(c.not).split(/\s+/).filter(Boolean).some((w) => lc(info.text).includes(w))) return false; }
  if (c.attachment) { tested = true; if (!info.attachment) return false; }
  if (c.size_gt) { tested = true; if (!(info.size > Number(c.size_gt) * 1024 * 1024)) return false; }
  if (c.size_lt) { tested = true; if (!(info.size < Number(c.size_lt) * 1024 * 1024)) return false; }
  return tested;
}

/** Returns the merged actions of every filter that matches. */
export function runFilters(owner, info) {
  const out = { labels: [], forwards: [] };
  for (const f of db.prepare('SELECT * FROM filters WHERE owner = ? ORDER BY position, created_at').all(owner)) {
    if (!matches(json(f.criteria, {}), info)) continue;
    const a = json(f.actions, {});
    for (const k of ['skip_inbox', 'mark_read', 'star', 'never_spam', 'spam', 'delete', 'always_important', 'never_important']) if (a[k]) out[k] = true;
    if (a.label) out.labels.push(a.label);
    if (a.forward) out.forwards.push(a.forward);
    out.matched = (out.matched || 0) + 1;
  }
  return out;
}

export async function forwardCopy(mailbox, raw, to) {
  const from = addressOf(mailbox);
  if (lc(to) === lc(from)) return;
  if (isLocal(to)) {
    const mb = await resolveLocal(to);
    if (mb) { const { deliverInbound } = await import('./inbound.js'); await deliverInbound(mb, raw, { local: true, forwarded: true }); }
  } else {
    enqueueOutbound({ owner: mailbox.sub, sender: from, recipients: [lc(to)], raw, subject: 'Forwarded message' });
  }
}

// ---------------------------------------------------------------- vacation responder (RFC 3834 rules)

export function vacationActive(settings) {
  const v = settings?.vacation;
  if (!v?.enabled) return null;
  const t = now();
  if (v.start && t < v.start) return null;
  if (v.end && t > v.end + 864e5 - 1) return null;
  return v;
}

export async function maybeAutoReply(mailbox, parsed, { storeSent }) {
  const settings = json(mailbox.settings, {});
  const v = vacationActive(settings);
  if (!v) return false;
  const h = parsed.headers;
  const sender = lc(parsed.replyTo?.value?.[0]?.address || parsed.from?.value?.[0]?.address);
  const me = lc(addressOf(mailbox));
  if (!sender || sender === me) return false;
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce|notifications?)[@+._-]/i.test(sender)) return false;
  const auto = lc(h.get('auto-submitted'));
  if (auto && auto !== 'no') return false;
  if (/bulk|list|junk/.test(lc(h.get('precedence'))) || h.get('list-id') || h.get('list-unsubscribe')) return false;
  const direct = [].concat(parsed.to || [], parsed.cc || []).flatMap((x) => x.value || []).some((a) => lc(a.address).split('+')[0] === me.split('@')[0] || lc(a.address) === me);
  if (!direct) return false;
  if (v.contactsOnly && !db.prepare('SELECT 1 FROM contacts WHERE owner = ? AND address = ?').get(mailbox.sub, sender)) return false;
  if (v.domainOnly && !sender.endsWith('@' + config.domain)) return false;
  const last = db.prepare('SELECT sent_at FROM vacation_log WHERE owner = ? AND address = ?').get(mailbox.sub, sender);
  if (last && now() - last.sent_at < 4 * 864e5) return false;

  const origId = parsed.messageId;
  const raw = await new MailComposer({
    from: { name: mailbox.name, address: me }, to: sender,
    subject: v.subject || `Re: ${parsed.subject || ''}`.trim(),
    text: v.message || '', html: v.html || undefined,
    inReplyTo: origId, references: [].concat(parsed.references || [], origId || []).join(' ') || undefined,
    messageId: `<${crypto.randomBytes(16).toString('base64url')}@${config.domain}>`,
    headers: { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All', Precedence: 'auto_reply' },
  }).compile().build();
  db.prepare(`INSERT INTO vacation_log (owner, address, sent_at) VALUES (?,?,?) ON CONFLICT(owner, address) DO UPDATE SET sent_at = excluded.sent_at`).run(mailbox.sub, sender, now());
  await storeSent(raw);
  if (isLocal(sender)) {
    const mb = await resolveLocal(sender);
    if (mb) { const { deliverInbound } = await import('./inbound.js'); await deliverInbound(mb, raw, { local: true }); }
  } else enqueueOutbound({ owner: mailbox.sub, sender: me, recipients: [sender], raw, subject: v.subject || 'Auto-reply' });
  return true;
}
