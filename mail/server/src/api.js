import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, now, newId, json, relPath } from './db.js';
import { requireUser } from './auth.js';
import { addressOf, searchDirectory } from './directory.js';
import { subscribe, notify, deleteMessageFiles } from './store.js';
import { sendMessage, saveDraft, deleteDraft, removeUpload, SendError, parseRecipients } from './compose.js';
import { outboundMode, queueSize } from './outbound.js';
import { train } from './spam.js';
import { matches, messageInfo } from './filters.js';
import { suiteFetch, suiteJson, suiteEnabled, SuiteError } from './suite.js';
import { isCalendarAttachment, parseInvite } from './invite.js';
import { Readable } from 'node:stream';

import { notifier } from './notify.js';
export const api = express.Router();

// The bell: notifications from every app, kept by Mirai Account.
notifier.routes(api, { subOf: (req) => req.mailbox?.sub });

const FOLDERS = ['inbox', 'starred', 'snoozed', 'important', 'sent', 'drafts', 'all', 'spam', 'trash'];
const NOT_JUNK = `folder NOT IN ('trash','spam')`;

// ---------------------------------------------------------------- account

api.get('/me', (req, res) => {
  const base = { accountsUrl: config.accountsUrl, domain: config.domain, outbound: outboundMode(),
    suite: suiteEnabled() ? { cloudUrl: config.cloudUrl, calendarUrl: config.calendarUrl, contactsUrl: config.contactsUrl } : null };
  if (!req.mailbox) return res.json({ ...base, mailbox: null });
  const m = req.mailbox;
  res.json({ ...base, mailbox: { address: addressOf(m), name: m.name, picture: m.picture, signature: m.signature, settings: json(m.settings, {}) } });
});

api.use(requireUser);

api.patch('/settings', (req, res) => {
  const m = req.mailbox;
  const settings = { ...json(m.settings, {}), ...(req.body.settings || {}) };
  const allowed = { images: ['ask', 'always'], undo: [0, 5, 10, 20, 30], density: ['default', 'comfortable', 'compact'], conversation: [true, false] };
  const prevVacation = JSON.stringify(json(m.settings, {}).vacation || null);
  for (const [k, v] of Object.entries(settings)) if (k !== 'vacation' && (!allowed[k] || !allowed[k].includes(v))) delete settings[k];
  if (settings.vacation) {
    const v = settings.vacation;
    settings.vacation = {
      enabled: !!v.enabled, start: Number(v.start) || null, end: Number(v.end) || null,
      subject: String(v.subject || '').slice(0, 200), message: String(v.message || '').slice(0, 10000),
      contactsOnly: !!v.contactsOnly, domainOnly: !!v.domainOnly,
    };
    // A changed responder starts fresh: everyone gets the new reply once.
    if (JSON.stringify(settings.vacation) !== prevVacation) db.prepare('DELETE FROM vacation_log WHERE owner = ?').run(m.sub);
  }
  db.prepare('UPDATE mailboxes SET signature = ?, settings = ? WHERE sub = ?')
    .run(req.body.signature !== undefined ? String(req.body.signature).slice(0, 10000) : m.signature, JSON.stringify(settings), m.sub);
  res.json({ ok: true });
});

api.get('/events', (req, res) => subscribe(req.mailbox.sub, req, res));

api.get('/counts', (req, res) => {
  const o = req.mailbox.sub;
  const one = (sql) => db.prepare(sql).get(o).n;
  const labels = db.prepare(`SELECT l.id, COUNT(DISTINCT m.thread_id) n FROM labels l LEFT JOIN message_labels ml ON ml.label_id = l.id
    LEFT JOIN messages m ON m.id = ml.message_id AND m.unread = 1 AND m.${NOT_JUNK} WHERE l.owner = ? GROUP BY l.id`).all(o);
  res.json({
    inbox: one(`SELECT COUNT(DISTINCT thread_id) n FROM messages WHERE owner = ? AND folder = 'inbox' AND unread = 1`),
    drafts: one(`SELECT COUNT(*) n FROM messages WHERE owner = ? AND folder = 'drafts'`),
    spam: one(`SELECT COUNT(DISTINCT thread_id) n FROM messages WHERE owner = ? AND folder = 'spam' AND unread = 1`),
    outbox: db.prepare('SELECT COUNT(*) n FROM outbound WHERE owner = ?').get(o).n,
    labels: Object.fromEntries(labels.map((l) => [l.id, l.n])),
  });
});

// ---------------------------------------------------------------- search (Gmail-style operators)

function parseQuery(q, owner) {
  const where = [];
  const params = [];
  let folder = null;
  const tokens = String(q || '').match(/(\w+:"[^"]*"|\w+:\S+|"[^"]*"|\S+)/g) || [];
  for (const raw of tokens) {
    const m = raw.match(/^(\w+):(.*)$/);
    const val = (m ? m[2] : raw).replace(/^"|"$/g, '').toLowerCase();
    const op = m?.[1].toLowerCase();
    const like = `%${val.replace(/[%_]/g, '')}%`;
    if (op === 'from') { where.push('(lower(from_addr) LIKE ? OR lower(from_name) LIKE ?)'); params.push(like, like); }
    else if (op === 'to') { where.push('(lower(to_json) LIKE ? OR lower(cc_json) LIKE ? OR lower(bcc_json) LIKE ?)'); params.push(like, like, like); }
    else if (op === 'subject') { where.push('lower(subject) LIKE ?'); params.push(like); }
    else if (op === 'has' && val === 'attachment') where.push('has_attachments = 1');
    else if (op === 'is' && val === 'unread') where.push('unread = 1');
    else if (op === 'is' && val === 'read') where.push('unread = 0');
    else if (op === 'is' && val === 'starred') where.push('starred = 1');
    else if (op === 'is' && val === 'important') where.push('important = 1');
    else if (op === 'in' && FOLDERS.includes(val)) folder = val;
    else if (op === 'label') { where.push(`id IN (SELECT ml.message_id FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE l.owner = ? AND lower(l.name) = ?)`); params.push(owner, val); }
    else if ((op === 'after' || op === 'before') && !isNaN(Date.parse(val.replace(/\//g, '-')))) { where.push(`date ${op === 'after' ? '>=' : '<'} ?`); params.push(Date.parse(val.replace(/\//g, '-'))); }
    else if (op === 'newer_than' || op === 'older_than') {
      const n = parseInt(val, 10); const unit = { d: 864e5, w: 6048e5, m: 2592e6, y: 31536e6 }[val.slice(-1)];
      if (n && unit) { where.push(`date ${op === 'newer_than' ? '>=' : '<'} ?`); params.push(now() - n * unit); }
    } else if (val) {
      where.push('(lower(subject) LIKE ? OR lower(text_body) LIKE ? OR lower(from_addr) LIKE ? OR lower(from_name) LIKE ? OR lower(to_json) LIKE ?)');
      params.push(like, like, like, like, like);
    }
  }
  return { where, params, folder };
}

function folderCond(folder, labelId) {
  if (labelId) return { sql: `id IN (SELECT message_id FROM message_labels WHERE label_id = ?) AND ${NOT_JUNK}`, params: [labelId] };
  switch (folder) {
    case 'starred': return { sql: `starred = 1 AND ${NOT_JUNK}`, params: [] };
    case 'important': return { sql: `important = 1 AND ${NOT_JUNK}`, params: [] };
    case 'all': return { sql: `folder NOT IN ('trash','spam','drafts')`, params: [] };
    case 'search': return { sql: `folder NOT IN ('trash','spam')`, params: [] };
    default: return { sql: 'folder = ?', params: [folder] };
  }
}

function labelsFor(ids) {
  if (!ids.length) return {};
  const rows = db.prepare(`SELECT ml.message_id, l.id, l.name, l.color FROM message_labels ml JOIN labels l ON l.id = ml.label_id WHERE ml.message_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const out = {};
  for (const r of rows) (out[r.message_id] ||= []).push({ id: r.id, name: r.name, color: r.color });
  return out;
}

// ---------------------------------------------------------------- thread list

api.get('/threads', (req, res) => {
  const o = req.mailbox.sub;
  const me = addressOf(req.mailbox);
  const limit = 50;
  const page = Math.max(0, Number(req.query.page) || 0);
  const label = typeof req.query.label === 'string' ? req.query.label : null;
  const parsed = parseQuery(req.query.q, o);
  let folder = parsed.folder || (req.query.q ? 'search' : (FOLDERS.includes(req.query.folder) ? req.query.folder : 'inbox'));
  const fc = folderCond(folder, parsed.folder ? null : label);
  const cond = [`owner = ?`, fc.sql, ...parsed.where].join(' AND ');
  const params = [o, ...fc.params, ...parsed.params];

  const total = db.prepare(`SELECT COUNT(DISTINCT thread_id) n FROM messages WHERE ${cond}`).get(...params).n;
  const groups = db.prepare(`SELECT thread_id, MAX(MAX(date, COALESCE(bumped_at, 0))) last FROM messages WHERE ${cond} GROUP BY thread_id ORDER BY last DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, page * limit);

  const scope = folder === 'trash' ? `folder = 'trash'` : folder === 'spam' ? `folder = 'spam'` : NOT_JUNK;
  const items = groups.map((g) => {
    const msgs = db.prepare(`SELECT id, folder, from_addr, from_name, to_json, subject, snippet, date, unread, starred, important, has_attachments, snoozed_until
      FROM messages WHERE owner = ? AND thread_id = ? AND ${scope} ORDER BY date ASC`).all(o, g.thread_id);
    const inView = db.prepare(`SELECT id, subject, snippet, date, folder, to_json FROM messages WHERE owner = ? AND thread_id = ? AND ${cond.replace(/^owner = \? AND /, '')} ORDER BY date DESC LIMIT 1`)
      .get(o, g.thread_id, ...params.slice(1));
    const latest = inView || msgs[msgs.length - 1];
    const senders = [];
    for (const m of msgs) {
      const who = m.folder === 'drafts' ? null : m.from_addr === me ? 'me' : (m.from_name || m.from_addr.split('@')[0]);
      if (who && !senders.some((s) => s.name === who)) senders.push({ name: who, unread: !!m.unread });
    }
    if (!senders.length && msgs.some((m) => m.folder !== 'drafts')) senders.push({ name: '(unknown sender)', unread: msgs.some((m) => m.unread) });
    const sentOnly = msgs.every((m) => m.from_addr === me);
    const firstTo = json(latest?.to_json)[0];
    return {
      id: g.thread_id,
      subject: (msgs.find((m) => m.subject) || latest || {}).subject || '',
      snippet: latest?.snippet || '',
      date: g.last,
      count: msgs.filter((m) => m.folder !== 'drafts').length,
      unread: msgs.some((m) => m.unread),
      starred: msgs.some((m) => m.starred),
      important: msgs.some((m) => m.important),
      attachments: msgs.some((m) => m.has_attachments),
      has_draft: msgs.some((m) => m.folder === 'drafts'),
      draft_id: folder === 'drafts' ? latest?.id : undefined,
      snoozed_until: msgs.reduce((m, x) => Math.max(m, x.snoozed_until || 0), 0) || null,
      senders: folder === 'sent' || folder === 'drafts' || (sentOnly && senders.length)
        ? [{ name: firstTo ? `To: ${firstTo.name || firstTo.address}` : '(no recipients)', unread: false }]
        : senders,
      folders: [...new Set(msgs.map((m) => m.folder))],
      labels: Object.values(labelsFor(msgs.map((m) => m.id))).flat().filter((l, i, a) => a.findIndex((x) => x.id === l.id) === i),
    };
  });
  res.json({ items, total, page, page_size: limit, folder });
});

// ---------------------------------------------------------------- one conversation

function messageOut(m, me, labels) {
  const atts = db.prepare('SELECT id, filename, content_type, size, cid, inline FROM attachments WHERE message_id = ?').all(m.id);
  let html = m.html_body;
  if (html) {
    for (const a of atts) if (a.cid) html = html.split(`cid:${a.cid}`).join(`/api/attachments/${a.id}`);
    html = html.replace(/<meta[^>]+http-equiv[^>]*>/gi, '').replace(/<base[^>]*>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  }
  const draft = m.folder === 'drafts' ? json(m.draft_json, {}) : null;
  const icsAtt = atts.find(isCalendarAttachment);
  const inv = icsAtt && m.folder !== 'drafts' ? parseInvite(db.prepare('SELECT path FROM attachments WHERE id = ?').get(icsAtt.id).path) : null;
  return {
    id: m.id, thread_id: m.thread_id, folder: m.folder, message_id: m.message_id,
    from: { address: m.from_addr, name: m.from_name }, to: json(m.to_json), cc: json(m.cc_json),
    bcc: m.from_addr === me ? json(m.bcc_json) : [], reply_to: m.reply_to,
    subject: m.subject, snippet: m.snippet, text: m.text_body, html, date: m.date,
    unread: !!m.unread, starred: !!m.starred, important: !!m.important, is_me: m.from_addr === me,
    auth: m.auth_results ? json(m.auth_results, null) : null,
    spam: m.folder === 'spam' && m.spam_json ? json(m.spam_json, null) : null,
    snoozed_until: m.snoozed_until,
    attachments: atts.filter((a) => !a.inline || !html?.includes(`/api/attachments/${a.id}`))
      // The unnamed text/calendar body part of an invitation is shown as the invitation card, not as a file.
      .filter((a) => !(isCalendarAttachment(a) && /^attachment-/.test(a.filename) && atts.some((b) => b !== a && isCalendarAttachment(b))))
      .map((a) => ({ ...a, url: `/api/attachments/${a.id}` })),
    labels: labels[m.id] || [],
    invite: inv && { ...inv, ics: undefined, attachment_id: icsAtt.id },
    draft: draft && { ...draft, uploads: (draft.uploads || []).map((u) => db.prepare('SELECT id, filename, size, content_type FROM uploads WHERE id = ?').get(typeof u === 'object' ? u.id : u)).filter(Boolean) },
  };
}

api.get('/threads/:id', (req, res) => {
  const o = req.mailbox.sub;
  const folder = req.query.folder;
  const scope = folder === 'trash' ? `folder = 'trash'` : folder === 'spam' ? `folder = 'spam'` : NOT_JUNK;
  const rows = db.prepare(`SELECT * FROM messages WHERE owner = ? AND thread_id = ? AND ${scope} ORDER BY date ASC`).all(o, req.params.id);
  if (!rows.length) return res.status(404).json({ error: 'not_found' });
  const me = addressOf(req.mailbox);
  const labels = labelsFor(rows.map((r) => r.id));
  const unreadIds = rows.filter((r) => r.unread).map((r) => r.id);
  if (unreadIds.length && req.query.peek !== '1') {
    db.prepare(`UPDATE messages SET unread = 0 WHERE owner = ? AND thread_id = ? AND ${scope}`).run(o, req.params.id);
    notify(o, 'changed');
  }
  res.json({
    id: req.params.id,
    subject: (rows.find((r) => r.subject) || rows[0]).subject,
    folders: [...new Set(rows.map((r) => r.folder))],
    labels: Object.values(labels).flat().filter((l, i, a) => a.findIndex((x) => x.id === l.id) === i),
    messages: rows.map((r) => ({ ...messageOut(r, me, labels), was_unread: unreadIds.includes(r.id) })),
  });
});

// ---------------------------------------------------------------- bulk actions

api.post('/actions', (req, res) => {
  const o = req.mailbox.sub;
  const { action, label_id: labelId } = req.body;
  const ctx = req.body.folder;
  let ids = [];
  if (Array.isArray(req.body.message_ids) && req.body.message_ids.length) {
    ids = db.prepare(`SELECT id FROM messages WHERE owner = ? AND id IN (${req.body.message_ids.map(() => '?').join(',')})`).all(o, ...req.body.message_ids).map((r) => r.id);
  } else if (Array.isArray(req.body.thread_ids) && req.body.thread_ids.length) {
    const scope = ctx === 'trash' ? `folder = 'trash'` : ctx === 'spam' ? `folder = 'spam'` : ctx === 'drafts' ? `folder = 'drafts'` : NOT_JUNK;
    ids = db.prepare(`SELECT id FROM messages WHERE owner = ? AND ${scope} AND thread_id IN (${req.body.thread_ids.map(() => '?').join(',')})`).all(o, ...req.body.thread_ids).map((r) => r.id);
  }
  if (!ids.length) return res.json({ ok: true, changed: 0 });
  const ph = ids.map(() => '?').join(',');
  const run = (sql, ...p) => db.prepare(`${sql} WHERE owner = ? AND id IN (${ph})`).run(...p, o, ...ids).changes;
  const actions = {
    archive: () => run(`UPDATE messages SET folder = CASE WHEN folder = 'inbox' THEN 'archive' ELSE folder END`),
    inbox: () => run(`UPDATE messages SET folder = CASE WHEN folder IN ('archive','spam','trash','snoozed') AND from_addr != ? THEN 'inbox'
      WHEN folder IN ('spam','trash') THEN COALESCE(prev_folder, 'sent') ELSE folder END, prev_folder = NULL, snoozed_until = NULL`, addressOf(req.mailbox)),
    snooze: () => {
      const until = Number(req.body.until);
      if (!until || until < now() + 60e3) throw Object.assign(new Error('Pick a time in the future.'), { status: 400 });
      return run(`UPDATE messages SET snoozed_until = CASE WHEN folder IN ('inbox','archive','snoozed') THEN ? ELSE snoozed_until END,
        folder = CASE WHEN folder IN ('inbox','archive') THEN 'snoozed' ELSE folder END`, until);
    },
    unsnooze: () => run(`UPDATE messages SET folder = CASE WHEN folder = 'snoozed' THEN 'inbox' ELSE folder END, snoozed_until = NULL, bumped_at = ?`, now()),
    trash: () => run(`UPDATE messages SET prev_folder = CASE WHEN folder NOT IN ('trash','spam') THEN folder ELSE prev_folder END, folder = 'trash', trashed_at = ?`, now()),
    restore: () => run(`UPDATE messages SET folder = COALESCE(prev_folder, 'inbox'), prev_folder = NULL, trashed_at = NULL`),
    spam: () => {
      trainAll(o, ids, 'spam');
      return run(`UPDATE messages SET prev_folder = CASE WHEN folder NOT IN ('trash','spam') THEN folder ELSE prev_folder END, folder = 'spam', trashed_at = ?`, now());
    },
    notspam: () => {
      trainAll(o, ids, 'ham');
      return run(`UPDATE messages SET folder = COALESCE(prev_folder, 'inbox'), prev_folder = NULL, trashed_at = NULL, spam_json = NULL`);
    },
    read: () => run('UPDATE messages SET unread = 0'),
    unread: () => run('UPDATE messages SET unread = 1'),
    star: () => run('UPDATE messages SET starred = 1'),
    unstar: () => run('UPDATE messages SET starred = 0'),
    important: () => run('UPDATE messages SET important = 1'),
    unimportant: () => run('UPDATE messages SET important = 0'),
    delete: () => {
      const rows = db.prepare(`SELECT id, raw_path FROM messages WHERE owner = ? AND folder IN ('trash','spam','drafts') AND id IN (${ph})`).all(o, ...ids);
      deleteMessageFiles(rows);
      return rows.reduce((n, r) => n + db.prepare('DELETE FROM messages WHERE id = ?').run(r.id).changes, 0);
    },
    label: () => {
      if (!db.prepare('SELECT 1 FROM labels WHERE id = ? AND owner = ?').get(labelId, o)) return 0;
      const ins = db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)');
      return ids.reduce((n, id) => n + ins.run(id, labelId).changes, 0);
    },
    unlabel: () => db.prepare(`DELETE FROM message_labels WHERE label_id = ? AND message_id IN (${ph})`).run(labelId, ...ids).changes,
    move: () => {
      if (!db.prepare('SELECT 1 FROM labels WHERE id = ? AND owner = ?').get(labelId, o)) return 0;
      const ins = db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)');
      ids.forEach((id) => ins.run(id, labelId));
      return run(`UPDATE messages SET folder = CASE WHEN folder = 'inbox' THEN 'archive' ELSE folder END`);
    },
  };
  if (!actions[action]) return res.status(400).json({ error: 'bad_action' });
  let changed;
  try { changed = db.transaction(actions[action])(); } catch (e) { return res.status(e.status || 500).json({ error: 'action_failed', message: e.message }); }
  notify(o, 'changed');
  res.json({ ok: true, changed });
});

api.post('/folders/:folder/empty', (req, res) => {
  if (!['trash', 'spam'].includes(req.params.folder)) return res.status(400).end();
  const rows = db.prepare('SELECT id, raw_path FROM messages WHERE owner = ? AND folder = ?').all(req.mailbox.sub, req.params.folder);
  deleteMessageFiles(rows);
  db.prepare('DELETE FROM messages WHERE owner = ? AND folder = ?').run(req.mailbox.sub, req.params.folder);
  notify(req.mailbox.sub, 'changed');
  res.json({ deleted: rows.length });
});

api.get('/messages/:id/original', (req, res) => {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND owner = ?').get(req.params.id, req.mailbox.sub);
  if (!m?.raw_path) return res.status(404).end();
  res.type('text/plain; charset=utf-8').set('Content-Security-Policy', 'sandbox').sendFile(path.join(config.dataDir, m.raw_path));
});

api.get('/attachments/:id', (req, res) => {
  const a = db.prepare('SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = ? AND m.owner = ?').get(req.params.id, req.mailbox.sub);
  if (!a) return res.status(404).end();
  const inline = !req.query.download && /^image\/(png|jpe?g|gif|webp|bmp)$|^application\/pdf$/.test(a.content_type);
  res.set({ 'Content-Type': a.content_type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'", 'Cache-Control': 'private, max-age=86400' });
  res.attachment(a.filename);
  if (inline) res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.sendFile(path.join(config.dataDir, a.path));
});

// ---------------------------------------------------------------- compose

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { const d = path.join(config.dataDir, 'uploads', req.mailbox.sub); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
    filename: (req, file, cb) => cb(null, newId()),
  }),
  limits: { fileSize: config.maxMessageMb * 1024 * 1024, files: 10 },
});

api.post('/uploads', upload.array('files', 10), (req, res) => {
  const out = (req.files || []).map((f) => {
    const id = newId(9);
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 200);
    db.prepare('INSERT INTO uploads (id, owner, filename, content_type, size, path, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, req.mailbox.sub, filename, f.mimetype || 'application/octet-stream', f.size, relPath(f.path), now());
    return { id, filename, size: f.size, content_type: f.mimetype };
  });
  res.json(out);
});

api.delete('/uploads/:id', (req, res) => { removeUpload(req.mailbox, req.params.id); res.json({ ok: true }); });

api.post('/send', async (req, res) => {
  try {
    res.json(await sendMessage(req.mailbox, req.body));
  } catch (e) {
    if (e instanceof SendError) return res.status(e.status).json({ error: 'send_failed', message: e.message });
    console.error('[mail] send error', e);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong while sending.' });
  }
});

api.post('/drafts', (req, res) => {
  const id = saveDraft(req.mailbox, req.body);
  notify(req.mailbox.sub, 'changed');
  res.json({ id });
});

api.delete('/drafts/:id', (req, res) => {
  deleteDraft(req.mailbox, req.params.id);
  notify(req.mailbox.sub, 'changed');
  res.json({ ok: true });
});

api.get('/contacts', async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  if (!q) return res.json([]);
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const mine = db.prepare(`SELECT address, name FROM contacts WHERE owner = ? AND (lower(address) LIKE ? OR lower(name) LIKE ?) ORDER BY count DESC, last_used DESC LIMIT 8`).all(req.mailbox.sub, like, like);
  const dir = (await searchDirectory(q)).map((d) => ({ address: d.email, name: d.name, picture: d.picture, directory: true }));
  // Mirai Contacts first (people you've saved), then people you've emailed, then the account directory.
  const book = suiteEnabled() ? await Promise.race([suiteJson(req.mailbox, 'calendar', `/contacts?q=${encodeURIComponent(q)}`).catch(() => []), new Promise((r) => setTimeout(() => r([]), 1500))]) : [];
  const seen = new Set();
  res.json([...book, ...mine, ...dir].filter((c) => (seen.has(c.address) ? false : seen.add(c.address))).slice(0, 10));
});

api.post('/parse-recipients', (req, res) => res.json(parseRecipients(req.body.value)));

// ---------------------------------------------------------------- labels

api.get('/labels', (req, res) => res.json(db.prepare('SELECT id, name, color FROM labels WHERE owner = ? ORDER BY lower(name)').all(req.mailbox.sub)));

api.post('/labels', (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name_required' });
  if (db.prepare('SELECT 1 FROM labels WHERE owner = ? AND lower(name) = lower(?)').get(req.mailbox.sub, name)) return res.status(409).json({ error: 'exists', message: 'A label with that name already exists.' });
  const id = newId(8);
  db.prepare('INSERT INTO labels (id, owner, name, color) VALUES (?,?,?,?)').run(id, req.mailbox.sub, name, /^#[0-9a-f]{6}$/i.test(req.body.color) ? req.body.color : '#a8c7fa');
  res.json({ id, name });
});

api.patch('/labels/:id', (req, res) => {
  const l = db.prepare('SELECT * FROM labels WHERE id = ? AND owner = ?').get(req.params.id, req.mailbox.sub);
  if (!l) return res.status(404).end();
  db.prepare('UPDATE labels SET name = ?, color = ? WHERE id = ?').run(String(req.body.name || l.name).trim().slice(0, 60), /^#[0-9a-f]{6}$/i.test(req.body.color) ? req.body.color : l.color, l.id);
  res.json({ ok: true });
});

api.delete('/labels/:id', (req, res) => {
  db.prepare('DELETE FROM labels WHERE id = ? AND owner = ?').run(req.params.id, req.mailbox.sub);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- blocked senders

api.get('/blocked', (req, res) => res.json(db.prepare('SELECT address, created_at FROM blocked_senders WHERE owner = ? ORDER BY created_at DESC').all(req.mailbox.sub)));
api.post('/blocked', (req, res) => {
  const a = String(req.body.address || '').trim().toLowerCase();
  if (!/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(a)) return res.status(400).json({ error: 'bad_address', message: 'Enter an address or @domain.' });
  db.prepare('INSERT OR IGNORE INTO blocked_senders (owner, address, created_at) VALUES (?,?,?)').run(req.mailbox.sub, a, now());
  // Like Gmail: existing mail from them moves to Spam too.
  const cond = a.startsWith('@') ? 'lower(from_addr) LIKE ?' : 'lower(from_addr) = ?';
  db.prepare(`UPDATE messages SET prev_folder = folder, folder = 'spam', trashed_at = ? WHERE owner = ? AND folder IN ('inbox','archive','snoozed') AND ${cond}`)
    .run(now(), req.mailbox.sub, a.startsWith('@') ? `%${a}` : a);
  notify(req.mailbox.sub, 'changed');
  res.json({ ok: true });
});
api.delete('/blocked/:address', (req, res) => {
  db.prepare('DELETE FROM blocked_senders WHERE owner = ? AND address = ?').run(req.mailbox.sub, String(req.params.address).toLowerCase());
  res.json({ ok: true });
});

// ---------------------------------------------------------------- filters

const filterOut = (f) => ({ id: f.id, criteria: json(f.criteria, {}), actions: json(f.actions, {}), created_at: f.created_at });
function cleanFilter(b, owner) {
  const c = b.criteria || {};
  const a = b.actions || {};
  const criteria = {};
  for (const k of ['from', 'to', 'subject', 'has', 'not']) if (c[k] && String(c[k]).trim()) criteria[k] = String(c[k]).trim().slice(0, 500);
  if (c.attachment) criteria.attachment = true;
  for (const k of ['size_gt', 'size_lt']) if (Number(c[k]) > 0) criteria[k] = Number(c[k]);
  if (!Object.keys(criteria).length) throw new Error('Add at least one search criterion.');
  const actions = {};
  for (const k of ['skip_inbox', 'mark_read', 'star', 'never_spam', 'spam', 'delete', 'always_important', 'never_important']) if (a[k]) actions[k] = true;
  if (a.label && db.prepare('SELECT 1 FROM labels WHERE id = ? AND owner = ?').get(a.label, owner)) actions.label = a.label;
  if (a.forward) {
    const f = String(a.forward).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f)) throw new Error('The forwarding address is not valid.');
    actions.forward = f;
  }
  if (!Object.keys(actions).length) throw new Error('Choose at least one action.');
  return { criteria, actions };
}

api.get('/filters', (req, res) => res.json(db.prepare('SELECT * FROM filters WHERE owner = ? ORDER BY position, created_at').all(req.mailbox.sub).map(filterOut)));
api.post('/filters', (req, res) => {
  try {
    const { criteria, actions } = cleanFilter(req.body, req.mailbox.sub);
    const id = newId(8);
    db.prepare('INSERT INTO filters (id, owner, criteria, actions, created_at) VALUES (?,?,?,?,?)').run(id, req.mailbox.sub, JSON.stringify(criteria), JSON.stringify(actions), now());
    const applied = req.body.apply_existing ? applyFilterToExisting(req.mailbox, { criteria, actions }) : 0;
    res.json({ id, applied });
  } catch (e) { res.status(400).json({ error: 'bad_filter', message: e.message }); }
});
api.patch('/filters/:id', (req, res) => {
  const f = db.prepare('SELECT * FROM filters WHERE id = ? AND owner = ?').get(req.params.id, req.mailbox.sub);
  if (!f) return res.status(404).end();
  try {
    const { criteria, actions } = cleanFilter(req.body, req.mailbox.sub);
    db.prepare('UPDATE filters SET criteria = ?, actions = ? WHERE id = ?').run(JSON.stringify(criteria), JSON.stringify(actions), f.id);
    const applied = req.body.apply_existing ? applyFilterToExisting(req.mailbox, { criteria, actions }) : 0;
    res.json({ ok: true, applied });
  } catch (e) { res.status(400).json({ error: 'bad_filter', message: e.message }); }
});
api.delete('/filters/:id', (req, res) => { db.prepare('DELETE FROM filters WHERE id = ? AND owner = ?').run(req.params.id, req.mailbox.sub); res.json({ ok: true }); });

/** Preview: which existing conversations would a filter match? */
api.post('/filters/test', (req, res) => {
  const criteria = req.body.criteria || {};
  const rows = db.prepare(`SELECT * FROM messages WHERE owner = ? AND folder NOT IN ('trash','spam','drafts','sent') ORDER BY date DESC LIMIT 2000`).all(req.mailbox.sub);
  const hits = rows.filter((r) => matches(criteria, messageInfo(r)));
  res.json({ count: new Set(hits.map((h) => h.thread_id)).size, sample: hits.slice(0, 5).map((h) => ({ subject: h.subject, from: h.from_name || h.from_addr })) });
});

function applyFilterToExisting(mailbox, { criteria, actions }) {
  const rows = db.prepare(`SELECT * FROM messages WHERE owner = ? AND folder NOT IN ('trash','spam','drafts','sent')`).all(mailbox.sub).filter((r) => matches(criteria, messageInfo(r)));
  db.transaction(() => {
    for (const r of rows) {
      if (actions.mark_read) db.prepare('UPDATE messages SET unread = 0 WHERE id = ?').run(r.id);
      if (actions.star) db.prepare('UPDATE messages SET starred = 1 WHERE id = ?').run(r.id);
      if (actions.always_important) db.prepare('UPDATE messages SET important = 1 WHERE id = ?').run(r.id);
      if (actions.never_important) db.prepare('UPDATE messages SET important = 0 WHERE id = ?').run(r.id);
      if (actions.label) db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)').run(r.id, actions.label);
      if (actions.delete) db.prepare(`UPDATE messages SET prev_folder = folder, folder = 'trash', trashed_at = ? WHERE id = ?`).run(now(), r.id);
      else if (actions.spam) db.prepare(`UPDATE messages SET prev_folder = folder, folder = 'spam', trashed_at = ? WHERE id = ?`).run(now(), r.id);
      else if (actions.skip_inbox && r.folder === 'inbox') db.prepare(`UPDATE messages SET folder = 'archive' WHERE id = ?`).run(r.id);
    }
  })();
  notify(mailbox.sub, 'changed');
  return new Set(rows.map((r) => r.thread_id)).size;
}

function trainAll(owner, ids, verdict) {
  for (const id of ids) {
    const r = db.prepare('SELECT * FROM messages WHERE id = ? AND owner = ?').get(id, owner);
    if (r && r.from_addr !== addressOf(db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(owner))) train(owner, r, verdict);
  }
}

// ---------------------------------------------------------------- suite: Minami Cloud

const suiteWrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: 'suite_error', message: e.message }));

/** Folder listing for the "Save to Cloud" and "Insert from Cloud" pickers. */
api.get('/cloud/folders/:id', suiteWrap(async (req, res) => {
  res.json(await suiteJson(req.mailbox, 'cloud', `/folders/${encodeURIComponent(req.params.id)}${req.query.kind ? `?kind=${encodeURIComponent(req.query.kind)}` : ''}`));
}));
api.post('/cloud/folders', suiteWrap(async (req, res) => {
  res.json(await suiteJson(req.mailbox, 'cloud', '/folders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent_id: req.body.parent_id, name: req.body.name }) }));
}));

async function saveAttachment(mailbox, a, folderId) {
  const file = path.join(config.dataDir, a.path);
  const r = await suiteFetch(mailbox, 'cloud', `/upload?${new URLSearchParams({ parent: folderId || 'root', name: a.filename })}`, {
    method: 'PUT', headers: { 'content-type': a.content_type || 'application/octet-stream', 'content-length': String(fs.statSync(file).size) },
    body: Readable.toWeb(fs.createReadStream(file)), duplex: 'half',
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new SuiteError(body.message || 'Couldn’t save to Minami Cloud.', r.status === 507 ? 507 : 502);
  return body;
}

/** "Save to Cloud" on one attachment, or on every attachment of a message. */
api.post('/attachments/:id/save-to-cloud', suiteWrap(async (req, res) => {
  const a = db.prepare('SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = ? AND m.owner = ?').get(req.params.id, req.mailbox.sub);
  if (!a) return res.status(404).json({ error: 'not_found' });
  const f = await saveAttachment(req.mailbox, a, req.body.folder_id);
  res.json({ saved: [f], folder: f.folder_name, url: `${config.cloudUrl}/file/${f.id}` });
}));
api.post('/messages/:id/save-to-cloud', suiteWrap(async (req, res) => {
  const list = db.prepare('SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.id = ? AND m.owner = ? AND a.inline = 0').all(req.params.id, req.mailbox.sub);
  const saved = [];
  for (const a of list) saved.push(await saveAttachment(req.mailbox, a, req.body.folder_id));
  res.json({ saved, folder: saved[0]?.folder_name, url: saved[0] ? `${config.cloudUrl}/folders/${saved[0].parent_id}` : null });
}));

/** "Insert files using Minami Cloud" in compose: copies Cloud files into this draft's uploads. */
api.post('/uploads/from-cloud', suiteWrap(async (req, res) => {
  const out = [];
  for (const id of [].concat(req.body.ids || []).slice(0, 10)) {
    const meta = await suiteJson(req.mailbox, 'cloud', `/files/${encodeURIComponent(id)}`);
    if (meta.folder) continue;
    if (meta.size > config.maxMessageMb * 1024 * 1024) throw new SuiteError(`“${meta.name}” is larger than ${config.maxMessageMb} MB. Share a link from Minami Cloud instead.`, 413);
    const r = await suiteFetch(req.mailbox, 'cloud', `/files/${encodeURIComponent(id)}/content`);
    if (!r.ok) throw new SuiteError(`Couldn’t read “${meta.name}” from Minami Cloud.`);
    const dir = path.join(config.dataDir, 'uploads', req.mailbox.sub);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, newId());
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    const uid = newId(9);
    db.prepare('INSERT INTO uploads (id, owner, filename, content_type, size, path, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(uid, req.mailbox.sub, meta.name.slice(0, 200), meta.mime || 'application/octet-stream', meta.size, relPath(file), now());
    out.push({ id: uid, filename: meta.name, size: meta.size, content_type: meta.mime });
  }
  res.json(out);
}));

// ---------------------------------------------------------------- suite: Mirai Calendar & Contacts

function inviteOf(req) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND owner = ?').get(req.params.id, req.mailbox.sub);
  const a = m && db.prepare('SELECT * FROM attachments WHERE message_id = ?').all(m.id).find(isCalendarAttachment);
  const inv = a && parseInvite(a.path);
  if (!inv) throw new SuiteError('This message has no invitation.', 404);
  return inv;
}

/** Is this invitation already in the calendar, and what did I answer? */
api.get('/messages/:id/invite', suiteWrap(async (req, res) => {
  const inv = inviteOf(req);
  const status = inv.uid ? await suiteJson(req.mailbox, 'calendar', `/invites/status?uid=${encodeURIComponent(inv.uid)}`) : { exists: false };
  res.json({ ...status, calendarUrl: config.calendarUrl });
}));

/** Add to calendar (no response) or RSVP (accepted / tentative / declined — also emails the organizer). */
api.post('/messages/:id/invite', suiteWrap(async (req, res) => {
  const inv = inviteOf(req);
  const response = ['accepted', 'tentative', 'declined'].includes(req.body.response) ? req.body.response : undefined;
  const r = await suiteJson(req.mailbox, 'calendar', '/invites', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ics: inv.ics, response, reply: !!response && inv.method === 'REQUEST' }),
  });
  res.json({ ...r, calendarUrl: config.calendarUrl });
}));

api.get('/contacts/lookup', suiteWrap(async (req, res) => {
  res.json(await suiteJson(req.mailbox, 'calendar', `/contacts/lookup?email=${encodeURIComponent(String(req.query.email || ''))}`));
}));
api.post('/contacts/add', suiteWrap(async (req, res) => {
  res.json(await suiteJson(req.mailbox, 'calendar', '/contacts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: req.body.name, email: req.body.email }) }));
}));

api.get('/status', (req, res) => res.json({
  outbound: outboundMode(), queue: queueSize(), domain: config.domain, hostname: config.hostname,
  imap: config.imapEnabled ? { port: config.imapPort, tlsPort: config.tlsKey ? config.imapsPort : null, starttls: !!config.tlsKey } : null,
  smtp: { port: config.submissionPort, tlsPort: config.tlsKey ? config.submissionsPort : null, starttls: !!config.tlsKey },
  selfSigned: config.tlsSelfSigned, accountsUrl: config.accountsUrl,
}));

api.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return res.status(413).json({ error: err.code, message: err.code === 'LIMIT_FILE_SIZE' ? `Attachments can be up to ${config.maxMessageMb} MB.` : err.message });
  console.error(err);
  res.status(500).json({ error: 'server_error', message: err.message });
});
