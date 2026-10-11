// File storage: folders and files in SQLite, contents as blobs on disk under data/blobs.
// Everything that changes files goes through here, so the web API, WebDAV and Photos stay consistent.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { config } from './config.js';
import { db, now, newId, relPath, absPath } from './db.js';
import { mimeOf } from './mime.js';

/** 'changed' (fileRow) after content/location changes; 'removed' (ids[]) after permanent deletion. */
export const events = new EventEmitter();
events.setMaxListeners(0);

export class StorageError extends Error {
  constructor(message, status = 400, code = 'bad_request') { super(message); this.status = status; this.code = code; }
}

const q = {
  user: db.prepare('SELECT * FROM users WHERE sub = ?'),
  file: db.prepare('SELECT * FROM files WHERE id = ?'),
  child: db.prepare('SELECT * FROM files WHERE parent_id = ? AND lower(name) = lower(?) AND trashed_at IS NULL'),
  children: db.prepare('SELECT * FROM files WHERE parent_id = ? AND trashed_at IS NULL ORDER BY is_folder DESC, lower(name)'),
};

export const getFile = (id) => (id ? q.file.get(String(id)) : null);
export const childByName = (parentId, name) => q.child.get(parentId, name);
export const listChildren = (parentId) => q.children.all(parentId);

// ---------------------------------------------------------------- users

export function ensureUser(acct) {
  let u = q.user.get(acct.sub);
  if (!u) {
    db.transaction(() => {
      const rootId = newId();
      db.prepare('INSERT INTO users (sub, username, name, email, picture, root_id, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(acct.sub, acct.username || acct.sub, acct.name || acct.username || 'User', acct.email || null, acct.picture || null, rootId, now());
      db.prepare(`INSERT INTO files (id, owner, parent_id, name, is_folder, etag, created_at, modified_at, updated_at) VALUES (?,?,NULL,'My Drive',1,?,?,?,?)`)
        .run(rootId, acct.sub, newId(6), now(), now(), now());
    })();
    u = q.user.get(acct.sub);
  } else if ((acct.name && acct.name !== u.name) || (acct.picture !== undefined && (acct.picture || null) !== u.picture) || (acct.username && acct.username !== u.username)) {
    db.prepare('UPDATE users SET name = ?, picture = ?, username = ?, email = COALESCE(?, email) WHERE sub = ?')
      .run(acct.name || u.name, acct.picture === undefined ? u.picture : acct.picture || null, acct.username || u.username, acct.email || null, u.sub);
    u = q.user.get(acct.sub);
  }
  return u;
}

/** The folder Mirai Photos backs up into and shows ("My Drive/Photos"), created on first use. */
export function photosFolder(user) {
  const u = q.user.get(user.sub);
  const existing = getFile(u.photos_id);
  if (existing && !existing.trashed_at) return existing;
  const f = childByName(u.root_id, 'Photos') || createFolder(u.sub, u.root_id, 'Photos');
  db.prepare('UPDATE users SET photos_id = ? WHERE sub = ?').run(f.id, u.sub);
  return f;
}

export function quotaOf(user) { return user.quota_bytes ?? config.quotaBytes; }
export function usageOf(sub) {
  return db.prepare('SELECT COALESCE(SUM(size), 0) n FROM files WHERE owner = ? AND is_folder = 0').get(sub).n;
}

// ---------------------------------------------------------------- paths

/** [root, …, file] */
export function ancestry(file) {
  const out = [];
  let f = file;
  for (let i = 0; f && i < 256; i++) { out.unshift(f); f = f.parent_id ? getFile(f.parent_id) : null; }
  return out;
}

export function isInside(file, folderId) {
  for (let f = file, i = 0; f && i < 256; f = f.parent_id ? getFile(f.parent_id) : null, i++) if (f.id === folderId) return true;
  return false;
}

/** Resolves "a/b/c" under a folder. Returns the row or null. */
export function resolvePath(folderId, segments) {
  let cur = getFile(folderId);
  for (const s of segments) {
    if (!cur || !cur.is_folder) return null;
    cur = childByName(cur.id, s);
  }
  return cur || null;
}

/** All rows in a folder's subtree (including the folder), trashed or not. */
export function subtree(id) {
  return db.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM files f JOIN t ON f.parent_id = t.id)
    SELECT files.* FROM files JOIN t ON t.id = files.id`).all(id);
}

export function cleanName(name) {
  const n = String(name || '').normalize('NFC').replace(/[\u0000-\u001f\\/]/g, '').replace(/^\s+|\s+$/g, '').slice(0, 255);
  if (!n || n === '.' || n === '..') throw new StorageError('That name isn’t allowed.');
  return n;
}

export function uniqueName(parentId, name) {
  if (!childByName(parentId, name)) return name;
  const ext = path.extname(name);
  const base = ext && ext.length < name.length ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 10000; i++) {
    const candidate = `${base} (${i})${ext && ext.length < name.length ? ext : ''}`;
    if (!childByName(parentId, candidate)) return candidate;
  }
  return `${base} ${newId(4)}${ext}`;
}

function requireFolder(id) {
  const p = getFile(id);
  if (!p || !p.is_folder || p.trashed_at) throw new StorageError('That folder no longer exists.', 404, 'not_found');
  return p;
}

function touch(id) { if (id) db.prepare('UPDATE files SET etag = ?, updated_at = ? WHERE id = ?').run(newId(6), now(), id); }

// ---------------------------------------------------------------- create / write

export function createFolder(owner, parentId, name, { unique = false } = {}) {
  const parent = requireFolder(parentId);
  let n = cleanName(name);
  if (childByName(parent.id, n)) {
    if (!unique) throw new StorageError(`“${n}” already exists here.`, 409, 'exists');
    n = uniqueName(parent.id, n);
  }
  const id = newId();
  const t = now();
  db.prepare('INSERT INTO files (id, owner, parent_id, name, is_folder, etag, created_at, modified_at, updated_at) VALUES (?,?,?,?,1,?,?,?,?)')
    .run(id, parent.owner, parent.id, n, newId(6), t, t, t);
  touch(parent.id);
  return getFile(id);
}

/** mkdir -p for "a/b/c" under a folder; returns the deepest folder. */
export function ensureFolders(owner, parentId, segments) {
  let cur = requireFolder(parentId);
  for (const s of segments) {
    const n = cleanName(s);
    const hit = childByName(cur.id, n);
    if (hit && !hit.is_folder) throw new StorageError(`“${n}” is a file, not a folder.`, 409, 'exists');
    cur = hit || createFolder(owner, cur.id, n);
  }
  return cur;
}

const blobPath = (id) => path.join(config.dataDir, 'blobs', id.slice(0, 2).toLowerCase(), id);

/**
 * Streams content into a new blob and creates (or replaces) a file.
 * opts: { mtime, mime, replace: true (overwrite same name) | false (error) | 'rename' (keep both), size (expected) }
 */
export async function writeFile(parentId, name, source, opts = {}) {
  const parent = requireFolder(parentId);
  const owner = q.user.get(parent.owner);
  const n = cleanName(name);
  let existing = childByName(parent.id, n);
  if (existing?.is_folder) throw new StorageError(`A folder named “${n}” already exists here.`, 409, 'exists');
  if (existing && opts.replace === false) throw new StorageError(`“${n}” already exists here.`, 409, 'exists');
  const finalName = existing && opts.replace === 'rename' ? uniqueName(parent.id, n) : n;
  if (opts.replace === 'rename') existing = null;

  const room = quotaOf(owner) - usageOf(owner.sub) + (existing?.size || 0);
  if (opts.size != null && Number(opts.size) > room) throw new StorageError('There isn’t enough storage space left for this file.', 507, 'quota');
  const limit = Math.min(room, config.maxUploadBytes);

  const blobId = newId(16);
  const tmp = path.join(config.dataDir, 'tmp', blobId);
  const hash = crypto.createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, enc, cb) {
      size += chunk.length;
      if (size > limit) return cb(new StorageError(size > config.maxUploadBytes ? `Files can be up to ${Math.round(config.maxUploadBytes / 1024 ** 2)} MB.` : 'There isn’t enough storage space left for this file.', 507, 'quota'));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    if (typeof source === 'string') await pipeline(fs.createReadStream(source), meter, fs.createWriteStream(tmp));
    else await pipeline(source, meter, fs.createWriteStream(tmp));
  } catch (e) {
    fs.rm(tmp, { force: true }, () => {});
    throw e;
  }
  const dest = blobPath(blobId);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(tmp, dest);

  const t = now();
  const mtime = Number(opts.mtime) > 0 && Number(opts.mtime) < t + 864e5 ? Number(opts.mtime) : t;
  const mime = opts.mime && opts.mime !== 'application/octet-stream' ? String(opts.mime).slice(0, 120) : mimeOf(finalName);
  const sha = hash.digest('hex');
  let id;
  try {
    if (existing) {
      id = existing.id;
      db.prepare('UPDATE files SET size = ?, blob = ?, sha256 = ?, mime = ?, etag = ?, modified_at = ?, updated_at = ? WHERE id = ?')
        .run(size, relPath(dest), sha, mime, newId(6), mtime, t, id);
      removeBlob(existing.blob);
      removeThumbs(id);
    } else {
      id = newId();
      db.prepare(`INSERT INTO files (id, owner, parent_id, name, is_folder, mime, size, blob, sha256, etag, created_at, modified_at, updated_at)
        VALUES (?,?,?,?,0,?,?,?,?,?,?,?,?)`).run(id, parent.owner, parent.id, finalName, mime, size, relPath(dest), sha, newId(6), t, mtime, t);
    }
  } catch (e) {
    fs.rm(dest, { force: true }, () => {});
    if (String(e.code).startsWith('SQLITE_CONSTRAINT')) throw new StorageError(`“${finalName}” already exists here.`, 409, 'exists');
    throw e;
  }
  touch(parent.id);
  const row = getFile(id);
  events.emit('changed', row);
  return row;
}

export function blobFile(file) { return file.blob ? absPath(file.blob) : null; }

function removeBlob(rel) { if (rel) fs.rm(absPath(rel), { force: true }, () => {}); }
export function removeThumbs(id) {
  for (const s of ['s', 'm', 'l']) fs.rm(path.join(config.dataDir, 'thumbs', id.slice(0, 2).toLowerCase(), `${id}-${s}.jpg`), { force: true }, () => {});
}

// ---------------------------------------------------------------- rename / move / copy

export function rename(file, name) {
  const n = cleanName(name);
  if (n === file.name) return file;
  const clash = childByName(file.parent_id, n);
  if (clash && clash.id !== file.id) throw new StorageError(`“${n}” already exists here.`, 409, 'exists');
  db.prepare('UPDATE files SET name = ?, etag = ?, updated_at = ?, mime = CASE WHEN is_folder = 1 THEN mime ELSE ? END WHERE id = ?')
    .run(n, newId(6), now(), file.is_folder ? null : (file.mime && !/octet-stream/.test(file.mime) && path.extname(n) === path.extname(file.name) ? file.mime : mimeOf(n)), file.id);
  touch(file.parent_id);
  const row = getFile(file.id);
  events.emit('changed', row);
  return row;
}

export function move(file, newParentId, newName, { overwrite = false } = {}) {
  const dest = requireFolder(newParentId);
  if (!file.parent_id) throw new StorageError('You can’t move this folder.', 403, 'forbidden');
  if (dest.owner !== file.owner) throw new StorageError('Items can only be moved within the same owner’s Drive.', 403, 'forbidden');
  if (file.is_folder && isInside(dest, file.id)) throw new StorageError('A folder can’t be moved inside itself.', 409, 'conflict');
  const n = cleanName(newName ?? file.name);
  const clash = childByName(dest.id, n);
  if (clash && clash.id !== file.id) {
    if (!overwrite) throw new StorageError(`“${n}” already exists there.`, 409, 'exists');
    trash(clash);
  }
  const oldParent = file.parent_id;
  db.prepare('UPDATE files SET parent_id = ?, name = ?, etag = ?, updated_at = ? WHERE id = ?').run(dest.id, n, newId(6), now(), file.id);
  touch(oldParent); touch(dest.id);
  const row = getFile(file.id);
  for (const f of row.is_folder ? subtree(row.id) : [row]) events.emit('changed', f);
  return row;
}

export async function copy(file, destParentId, newName, { overwrite = false, rename: keepBoth = false } = {}) {
  const dest = requireFolder(destParentId);
  if (file.is_folder && isInside(dest, file.id)) throw new StorageError('A folder can’t be copied inside itself.', 409, 'conflict');
  let n = cleanName(newName ?? file.name);
  const clash = childByName(dest.id, n);
  if (clash) {
    if (keepBoth) n = uniqueName(dest.id, n);
    else if (overwrite) trash(clash);
    else throw new StorageError(`“${n}” already exists there.`, 409, 'exists');
  }
  if (!file.is_folder) {
    return writeFile(dest.id, n, blobFile(file), { mtime: file.modified_at, mime: file.mime, size: file.size, replace: false });
  }
  const folder = createFolder(dest.owner, dest.id, n);
  for (const c of listChildren(file.id)) await copy(c, folder.id);
  return folder;
}

// ---------------------------------------------------------------- trash

export function trash(file) {
  if (!file.parent_id) throw new StorageError('You can’t remove this folder.', 403, 'forbidden');
  const t = now();
  db.transaction(() => {
    db.prepare(`WITH RECURSIVE s(id) AS (SELECT ? UNION ALL SELECT f.id FROM files f JOIN s ON f.parent_id = s.id)
      UPDATE files SET trashed_at = COALESCE(trashed_at, ?), updated_at = ? WHERE id IN (SELECT id FROM s)`).run(file.id, t, t);
    db.prepare('UPDATE files SET trash_root = 1, trashed_at = ? WHERE id = ?').run(t, file.id);
  })();
  touch(file.parent_id);
  events.emit('trashed', file);
}

export function restore(file) {
  if (!file.trash_root) return file;
  let parent = getFile(file.parent_id);
  // Parent gone or still in the trash: put it back at the top of the owner's Drive.
  if (!parent || parent.trashed_at) parent = getFile(q.user.get(file.owner).root_id);
  const n = uniqueName(parent.id, file.name);
  db.transaction(() => {
    // Rename first (still trashed, so the unique-name index doesn't apply yet), then bring the subtree back.
    db.prepare('UPDATE files SET trash_root = 0, parent_id = ?, name = ? WHERE id = ?').run(parent.id, n, file.id);
    db.prepare(`WITH RECURSIVE s(id) AS (SELECT ? UNION ALL SELECT f.id FROM files f JOIN s ON f.parent_id = s.id AND f.trash_root = 0)
      UPDATE files SET trashed_at = NULL, updated_at = ? WHERE id IN (SELECT id FROM s)`).run(file.id, now());
  })();
  touch(parent.id);
  const row = getFile(file.id);
  for (const f of row.is_folder ? subtree(row.id) : [row]) if (!f.trashed_at) events.emit('changed', f);
  return row;
}

export function destroy(file) {
  const rows = subtree(file.id);
  db.prepare('DELETE FROM files WHERE id = ?').run(file.id);
  for (const r of rows) { removeBlob(r.blob); removeThumbs(r.id); }
  touch(file.parent_id);
  events.emit('removed', rows.map((r) => r.id));
}

export function emptyTrash(owner) {
  const roots = db.prepare('SELECT * FROM files WHERE owner = ? AND trash_root = 1').all(owner);
  for (const r of roots) destroy(r);
  return roots.length;
}

// Trash empties itself after TRASH_DAYS, like Drive.
setInterval(() => {
  const old = db.prepare('SELECT * FROM files WHERE trash_root = 1 AND trashed_at < ?').all(now() - config.trashDays * 864e5);
  for (const f of old) destroy(f);
  // Leftover partial uploads
  const tmp = path.join(config.dataDir, 'tmp');
  for (const n of fs.readdirSync(tmp)) {
    try { if (fs.statSync(path.join(tmp, n)).mtimeMs < now() - 864e5) fs.rmSync(path.join(tmp, n), { force: true, recursive: true }); } catch { /* */ }
  }
}, 6 * 3600e3).unref();
