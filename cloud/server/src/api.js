// REST API for the Minami Cloud web app.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { SignJWT, jwtVerify } from 'jose';
import { config } from './config.js';
import { db, now, newId } from './db.js';
import { requireUser } from './auth.js';
import * as S from './storage.js';
import { roleFor, canWrite, linkShare, withinLink, hashPassword, checkPassword } from './access.js';
import { kindOf, inlineSafe, thumbable } from './mime.js';
import { sendThumb } from './thumbs.js';
import { lookupUser, searchDirectory } from './accounts.js';

import { sharedWith } from './notify.js';
export const api = express.Router();
const { StorageError, getFile } = S;

// ---------------------------------------------------------------- helpers

const ownerCache = new Map();
function ownerInfo(sub) {
  if (!ownerCache.has(sub)) {
    const u = db.prepare('SELECT name, picture, username, email FROM users WHERE sub = ?').get(sub) || { name: 'Unknown' };
    ownerCache.set(sub, u);
    setTimeout(() => ownerCache.delete(sub), 60e3).unref();
  }
  return ownerCache.get(sub);
}

const sharedIds = (ids) => {
  if (!ids.length) return new Set();
  return new Set(db.prepare(`SELECT DISTINCT file_id FROM shares WHERE file_id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.file_id));
};

/** JSON shape of a file for the web app. `base` prefixes content/thumb URLs (differs for share links). */
export function fileOut(f, { me, shared, base = '/api/files' } = {}) {
  const o = ownerInfo(f.owner);
  return {
    id: f.id, name: f.name, folder: !!f.is_folder, kind: kindOf(f), mime: f.mime, size: f.size,
    created_at: f.created_at, modified_at: f.modified_at, updated_at: f.updated_at, viewed_at: f.viewed_at,
    starred: !!f.starred, description: f.description, parent_id: f.parent_id, trashed_at: f.trash_root ? f.trashed_at : null,
    owner: { name: o.name, picture: o.picture, me: me ? f.owner === me.sub : false },
    shared: shared ? shared.has(f.id) : undefined,
    thumb: thumbable(f) ? `${base}/${f.id}/thumb?v=${f.etag}` : null,
    url: f.is_folder ? null : `${base}/${f.id}/content`,
  };
}
const listOut = (rows, me) => { const sh = sharedIds(rows.map((r) => r.id)); return rows.map((r) => fileOut(r, { me, shared: sh })); };

const ids = (v) => [].concat(v || []).map(String).slice(0, 1000);

/** Loads a file the user may access with at least `need` ('viewer' | 'editor' | 'owner'). */
function load(req, id, need = 'viewer') {
  const f = id === 'root' ? getFile(req.user.root_id) : getFile(id);
  const role = roleFor(req.user, f);
  if (!f || !role) throw new StorageError('Not found', 404, 'not_found');
  if (f.trashed_at && role !== 'owner') throw new StorageError('Not found', 404, 'not_found');
  if (need === 'editor' && !canWrite(role)) throw new StorageError('You don’t have permission to change this.', 403, 'forbidden');
  if (need === 'owner' && role !== 'owner') throw new StorageError('Only the owner can do that.', 403, 'forbidden');
  return Object.assign(f, { role });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function breadcrumbs(user, f) {
  const chain = S.ancestry(f);
  if (f.owner === user.sub) return chain.map((x) => ({ id: x.id, name: x.parent_id ? x.name : 'My Drive' }));
  // Shared with me: start from the highest folder the user can see.
  const start = chain.findIndex((x) => roleFor(user, x));
  return [{ id: 'shared', name: 'Shared with me' }, ...chain.slice(Math.max(0, start)).map((x) => ({ id: x.id, name: x.name }))];
}

/** Streams a file with Range support. */
export function sendContent(req, res, f, { download } = {}) {
  const file = S.blobFile(f);
  if (!file || !fs.existsSync(file)) return res.status(404).end();
  const inline = !download && inlineSafe(f.mime);
  if (req.query.as === 'text' && !download) {
    // Text and code previews: read as plain text (never rendered as HTML on our origin).
    res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' });
    return fs.createReadStream(file, { start: 0, end: Math.min(f.size, 2 * 1024 * 1024) - 1 }).pipe(res);
  }
  res.set({
    'Content-Type': inline ? f.mime : 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
    'Cache-Control': 'private, max-age=0, must-revalidate',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
  });
  res.sendFile(file, { etag: true, lastModified: true });
}

/** Zips files/folders (streamed). `allowed(file)` filters what may be included. */
export function sendZip(res, roots, name, allowed = () => true) {
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
  const zip = archiver('zip', { zlib: { level: 1 }, forceZip64: false });
  zip.on('warning', () => {});
  zip.on('error', () => res.destroy());
  zip.pipe(res);
  const add = (f, prefix) => {
    if (f.trashed_at || !allowed(f)) return;
    if (f.is_folder) {
      const kids = S.listChildren(f.id);
      if (!kids.length) zip.append('', { name: `${prefix}${f.name}/` });
      for (const c of kids) add(c, `${prefix}${f.name}/`);
    } else {
      const p = S.blobFile(f);
      if (p && fs.existsSync(p)) zip.file(p, { name: `${prefix}${f.name}`, date: new Date(f.modified_at) });
    }
  };
  for (const r of roots) add(r, '');
  zip.finalize();
}

// ---------------------------------------------------------------- me / storage

api.get('/me', (req, res) => {
  const base = { accountsUrl: config.accountsUrl, brand: config.brand, cloudName: config.cloudName, photosUrl: config.photos.enabled ? config.photos.publicUrl : null };
  if (!req.user) return res.json({ ...base, user: null });
  const u = req.user;
  res.json({
    ...base,
    user: { name: u.name, username: u.username, email: u.email, picture: u.picture, root_id: u.root_id },
    dav: { url: `${config.cloud.publicUrl}/dav/`, username: u.email || u.username },
  });
});

api.use(requireUser);

api.get('/storage', (req, res) => {
  const rows = db.prepare(`SELECT mime, SUM(size) n, COUNT(*) c, MAX(trashed_at IS NOT NULL) t FROM files WHERE owner = ? AND is_folder = 0 GROUP BY mime, trashed_at IS NOT NULL`).all(req.user.sub);
  const by = { images: 0, videos: 0, audio: 0, documents: 0, other: 0, trash: 0 };
  for (const r of rows) {
    if (r.t) { by.trash += r.n; continue; }
    const k = kindOf({ mime: r.mime, name: '' });
    if (k === 'image') by.images += r.n; else if (k === 'video') by.videos += r.n; else if (k === 'audio') by.audio += r.n;
    else if (['pdf', 'doc', 'sheet', 'slides', 'text'].includes(k)) by.documents += r.n; else by.other += r.n;
  }
  const largest = db.prepare('SELECT * FROM files WHERE owner = ? AND is_folder = 0 AND trashed_at IS NULL ORDER BY size DESC LIMIT 50').all(req.user.sub);
  res.json({ used: S.usageOf(req.user.sub), quota: S.quotaOf(req.user), breakdown: by, largest: listOut(largest, req.user) });
});

// ---------------------------------------------------------------- browsing

api.get('/folders/:id', (req, res) => {
  const f = load(req, req.params.id);
  if (!f.is_folder) throw new StorageError('Not a folder', 400);
  const items = f.trashed_at ? [] : S.listChildren(f.id);
  res.json({ folder: fileOut(f, { me: req.user }), role: f.role, path: breadcrumbs(req.user, f), items: listOut(items, req.user) });
});

api.get('/files/:id', (req, res) => {
  const f = load(req, req.params.id);
  res.json({ ...fileOut(f, { me: req.user }), role: f.role, path: breadcrumbs(req.user, f) });
});

api.get('/views/:view', (req, res) => {
  const me = req.user;
  let rows = [];
  switch (req.params.view) {
    case 'recent':
      rows = db.prepare(`SELECT * FROM files WHERE owner = ? AND is_folder = 0 AND trashed_at IS NULL ORDER BY MAX(modified_at, COALESCE(viewed_at, 0)) DESC LIMIT 100`).all(me.sub);
      break;
    case 'starred':
      rows = db.prepare(`SELECT * FROM files WHERE owner = ? AND starred = 1 AND trashed_at IS NULL ORDER BY is_folder DESC, lower(name)`).all(me.sub);
      break;
    case 'shared':
      rows = db.prepare(`SELECT f.*, MAX(s.created_at) shared_at FROM shares s JOIN files f ON f.id = s.file_id
        WHERE s.kind = 'user' AND s.grantee = ? AND f.trashed_at IS NULL GROUP BY f.id ORDER BY shared_at DESC`).all(me.sub);
      break;
    case 'trash':
      rows = db.prepare(`SELECT * FROM files WHERE owner = ? AND trash_root = 1 ORDER BY trashed_at DESC`).all(me.sub);
      break;
    default: return res.status(404).json({ error: 'not_found' });
  }
  res.json({ items: listOut(rows, me) });
});

const KIND_SQL = {
  folder: 'is_folder = 1', image: `mime LIKE 'image/%'`, video: `mime LIKE 'video/%'`, audio: `mime LIKE 'audio/%'`, pdf: `mime = 'application/pdf'`,
  document: `(mime LIKE '%wordprocessing%' OR mime LIKE '%msword%' OR mime LIKE 'text/%' OR mime = 'application/pdf')`,
  sheet: `(mime LIKE '%spreadsheet%' OR mime LIKE '%excel%' OR mime = 'text/csv')`, archive: `(mime LIKE '%zip%' OR mime LIKE '%rar%' OR mime LIKE '%tar%' OR mime LIKE '%7z%')`,
};
api.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const where = ['owner = ?', 'trashed_at IS NULL', 'parent_id IS NOT NULL'];
  const params = [req.user.sub];
  for (const w of q.split(/\s+/).filter(Boolean)) { where.push('lower(name) LIKE ?'); params.push(`%${w.replace(/[%_]/g, '')}%`); }
  if (KIND_SQL[req.query.type]) where.push(KIND_SQL[req.query.type]);
  if (Number(req.query.after)) { where.push('modified_at >= ?'); params.push(Number(req.query.after)); }
  const rows = db.prepare(`SELECT * FROM files WHERE ${where.join(' AND ')} ORDER BY is_folder DESC, modified_at DESC LIMIT 200`).all(...params);
  res.json({ items: listOut(rows, req.user) });
});

// ---------------------------------------------------------------- content

api.get('/files/:id/content', (req, res) => {
  const f = load(req, req.params.id);
  if (f.is_folder) return sendZip(res, [f], `${f.name}.zip`, (x) => roleFor(req.user, x));
  if (f.owner === req.user.sub && !req.headers.range) db.prepare('UPDATE files SET viewed_at = ? WHERE id = ?').run(now(), f.id);
  sendContent(req, res, f, { download: !!req.query.download });
});

api.get('/files/:id/thumb', (req, res) => {
  const f = load(req, req.params.id);
  sendThumb(res, f, String(req.query.s || 's'));
});

api.get('/zip', (req, res) => {
  const files = ids(String(req.query.ids || '').split(',')).map((id) => { try { return load(req, id); } catch { return null; } }).filter(Boolean);
  if (!files.length) return res.status(404).end();
  sendZip(res, files, files.length === 1 ? `${files[0].name}.zip` : `${config.cloudName.replace(/\s+/g, '-')}-${new Date().toISOString().slice(0, 10)}.zip`, (x) => roleFor(req.user, x));
});

// ---------------------------------------------------------------- changes

api.post('/folders', (req, res) => {
  const parent = load(req, req.body.parent_id || 'root', 'editor');
  const f = S.createFolder(req.user.sub, parent.id, req.body.name || 'Untitled folder', { unique: true });
  res.status(201).json(fileOut(f, { me: req.user }));
});

/**
 * Raw upload: PUT /api/upload?parent=ID&name=file.jpg&mtime=…&path=sub/dir&conflict=rename|replace
 * The body is the file itself (streams straight to disk, works for multi-GB files).
 */
api.put('/upload', wrap(async (req, res) => {
  const parent = load(req, String(req.query.parent || 'root'), 'editor');
  let folder = parent;
  const rel = String(req.query.path || '').split('/').filter(Boolean);
  if (rel.length) folder = S.ensureFolders(parent.owner, parent.id, rel);
  const conflict = req.query.conflict === 'replace' ? true : 'rename';
  const f = await S.writeFile(folder.id, String(req.query.name || 'Untitled'), req, {
    mtime: req.query.mtime, mime: req.get('content-type'), size: req.get('content-length'), replace: conflict,
  });
  res.status(201).json(fileOut(f, { me: req.user }));
}));

api.patch('/files/:id', (req, res) => {
  const b = req.body;
  let f = load(req, req.params.id, b.name !== undefined || b.description !== undefined ? 'editor' : 'viewer');
  if (b.name !== undefined) f = S.rename(f, b.name);
  if (b.description !== undefined) db.prepare('UPDATE files SET description = ? WHERE id = ?').run(String(b.description).slice(0, 5000), f.id);
  if (b.starred !== undefined && f.owner === req.user.sub) db.prepare('UPDATE files SET starred = ? WHERE id = ?').run(b.starred ? 1 : 0, f.id);
  res.json(fileOut(getFile(f.id), { me: req.user }));
});

api.post('/files/move', (req, res) => {
  const dest = load(req, req.body.parent_id || 'root', 'editor');
  const out = [];
  for (const id of ids(req.body.ids)) {
    const f = load(req, id, 'editor');
    if (f.parent_id === dest.id) continue;
    out.push(fileOut(S.move(f, dest.id, S.uniqueName(dest.id, f.name)), { me: req.user }));
  }
  res.json({ items: out });
});

api.post('/files/copy', wrap(async (req, res) => {
  const out = [];
  for (const id of ids(req.body.ids)) {
    const f = load(req, id);
    const dest = load(req, req.body.parent_id || (canWrite(roleFor(req.user, getFile(f.parent_id))) ? f.parent_id : 'root'), 'editor');
    const name = dest.id === f.parent_id ? `Copy of ${f.name}` : f.name;
    out.push(fileOut(await S.copy(f, dest.id, name, { rename: true }), { me: req.user }));
  }
  res.json({ items: out });
}));

api.post('/files/trash', (req, res) => {
  let n = 0;
  for (const id of ids(req.body.ids)) { const f = load(req, id, 'editor'); if (!f.trashed_at) { S.trash(f); n++; } }
  res.json({ ok: true, trashed: n });
});

api.post('/files/restore', (req, res) => {
  for (const id of ids(req.body.ids)) S.restore(load(req, id, 'owner'));
  res.json({ ok: true });
});

api.post('/files/delete', (req, res) => {
  let n = 0;
  for (const id of ids(req.body.ids)) { const f = load(req, id, 'owner'); if (f.trash_root) { S.destroy(f); n++; } }
  res.json({ ok: true, deleted: n });
});

api.post('/trash/empty', (req, res) => res.json({ deleted: S.emptyTrash(req.user.sub) }));

// ---------------------------------------------------------------- sharing

function sharesOut(f) {
  const rows = db.prepare('SELECT * FROM shares WHERE file_id = ? ORDER BY created_at').all(f.id);
  const link = rows.find((r) => r.kind === 'link');
  return {
    owner: ownerInfo(f.owner),
    people: rows.filter((r) => r.kind === 'user').map((r) => {
      const u = db.prepare('SELECT name, picture, email, username FROM users WHERE sub = ?').get(r.grantee);
      return { id: r.id, role: r.role, name: u?.name || r.grantee_name, email: u?.email || r.grantee_email, picture: u?.picture || null };
    }),
    link: link ? {
      id: link.id, url: `${config.cloud.publicUrl}/s/${link.token}`, role: 'viewer', has_password: !!link.password_hash,
      expires_at: link.expires_at, allow_download: !!link.allow_download,
    } : null,
  };
}

api.get('/files/:id/shares', (req, res) => {
  const f = load(req, req.params.id);
  res.json({ ...sharesOut(f), can_manage: canWrite(f.role) });
});

api.post('/files/:id/shares', wrap(async (req, res) => {
  const f = load(req, req.params.id, 'editor');
  const role = req.body.role === 'editor' ? 'editor' : 'viewer';
  const added = [];
  for (const who of [].concat(req.body.people || req.body.email || []).slice(0, 50)) {
    const acct = await lookupUser(who).catch(() => null);
    if (!acct) throw new StorageError(`No account found for “${who}”. You can only share with people who have an account here — or create a link.`, 404, 'no_account');
    if (acct.sub === f.owner) continue;
    S.ensureUser({ sub: acct.sub, username: acct.username, name: acct.name, email: acct.email, picture: acct.picture });
    const existing = db.prepare(`SELECT * FROM shares WHERE file_id = ? AND kind = 'user' AND grantee = ?`).get(f.id, acct.sub);
    if (existing) db.prepare('UPDATE shares SET role = ? WHERE id = ?').run(role, existing.id);
    else {
      db.prepare(`INSERT INTO shares (id, file_id, kind, grantee, grantee_name, grantee_email, role, created_at) VALUES (?,?,'user',?,?,?,?,?)`)
        .run(newId(8), f.id, acct.sub, acct.name, acct.email, role, now());
      sharedWith(acct.sub, f, req.user, role);
    }
    added.push(acct.email);
  }
  res.json({ ...sharesOut(f), added });
}));

api.patch('/shares/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM shares WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).end();
  const f = load(req, s.file_id, 'editor');
  if (s.kind === 'user' && req.body.role) db.prepare('UPDATE shares SET role = ? WHERE id = ?').run(req.body.role === 'editor' ? 'editor' : 'viewer', s.id);
  res.json(sharesOut(f));
});

api.delete('/shares/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM shares WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).end();
  // People can always remove themselves from something shared with them.
  const f = s.grantee === req.user.sub ? getFile(s.file_id) : load(req, s.file_id, 'editor');
  db.prepare('DELETE FROM shares WHERE id = ?').run(s.id);
  res.json(sharesOut(f));
});

api.put('/files/:id/link', (req, res) => {
  const f = load(req, req.params.id, 'editor');
  const b = req.body;
  let s = db.prepare(`SELECT * FROM shares WHERE file_id = ? AND kind = 'link'`).get(f.id);
  if (!s) {
    const id = newId(8);
    db.prepare(`INSERT INTO shares (id, file_id, kind, token, role, created_at) VALUES (?,?,'link',?,'viewer',?)`).run(id, f.id, newId(15), now());
    s = db.prepare('SELECT * FROM shares WHERE id = ?').get(id);
  }
  const pw = b.password === undefined ? s.password_hash : b.password ? hashPassword(b.password) : null;
  const exp = b.expires_at === undefined ? s.expires_at : Number(b.expires_at) || null;
  const dl = b.allow_download === undefined ? s.allow_download : (b.allow_download ? 1 : 0);
  db.prepare('UPDATE shares SET password_hash = ?, expires_at = ?, allow_download = ? WHERE id = ?').run(pw, exp, dl, s.id);
  res.json(sharesOut(f));
});

api.delete('/files/:id/link', (req, res) => {
  const f = load(req, req.params.id, 'editor');
  db.prepare(`DELETE FROM shares WHERE file_id = ? AND kind = 'link'`).run(f.id);
  res.json(sharesOut(f));
});

api.get('/directory', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  res.json((await searchDirectory(q)).filter((d) => d.sub !== req.user.sub).map((d) => ({ name: d.name, email: d.email, picture: d.picture })));
}));

api.use((err, req, res, next) => {
  if (err instanceof StorageError) return res.status(err.status).json({ error: err.code, message: err.message });
  console.error('[cloud]', err);
  res.status(500).json({ error: 'server_error', message: err.message });
});

// ---------------------------------------------------------------- share links (no sign-in needed)

export const publicApi = express.Router();
const linkKey = new TextEncoder().encode(`${config.sessionSecret}:links`);

async function openLink(req) {
  const link = linkShare(req.params.token);
  if (!link) throw new StorageError('This link doesn’t work anymore. It may have been turned off or expired.', 404, 'not_found');
  if (link.share.password_hash) {
    const c = req.cookies[`ml_${link.share.id}`];
    let ok = false;
    try { ok = !!c && (await jwtVerify(c, linkKey)).payload.s === link.share.id; } catch { /* */ }
    link.locked = !ok;
  }
  return link;
}
const pubWrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.code || 'server_error', message: e.message }));

publicApi.get('/:token', pubWrap(async (req, res) => {
  const link = await openLink(req);
  const base = `/api/public/${req.params.token}/files`;
  const info = { name: link.root.name, owner: ownerInfo(link.root.owner).name, cloudName: config.cloudName, allow_download: !!link.share.allow_download };
  if (link.locked) return res.json({ ...info, locked: true });
  let folder = link.root;
  if (req.query.folder) {
    const f = getFile(req.query.folder);
    if (!withinLink(link, f) || !f.is_folder) throw new StorageError('Not found', 404, 'not_found');
    folder = f;
  }
  const crumbs = S.ancestry(folder);
  const path = crumbs.slice(crumbs.findIndex((x) => x.id === link.root.id)).map((x) => ({ id: x.id, name: x.name }));
  res.json({
    ...info, locked: false,
    root: fileOut(link.root, { base }),
    folder: folder.is_folder ? fileOut(folder, { base }) : null,
    path,
    items: folder.is_folder ? S.listChildren(folder.id).map((r) => fileOut(r, { base })) : [],
  });
}));

publicApi.post('/:token/unlock', pubWrap(async (req, res) => {
  const link = linkShare(req.params.token);
  if (!link) throw new StorageError('Not found', 404, 'not_found');
  await new Promise((r) => setTimeout(r, 400)); // slow down guessing
  if (!checkPassword(req.body.password, link.share.password_hash)) throw new StorageError('Wrong password. Try again.', 403, 'bad_password');
  const t = await new SignJWT({ s: link.share.id }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('12h').sign(linkKey);
  res.cookie(`ml_${link.share.id}`, t, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: 12 * 3600e3 });
  res.json({ ok: true });
}));

async function linkFile(req) {
  const link = await openLink(req);
  if (link.locked) throw new StorageError('Enter the password first.', 403, 'locked');
  const f = getFile(req.params.id);
  if (!withinLink(link, f)) throw new StorageError('Not found', 404, 'not_found');
  return { link, f };
}

publicApi.get('/:token/files/:id/content', pubWrap(async (req, res) => {
  const { link, f } = await linkFile(req);
  const download = !!req.query.download;
  if (download && !link.share.allow_download) throw new StorageError('The owner turned off downloads for this link.', 403, 'forbidden');
  if (f.is_folder) return sendZip(res, [f], `${f.name}.zip`);
  sendContent(req, res, f, { download });
}));

publicApi.get('/:token/files/:id/thumb', pubWrap(async (req, res) => {
  const { f } = await linkFile(req);
  return sendThumb(res, f, String(req.query.s || 's'));
}));

publicApi.get('/:token/zip', pubWrap(async (req, res) => {
  const link = await openLink(req);
  if (link.locked || !link.share.allow_download) throw new StorageError('Not allowed', 403, 'forbidden');
  const files = String(req.query.ids || link.root.id).split(',').map(getFile).filter((f) => withinLink(link, f));
  sendZip(res, files, files.length === 1 ? `${files[0].name}.zip` : `${link.root.name}.zip`);
}));
