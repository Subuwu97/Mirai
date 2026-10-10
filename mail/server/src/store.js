// Storing messages: parse raw MIME, save attachments, thread conversations, push live updates.
import fs from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { config } from './config.js';
import { db, now, newId, relPath } from './db.js';

// ---------------------------------------------------------------- live updates (SSE for webmail, events for IMAP IDLE)
import { EventEmitter } from 'node:events';
export const bus = new EventEmitter();
bus.setMaxListeners(0);
const listeners = new Map(); // sub -> Set<res>

export function subscribe(sub, req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  if (!listeners.has(sub)) listeners.set(sub, new Set());
  listeners.get(sub).add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); listeners.get(sub)?.delete(res); });
}

export function notify(sub, event, data = {}) {
  for (const res of listeners.get(sub) || []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  bus.emit('change', sub);
}

// ---------------------------------------------------------------- helpers
const addrList = (field) => (field?.value || []).filter((a) => a.address).map((a) => ({ address: a.address.toLowerCase(), name: a.name || '' }));
const flattenGroups = (field) => [].concat(field || []).flatMap((f) => addrList(f).concat((f?.value || []).flatMap((g) => addrList({ value: g.group || [] }))));

export function makeSnippet(text = '') {
  return text.split('\n').filter((l) => !l.startsWith('>')).join(' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function normSubject(s = '') {
  return s.replace(/^((re|fw|fwd|aw|sv|tr)(\[\d+\])?:\s*)+/i, '').trim().toLowerCase();
}

/** Finds the conversation a message belongs to via Message-ID / In-Reply-To / References. */
export function threadFor(owner, { messageId, inReplyTo, references }) {
  const ids = [].concat(references || [], inReplyTo || []).flatMap((r) => String(r).split(/\s+/)).filter(Boolean);
  if (messageId) ids.push(messageId);
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const hit = db.prepare(`SELECT thread_id FROM messages WHERE owner = ? AND message_id IN (${ph}) ORDER BY date DESC LIMIT 1`).get(owner, ...ids);
    if (hit) return hit.thread_id;
    // Also catch replies that arrived before the message they reply to.
    const rev = messageId && db.prepare(`SELECT thread_id FROM messages WHERE owner = ? AND (in_reply_to = ? OR refs LIKE ?) LIMIT 1`).get(owner, messageId, `%${messageId}%`);
    if (rev) return rev.thread_id;
  }
  return newId(9);
}

export function rememberContacts(owner, people) {
  const up = db.prepare(`INSERT INTO contacts (owner, address, name, count, last_used) VALUES (?,?,?,1,?)
    ON CONFLICT(owner, address) DO UPDATE SET count = count + 1, last_used = excluded.last_used, name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END`);
  for (const p of people) if (p.address) up.run(owner, p.address.toLowerCase(), p.name || '', now());
}

/**
 * Saves a raw RFC 5322 message into a mailbox folder.
 * opts: { folder, unread, bcc (array, for sent copies), authResults }
 */
export async function storeMessage(mailbox, raw, opts = {}) {
  const parsed = opts.parsed || await simpleParser(raw, { skipTextToHtml: true, skipImageLinks: true, keepCidLinks: true });
  const id = newId();
  const owner = mailbox.sub;
  const rawRel = `raw/${owner}/${id}.eml`;
  fs.mkdirSync(path.join(config.dataDir, 'raw', owner), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, rawRel), raw);

  const from = addrList(parsed.from)[0] || { address: '', name: '' };
  const to = flattenGroups(parsed.to);
  const cc = flattenGroups(parsed.cc);
  const bcc = opts.bcc || flattenGroups(parsed.bcc);
  const refs = [].concat(parsed.references || []);
  const text = parsed.text || (parsed.html ? String(parsed.html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ') : '');
  const atts = (parsed.attachments || []).filter((a) => a.content);
  const visible = atts.filter((a) => !(a.related || a.contentDisposition === 'inline') || !a.cid);
  const thread = threadFor(owner, { messageId: parsed.messageId, inReplyTo: parsed.inReplyTo, references: refs });
  // Header dates only have 1-second precision; for mail created just now use the exact time so replies sort after what they answer.
  const hdr = parsed.date && !isNaN(parsed.date) ? parsed.date.getTime() : null;
  const date = !hdr || Math.abs(now() - hdr) < 5000 ? now() : Math.min(hdr, now() + 3600e3);

  db.prepare(`INSERT INTO messages (id, owner, thread_id, folder, message_id, in_reply_to, refs, from_addr, from_name, to_json, cc_json, bcc_json,
      reply_to, subject, snippet, text_body, html_body, date, size, has_attachments, unread, auth_results, raw_path, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, owner, thread, opts.folder || 'inbox', parsed.messageId || null, parsed.inReplyTo || null, refs.join(' ') || null,
    from.address, from.name, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), parsed.replyTo?.text || null,
    parsed.subject || '', makeSnippet(text), text.slice(0, 500_000), parsed.html ? String(parsed.html).slice(0, 2_000_000) : null,
    date, raw.length, visible.length ? 1 : 0, opts.unread === false ? 0 : 1, opts.authResults || null, rawRel, now(),
  );

  if (atts.length) {
    const dir = path.join(config.dataDir, 'attachments', id);
    fs.mkdirSync(dir, { recursive: true });
    const ins = db.prepare('INSERT INTO attachments (id, message_id, filename, content_type, size, cid, inline, path) VALUES (?,?,?,?,?,?,?,?)');
    for (const a of atts) {
      const aid = newId(8);
      const file = path.join(dir, aid);
      fs.writeFileSync(file, a.content);
      ins.run(aid, id, (a.filename || `attachment-${aid}`).slice(0, 200), a.contentType || 'application/octet-stream', a.size || a.content.length,
        a.cid || null, a.cid && (a.related || a.contentDisposition === 'inline') ? 1 : 0, relPath(file));
    }
  }

  if ((opts.folder || 'inbox') === 'inbox' && !opts.quiet) {
    notify(owner, 'new', { id, thread_id: thread, from: from.name || from.address, subject: parsed.subject || '(no subject)', snippet: makeSnippet(text) });
  } else notify(owner, 'changed');
  return id;
}

export function deleteMessageFiles(rows) {
  for (const r of rows) {
    if (r.raw_path) fs.rm(path.join(config.dataDir, r.raw_path), { force: true }, () => {});
    fs.rm(path.join(config.dataDir, 'attachments', r.id), { recursive: true, force: true }, () => {});
  }
}

// Trash and spam empty themselves after 30 days, like Gmail.
setInterval(() => {
  const old = db.prepare(`SELECT id, raw_path FROM messages WHERE folder IN ('trash','spam') AND COALESCE(trashed_at, created_at) < ?`).all(now() - 30 * 864e5);
  if (!old.length) return;
  deleteMessageFiles(old);
  const del = db.prepare('DELETE FROM messages WHERE id = ?');
  db.transaction(() => old.forEach((r) => del.run(r.id)))();
}, 6 * 3600e3).unref();
