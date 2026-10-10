// Sending mail written in the webmail client.
import fs from 'node:fs';
import path from 'node:path';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import addressparser from 'nodemailer/lib/addressparser/index.js';
import { config } from './config.js';
import { db, newId, now, json } from './db.js';
import { isLocal, resolveLocal, addressOf } from './directory.js';
import { storeMessage, rememberContacts, deleteMessageFiles } from './store.js';
import { enqueueOutbound, outboundMode } from './outbound.js';
import { deliverInbound } from './inbound.js';

const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

/** Accepts ["a@b.c", "Name <x@y.z>", {address,name}] or a comma string; returns [{address,name}]. */
export function parseRecipients(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[,;]/);
  const out = [];
  for (const item of list) {
    if (!item) continue;
    if (typeof item === 'object') { if (item.address) out.push({ address: String(item.address).trim().toLowerCase(), name: String(item.name || '').slice(0, 120) }); continue; }
    for (const p of addressparser(String(item))) if (p.address) out.push({ address: p.address.trim().toLowerCase(), name: p.name || '' });
  }
  const seen = new Set();
  return out.filter((a) => (seen.has(a.address) ? false : seen.add(a.address)));
}

export const htmlToText = (html = '') => html
  .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
  .replace(/<blockquote[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();

export class SendError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function sendMessage(mailbox, body) {
  const to = parseRecipients(body.to);
  const cc = parseRecipients(body.cc);
  const bcc = parseRecipients(body.bcc);
  const all = [...to, ...cc, ...bcc];
  if (!all.length) throw new SendError('Please specify at least one recipient.');
  const bad = all.find((a) => !EMAIL_RE.test(a.address));
  if (bad) throw new SendError(`The address "${bad.address}" in the "To" field was not recognized. Please make sure that all addresses are properly formed.`);

  const local = all.filter((a) => isLocal(a.address));
  const external = all.filter((a) => !isLocal(a.address));
  if (external.length && outboundMode() === 'off') throw new SendError(`This server can only send to @${config.domain} addresses right now.`);
  const targets = new Map();
  for (const a of local) {
    const mb = await resolveLocal(a.address);
    if (!mb) throw new SendError(`Address not found: ${a.address} — there's no ${config.domain} account with that name.`);
    targets.set(mb.sub, mb);
  }

  // Reply / forward context
  const orig = body.reply_to_id ? db.prepare('SELECT * FROM messages WHERE id = ? AND owner = ?').get(body.reply_to_id, mailbox.sub) : null;
  const inReplyTo = orig?.message_id || undefined;
  const references = orig ? [orig.refs, orig.message_id].filter(Boolean).join(' ') : undefined;

  const attachments = [];
  for (const uid of [].concat(body.uploads || [])) {
    const u = db.prepare('SELECT * FROM uploads WHERE id = ? AND owner = ?').get(typeof uid === 'object' ? uid.id : uid, mailbox.sub);
    if (u) attachments.push({ filename: u.filename, contentType: u.content_type, path: path.join(config.dataDir, u.path) });
  }
  for (const aid of [].concat(body.forward_attachments || [])) {
    const a = db.prepare('SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = ? AND m.owner = ?').get(aid, mailbox.sub);
    if (a) attachments.push({ filename: a.filename, contentType: a.content_type, path: path.join(config.dataDir, a.path), cid: a.inline ? a.cid : undefined });
  }

  const html = String(body.html || '').slice(0, 2_000_000);
  const text = body.text ? String(body.text) : htmlToText(html);
  const from = { name: mailbox.name, address: addressOf(mailbox) };
  const opts = {
    from, to, cc, bcc,
    subject: String(body.subject || '').slice(0, 500),
    text, html: html || undefined,
    attachments,
    messageId: `<${newId(18)}@${config.domain}>`,
    inReplyTo, references,
    date: new Date(),
    headers: { 'X-Mailer': 'Mirai Mail' },
    // Meeting invitations from Mirai Calendar (iMIP): { method, content } becomes a text/calendar part.
    ...(body.icalEvent ? { icalEvent: { method: body.icalEvent.method, content: body.icalEvent.content, filename: 'invite.ics' } } : {}),
  };
  const deliveryRaw = await new MailComposer(opts).compile().build(); // Bcc header omitted
  const sentMail = new MailComposer(opts).compile();
  sentMail.keepBcc = true;
  const sentRaw = await sentMail.build();

  const sentId = await storeMessage(mailbox, sentRaw, { folder: 'sent', unread: false, bcc });
  for (const mb of targets.values()) {
    const hdr = `Received: by ${config.hostname} (Mirai Mail) for <${addressOf(mb)}>; ${new Date().toUTCString()}\r\n`;
    await deliverInbound(mb, Buffer.concat([Buffer.from(hdr), deliveryRaw]), { local: true });
  }
  if (external.length) {
    enqueueOutbound({ owner: mailbox.sub, sender: from.address, recipients: external.map((a) => a.address), raw: deliveryRaw, subject: opts.subject });
  }
  rememberContacts(mailbox.sub, all);
  if (orig && body.mode !== 'forward') db.prepare('UPDATE messages SET answered = 1 WHERE id = ?').run(orig.id);
  if (body.draft_id) deleteDraft(mailbox, body.draft_id);
  for (const uid of [].concat(body.uploads || [])) removeUpload(mailbox, typeof uid === 'object' ? uid.id : uid);

  const sent = db.prepare('SELECT id, thread_id FROM messages WHERE id = ?').get(sentId);
  return { id: sent.id, thread_id: sent.thread_id, queued: external.length };
}

// ---------------------------------------------------------------- drafts

export function saveDraft(mailbox, body) {
  const to = parseRecipients(body.to);
  const cc = parseRecipients(body.cc);
  const bcc = parseRecipients(body.bcc);
  const html = String(body.html || '').slice(0, 2_000_000);
  const text = htmlToText(html);
  const draft = { uploads: [].concat(body.uploads || []), reply_to_id: body.reply_to_id || null, forward_attachments: [].concat(body.forward_attachments || []), mode: body.mode || 'new' };
  const existing = body.id && db.prepare(`SELECT * FROM messages WHERE id = ? AND owner = ? AND folder = 'drafts'`).get(body.id, mailbox.sub);
  if (existing) {
    db.prepare(`UPDATE messages SET to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, html_body = ?, text_body = ?, snippet = ?, draft_json = ?, date = ?, has_attachments = ? WHERE id = ?`)
      .run(JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), String(body.subject || ''), html, text, text.replace(/\s+/g, ' ').slice(0, 200), JSON.stringify(draft), now(), draft.uploads.length ? 1 : 0, existing.id);
    return existing.id;
  }
  const orig = draft.reply_to_id && db.prepare('SELECT thread_id FROM messages WHERE id = ? AND owner = ?').get(draft.reply_to_id, mailbox.sub);
  const id = newId();
  db.prepare(`INSERT INTO messages (id, owner, thread_id, folder, from_addr, from_name, to_json, cc_json, bcc_json, subject, snippet, text_body, html_body,
      date, unread, has_attachments, draft_json, created_at) VALUES (?,?,?, 'drafts', ?,?,?,?,?,?,?,?,?,?,0,?,?,?)`)
    .run(id, mailbox.sub, orig?.thread_id || newId(9), addressOf(mailbox), mailbox.name, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc),
      String(body.subject || ''), text.replace(/\s+/g, ' ').slice(0, 200), text, html, now(), draft.uploads.length ? 1 : 0, JSON.stringify(draft), now());
  return id;
}

export function deleteDraft(mailbox, id) {
  db.prepare(`DELETE FROM messages WHERE id = ? AND owner = ? AND folder = 'drafts'`).run(id, mailbox.sub);
}

export function removeUpload(mailbox, id) {
  const u = db.prepare('SELECT * FROM uploads WHERE id = ? AND owner = ?').get(id, mailbox.sub);
  if (!u) return;
  db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
  fs.rm(path.join(config.dataDir, u.path), { force: true }, () => {});
}

export { json, deleteMessageFiles };
