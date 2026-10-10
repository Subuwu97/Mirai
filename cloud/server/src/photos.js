// Mirai Photos: a timeline, albums, people and places over the images and videos in "My Drive/Photos".
// Photos are ordinary Cloud files, so they count toward the same storage and show up over WebDAV —
// which also means any WebDAV backup app (PhotoSync, FolderSync…) can back up a phone into Photos.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import exifr from 'exifr';
import { config } from './config.js';
import { db, now, newId } from './db.js';
import { requireUser } from './auth.js';
import * as S from './storage.js';
import { ensureThumb, sendThumb, thumbPath } from './thumbs.js';
import { sendContent, sendZip } from './api.js';
import { reverseGeocode } from './geocode.js';
import { probeAny, cropThumb } from '../../../shared/media.js';

const isMedia = (f) => f && !f.is_folder && /^(image\/(?!svg|x-icon|gif)|video\/)/.test(f.mime || '');

// ---------------------------------------------------------------- keeping the index in step with storage

function photosRootOf(owner) {
  const u = db.prepare('SELECT photos_id FROM users WHERE sub = ?').get(owner);
  return u?.photos_id || null;
}

function track(f) {
  const root = photosRootOf(f.owner);
  const inside = root && isMedia(f) && S.isInside(f, root);
  const row = db.prepare('SELECT file_id, sha256 FROM photos WHERE file_id = ?').get(f.id);
  if (!inside) {
    if (row) { db.prepare('DELETE FROM photos WHERE file_id = ?').run(f.id); refreshPeople(f.owner); }
    return;
  }
  if (!row) {
    db.prepare(`INSERT INTO photos (file_id, owner, is_video, taken_at, state, faces_state) VALUES (?,?,?,?, 'pending', ?)`)
      .run(f.id, f.owner, /^video\//.test(f.mime) ? 1 : 0, f.modified_at, /^video\//.test(f.mime) ? 'skip' : 'pending');
  } else if (row.sha256 && row.sha256 !== f.sha256) {
    // Content replaced (e.g. an edited copy saved over WebDAV): index again and look for faces again.
    db.prepare(`UPDATE photos SET state = 'pending', faces_state = CASE WHEN is_video = 1 THEN 'skip' ELSE 'pending' END WHERE file_id = ?`).run(f.id);
  } else return;
  enqueue(f.id);
}

S.events.on('changed', (f) => { try { track(f); } catch (e) { console.error('[photos] track', e.message); } });
S.events.on('removed', () => {
  // Rows are removed by ON DELETE CASCADE; people counts follow.
  for (const { owner } of db.prepare('SELECT DISTINCT owner FROM people').all()) refreshPeople(owner);
});

/** Adds any media already in the Photos folder that isn't indexed yet (first use, or files added while the server was off). */
export function sweep(owner) {
  const root = photosRootOf(owner);
  if (!root) return 0;
  const rows = db.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT f.id FROM files f JOIN t ON f.parent_id = t.id WHERE f.trashed_at IS NULL)
    SELECT files.* FROM files JOIN t ON t.id = files.id LEFT JOIN photos p ON p.file_id = files.id WHERE files.is_folder = 0 AND p.file_id IS NULL`).all(root);
  for (const f of rows) track(f);
  return rows.length;
}

// ---------------------------------------------------------------- indexing queue

const queue = [];
let active = 0;
function enqueue(id) { if (!queue.includes(id)) queue.push(id); pump(); }
function pump() {
  while (active < config.thumbConcurrency && queue.length) {
    const id = queue.shift();
    active++;
    indexOne(id).catch((e) => {
      console.error(`[photos] ${id}:`, e.message);
      db.prepare(`UPDATE photos SET state = 'failed', faces_state = 'skip', indexed_at = ? WHERE file_id = ?`).run(now(), id);
    }).finally(() => { active--; pump(); });
  }
}

function parseIso6709(s) {
  const m = String(s || '').match(/([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : null;
}

async function indexOne(id) {
  const f = S.getFile(id);
  const p = db.prepare('SELECT * FROM photos WHERE file_id = ?').get(id);
  if (!f || !p) return;
  const src = S.blobFile(f);
  let taken = null; let width = null; let height = null; let duration = null; let gps = null; let camera = null;
  if (p.is_video) {
    const info = await probeAny(config.ffprobe, src).catch(() => null);
    if (info) {
      ({ width, height, duration } = info);
      if (info.created && Date.parse(info.created) > 0) taken = Date.parse(info.created);
      gps = parseIso6709(info.location);
    }
  } else {
    const ex = await exifr.parse(src, { tiff: true, exif: true, gps: true, ifd1: false, xmp: false, icc: false, iptc: false,
      pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'ExifImageWidth', 'ExifImageHeight', 'ImageWidth', 'ImageHeight', 'Orientation', 'latitude', 'longitude', 'Make', 'Model'] }).catch(() => null);
    if (ex) {
      const d = ex.DateTimeOriginal || ex.CreateDate;
      if (d instanceof Date && !isNaN(d)) {
        taken = d.getTime();
        // exifr reads the wall-clock time as server-local time; correct it when the camera recorded its UTC offset.
        const off = String(ex.OffsetTimeOriginal || '').match(/^([+-])(\d\d):(\d\d)$/);
        if (off) taken = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) - (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3])) * 60e3;
      }
      width = ex.ExifImageWidth || ex.ImageWidth || null;
      height = ex.ExifImageHeight || ex.ImageHeight || null;
      if ([5, 6, 7, 8].includes(ex.Orientation) && width && height) [width, height] = [height, width];
      if (Number.isFinite(ex.latitude) && Number.isFinite(ex.longitude)) gps = { lat: ex.latitude, lon: ex.longitude };
      camera = [ex.Make, ex.Model].filter(Boolean).join(' ').replace(/^(\w+) \1/i, '$1').trim().slice(0, 80) || null;
    }
    if (!width || !height) {
      const info = await probeAny(config.ffprobe, src).catch(() => null);
      if (info) ({ width, height } = info);
    }
  }
  if (!taken || taken < Date.UTC(1971, 0, 1) || taken > now() + 864e5) taken = f.modified_at;
  const place = gps && config.geocode ? reverseGeocode(gps.lat, gps.lon) : null;
  await ensureThumb(f, 's').catch(() => {});
  db.prepare(`UPDATE photos SET taken_at = ?, width = ?, height = ?, duration = ?, lat = ?, lon = ?, city = ?, region = ?, country = ?, camera = ?,
    state = 'ready', indexed_at = ?, sha256 = ? WHERE file_id = ?`).run(taken, width, height, duration, gps?.lat ?? null, gps?.lon ?? null,
    place?.city || null, place?.region || null, place?.country || null, camera, now(), f.sha256, id);
}

export function startPhotos() {
  for (const { sub } of db.prepare('SELECT sub FROM users WHERE photos_id IS NOT NULL').all()) sweep(sub);
  const pending = db.prepare(`SELECT file_id FROM photos WHERE state = 'pending'`).all();
  pending.forEach((r) => enqueue(r.file_id));
  if (pending.length) console.log(`[photos] indexing ${pending.length} item(s)`);
}

// ---------------------------------------------------------------- people (face clusters)

const FACE_MATCH = Number(process.env.FACE_MATCH || 0.5);
const toVec = (buf) => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const toBuf = (v) => Buffer.from(new Float32Array(v).buffer);

/** Same scale as Human's similarity(): Euclidean distance, multiplier 25, normalised to 0.2…0.8 → 0…1. */
function similarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; sum += d * d; }
  const dist = Math.round(100 * 25 * sum) / 100;
  if (dist === 0) return 1;
  const norm = (1 - Math.sqrt(dist) / 100 - 0.2) / 0.6;
  return Math.max(0, Math.min(1, norm));
}

function refreshPeople(owner) {
  db.prepare(`UPDATE people SET count = (SELECT COUNT(*) FROM faces fa JOIN files f ON f.id = fa.file_id WHERE fa.person_id = people.id AND f.trashed_at IS NULL) WHERE owner = ?`).run(owner);
  db.prepare(`UPDATE people SET cover_face = (SELECT id FROM faces WHERE person_id = people.id ORDER BY score DESC LIMIT 1)
    WHERE owner = ? AND (cover_face IS NULL OR cover_face NOT IN (SELECT id FROM faces WHERE person_id = people.id))`).run(owner);
  db.prepare(`DELETE FROM people WHERE owner = ? AND name = '' AND id NOT IN (SELECT DISTINCT person_id FROM faces WHERE person_id IS NOT NULL)`).run(owner);
}

function recomputeCentroid(personId) {
  const rows = db.prepare('SELECT embedding FROM faces WHERE person_id = ?').all(personId);
  if (!rows.length) return;
  const c = new Float32Array(toVec(rows[0].embedding).length);
  for (const r of rows) { const v = toVec(r.embedding); for (let i = 0; i < c.length; i++) c[i] += v[i] / rows.length; }
  db.prepare('UPDATE people SET centroid = ?, count = ? WHERE id = ?').run(toBuf(c), rows.length, personId);
}

function assignFace(owner, faceId, emb) {
  const people = db.prepare('SELECT id, centroid FROM people WHERE owner = ? AND centroid IS NOT NULL').all(owner);
  let best = null; let bestSim = 0;
  for (const p of people) {
    const s = similarity(emb, toVec(p.centroid));
    if (s > bestSim) { bestSim = s; best = p; }
  }
  if (best && bestSim >= FACE_MATCH) {
    db.prepare('UPDATE faces SET person_id = ? WHERE id = ?').run(best.id, faceId);
    recomputeCentroid(best.id);
    return;
  }
  // No known person: look for a lone face that matches and start a new person from the pair.
  const loose = db.prepare(`SELECT id, embedding FROM faces WHERE owner = ? AND person_id IS NULL AND id != ? ORDER BY created_at DESC LIMIT 4000`).all(owner, faceId);
  let mate = null; let mateSim = 0;
  for (const l of loose) {
    const s = similarity(emb, toVec(l.embedding));
    if (s > mateSim) { mateSim = s; mate = l; }
  }
  if (mate && mateSim >= FACE_MATCH) {
    const pid = newId(8);
    db.prepare('INSERT INTO people (id, owner, created_at) VALUES (?,?,?)').run(pid, owner, now());
    db.prepare(`UPDATE faces SET person_id = ? WHERE id IN (?, ?)`).run(pid, faceId, mate.id);
    recomputeCentroid(pid);
  }
}

// ---------------------------------------------------------------- API (served on the Photos origin)

export const photosApi = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

photosApi.get('/me', (req, res) => {
  const base = { accountsUrl: config.accountsUrl, brand: config.brand, cloudUrl: config.cloud.publicUrl, cloudName: config.cloudName };
  if (!req.user) return res.json({ ...base, user: null });
  const u = req.user;
  const root = S.photosFolder(u);
  res.json({
    ...base,
    user: { name: u.name, email: u.email, picture: u.picture, settings: JSON.parse(u.settings || '{}') },
    storage: { used: S.usageOf(u.sub), quota: S.quotaOf(u) },
    folder: { id: root.id, url: `${config.cloud.publicUrl}/folders/${root.id}`, dav: `${config.cloud.publicUrl}/dav/Photos/` },
  });
});

photosApi.use(requireUser);
photosApi.use((req, res, next) => { req.photosRoot = S.photosFolder(req.user); next(); });

const VISIBLE = `p.owner = ? AND f.trashed_at IS NULL AND p.state != 'failed'`;
const itemOut = (r) => ({
  id: r.file_id, taken_at: r.taken_at, w: r.width, h: r.height, video: !!r.is_video, duration: r.duration, favorite: !!r.favorite,
  archived: !!r.archived, name: r.name, thumb: `/api/photos/${r.file_id}/thumb?v=${r.etag}`, ready: r.state === 'ready',
});
const SELECT = 'SELECT p.*, f.name, f.etag, f.size, f.mime, f.modified_at, f.trashed_at FROM photos p JOIN files f ON f.id = p.file_id';

photosApi.get('/timeline', (req, res) => {
  const where = [VISIBLE]; const params = [req.user.sub];
  if (req.query.favorites) where.push('p.favorite = 1');
  else if (req.query.archived) where.push('p.archived = 1');
  else if (!req.query.all) where.push('p.archived = 0');
  if (req.query.videos) where.push('p.is_video = 1');
  if (Number(req.query.before)) { where.push('p.taken_at < ?'); params.push(Number(req.query.before)); }
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 240));
  const rows = db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.taken_at DESC, p.file_id LIMIT ?`).all(...params, limit);
  const pending = db.prepare(`SELECT COUNT(*) n FROM photos WHERE owner = ? AND state = 'pending'`).get(req.user.sub).n;
  res.json({ items: rows.map(itemOut), next: rows.length === limit ? rows[rows.length - 1].taken_at : null, indexing: pending });
});

/** Months that have photos, for the date scrubber. */
photosApi.get('/timeline/months', (req, res) => {
  const rows = db.prepare(`SELECT strftime('%Y-%m', p.taken_at / 1000, 'unixepoch', 'localtime') m, COUNT(*) n, MAX(p.taken_at) last
    FROM photos p JOIN files f ON f.id = p.file_id WHERE ${VISIBLE} AND p.archived = 0 GROUP BY m ORDER BY m DESC`).all(req.user.sub);
  res.json(rows);
});

function loadPhoto(req, id) {
  const r = db.prepare(`${SELECT} WHERE p.file_id = ? AND p.owner = ?`).get(id, req.user.sub);
  if (!r) throw new S.StorageError('Not found', 404, 'not_found');
  return r;
}

photosApi.get('/photos/:id', (req, res) => {
  const r = loadPhoto(req, req.params.id);
  const faces = db.prepare(`SELECT fa.id, fa.box, fa.person_id, pe.name FROM faces fa LEFT JOIN people pe ON pe.id = fa.person_id WHERE fa.file_id = ?`).all(r.file_id);
  const albums = db.prepare('SELECT a.id, a.title FROM album_items ai JOIN albums a ON a.id = ai.album_id WHERE ai.file_id = ?').all(r.file_id);
  const f = S.getFile(r.file_id);
  res.json({
    ...itemOut(r), size: r.size, mime: r.mime, camera: r.camera, lat: r.lat, lon: r.lon,
    place: r.city ? { city: r.city, region: r.region, country: r.country } : null,
    folder: S.ancestry(f).slice(1, -1).map((x) => x.name).join('/'),
    url: `/api/photos/${r.file_id}/content`, cloud_url: `${config.cloud.publicUrl}/file/${r.file_id}`,
    faces: faces.map((x) => ({ id: x.id, box: JSON.parse(x.box), person_id: x.person_id, name: x.name })),
    albums, trashed: !!r.trashed_at,
  });
});

photosApi.get('/photos/:id/thumb', (req, res) => {
  const r = loadPhoto(req, req.params.id);
  sendThumb(res, S.getFile(r.file_id), String(req.query.s || 's'));
});

photosApi.get('/photos/:id/content', (req, res) => {
  const r = loadPhoto(req, req.params.id);
  sendContent(req, res, S.getFile(r.file_id), { download: !!req.query.download });
});

photosApi.patch('/photos', (req, res) => {
  const ids = [].concat(req.body.ids || []).map(String);
  const b = req.body;
  for (const id of ids) {
    const r = loadPhoto(req, id);
    if (b.favorite !== undefined) db.prepare('UPDATE photos SET favorite = ? WHERE file_id = ?').run(b.favorite ? 1 : 0, r.file_id);
    if (b.archived !== undefined) db.prepare('UPDATE photos SET archived = ? WHERE file_id = ?').run(b.archived ? 1 : 0, r.file_id);
    if (Number(b.taken_at) > 0) db.prepare('UPDATE photos SET taken_at = ? WHERE file_id = ?').run(Number(b.taken_at), r.file_id);
  }
  res.json({ ok: true });
});

photosApi.post('/photos/trash', (req, res) => {
  for (const id of [].concat(req.body.ids || []).map(String)) { const f = S.getFile(loadPhoto(req, id).file_id); if (!f.trashed_at) S.trash(f); }
  refreshPeople(req.user.sub);
  res.json({ ok: true });
});
photosApi.post('/photos/restore', (req, res) => {
  for (const id of [].concat(req.body.ids || []).map(String)) {
    // Restore the trashed item (the photo itself, or the folder it was trashed with).
    let f = S.getFile(loadPhoto(req, id).file_id);
    while (f && f.trashed_at && !f.trash_root) f = S.getFile(f.parent_id);
    if (f?.trash_root) S.restore(f);
  }
  refreshPeople(req.user.sub);
  res.json({ ok: true });
});
photosApi.post('/photos/delete', (req, res) => {
  for (const id of [].concat(req.body.ids || []).map(String)) { const f = S.getFile(loadPhoto(req, id).file_id); if (f.trash_root) S.destroy(f); }
  res.json({ ok: true });
});
photosApi.get('/trash', (req, res) => {
  const rows = db.prepare(`${SELECT} WHERE p.owner = ? AND f.trashed_at IS NOT NULL ORDER BY f.trashed_at DESC LIMIT 1000`).all(req.user.sub);
  res.json({ items: rows.map((r) => ({ ...itemOut(r), trashed_at: r.trashed_at })), days: config.trashDays });
});

photosApi.get('/download', (req, res) => {
  const files = String(req.query.ids || '').split(',').map((id) => db.prepare('SELECT file_id FROM photos WHERE file_id = ? AND owner = ?').get(id, req.user.sub)).filter(Boolean).map((r) => S.getFile(r.file_id));
  if (!files.length) return res.status(404).end();
  sendZip(res, files, `Photos-${new Date().toISOString().slice(0, 10)}.zip`);
});

// ---- backup / upload

/** Which of these (sha256 + size) are already in Photos? Lets the phone skip what's backed up. */
photosApi.post('/backup/check', (req, res) => {
  const items = [].concat(req.body.items || []).slice(0, 2000);
  const have = [];
  const q = db.prepare(`SELECT 1 FROM files f JOIN photos p ON p.file_id = f.id WHERE f.owner = ? AND f.sha256 = ? AND f.size = ? AND f.trashed_at IS NULL LIMIT 1`);
  items.forEach((it, i) => { if (it?.sha256 && q.get(req.user.sub, String(it.sha256), Number(it.size))) have.push(i); });
  res.json({ have });
});

/** PUT /api/upload?name=IMG_0001.HEIC&mtime=… — stores the file, then files it under Photos/YYYY/MM by the date it was taken. */
const uploading = new Map(); // sub -> uploads in progress (the "Uploading" folder is removed when the last one ends)
photosApi.put('/upload', wrap(async (req, res) => {
  const root = req.photosRoot;
  const sub = req.user.sub;
  uploading.set(sub, (uploading.get(sub) || 0) + 1);
  try {
    const inbox = S.ensureFolders(sub, root.id, ['Uploading']);
    const f = await S.writeFile(inbox.id, String(req.query.name || 'photo.jpg'), req, { replace: 'rename', mtime: req.query.mtime, size: req.get('content-length'), mime: req.get('content-type') });
    // Duplicate of something already backed up? Keep the original.
    const dup = db.prepare(`SELECT f.id FROM files f JOIN photos p ON p.file_id = f.id WHERE f.owner = ? AND f.sha256 = ? AND f.size = ? AND f.id != ? AND f.trashed_at IS NULL LIMIT 1`).get(sub, f.sha256, f.size, f.id);
    if (dup) { S.destroy(f); return res.json({ id: dup.id, duplicate: true }); }
    if (!isMedia(f)) { S.destroy(f); throw new S.StorageError('Only photos and videos can be added to Photos.', 415, 'unsupported'); }
    await indexOne(f.id).catch(() => {});
    const p = db.prepare('SELECT taken_at FROM photos WHERE file_id = ?').get(f.id);
    const d = new Date(p?.taken_at || f.modified_at);
    const dest = S.ensureFolders(sub, root.id, [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0')]);
    S.move(S.getFile(f.id), dest.id, S.uniqueName(dest.id, f.name));
    res.status(201).json({ id: f.id });
  } finally {
    const left = (uploading.get(sub) || 1) - 1;
    if (left) uploading.set(sub, left);
    else {
      uploading.delete(sub);
      const inbox = S.childByName(root.id, 'Uploading');
      if (inbox && !S.listChildren(inbox.id).length) S.destroy(inbox);
    }
  }
}));

// ---- albums

const albumOut = (a, owner) => {
  const n = db.prepare('SELECT COUNT(*) n FROM album_items ai JOIN files f ON f.id = ai.file_id WHERE ai.album_id = ? AND f.trashed_at IS NULL').get(a.id).n;
  const cover = a.cover_id || db.prepare('SELECT ai.file_id FROM album_items ai JOIN photos p ON p.file_id = ai.file_id JOIN files f ON f.id = ai.file_id WHERE ai.album_id = ? AND f.trashed_at IS NULL ORDER BY p.taken_at DESC LIMIT 1').get(a.id)?.file_id;
  return { id: a.id, title: a.title, count: n, cover: cover ? `/api/photos/${cover}/thumb?s=m` : null, cover_id: cover || null, updated_at: a.updated_at,
    share_url: a.share_token ? `${config.photos.publicUrl}/share/${a.share_token}` : null };
};
const loadAlbum = (req) => {
  const a = db.prepare('SELECT * FROM albums WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  if (!a) throw new S.StorageError('Not found', 404, 'not_found');
  return a;
};
function addToAlbum(albumId, owner, ids) {
  const ins = db.prepare('INSERT OR IGNORE INTO album_items (album_id, file_id, added_at) VALUES (?,?,?)');
  let n = 0;
  for (const id of ids) if (db.prepare('SELECT 1 FROM photos WHERE file_id = ? AND owner = ?').get(String(id), owner)) n += ins.run(albumId, String(id), now()).changes;
  db.prepare('UPDATE albums SET updated_at = ? WHERE id = ?').run(now(), albumId);
  return n;
}

photosApi.get('/albums', (req, res) => res.json(db.prepare('SELECT * FROM albums WHERE owner = ? ORDER BY updated_at DESC').all(req.user.sub).map((a) => albumOut(a, req.user.sub))));
photosApi.post('/albums', (req, res) => {
  const id = newId(9);
  db.prepare('INSERT INTO albums (id, owner, title, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, req.user.sub, String(req.body.title || 'Untitled album').slice(0, 200), now(), now());
  addToAlbum(id, req.user.sub, [].concat(req.body.ids || []));
  res.status(201).json(albumOut(db.prepare('SELECT * FROM albums WHERE id = ?').get(id)));
});
photosApi.get('/albums/:id', (req, res) => {
  const a = loadAlbum(req);
  const rows = db.prepare(`${SELECT} JOIN album_items ai ON ai.file_id = p.file_id WHERE ai.album_id = ? AND f.trashed_at IS NULL ORDER BY p.taken_at DESC`).all(a.id);
  res.json({ ...albumOut(a), items: rows.map(itemOut) });
});
photosApi.patch('/albums/:id', (req, res) => {
  const a = loadAlbum(req);
  if (req.body.title !== undefined) db.prepare('UPDATE albums SET title = ? WHERE id = ?').run(String(req.body.title).slice(0, 200) || 'Untitled album', a.id);
  if (req.body.cover_id !== undefined) db.prepare('UPDATE albums SET cover_id = ? WHERE id = ?').run(req.body.cover_id || null, a.id);
  res.json(albumOut(db.prepare('SELECT * FROM albums WHERE id = ?').get(a.id)));
});
photosApi.delete('/albums/:id', (req, res) => { db.prepare('DELETE FROM albums WHERE id = ?').run(loadAlbum(req).id); res.json({ ok: true }); });
photosApi.post('/albums/:id/items', (req, res) => res.json({ added: addToAlbum(loadAlbum(req).id, req.user.sub, [].concat(req.body.ids || [])) }));
photosApi.post('/albums/:id/remove', (req, res) => {
  const a = loadAlbum(req);
  for (const id of [].concat(req.body.ids || [])) db.prepare('DELETE FROM album_items WHERE album_id = ? AND file_id = ?').run(a.id, String(id));
  res.json({ ok: true });
});
photosApi.post('/albums/:id/share', (req, res) => {
  const a = loadAlbum(req);
  if (!a.share_token) db.prepare('UPDATE albums SET share_token = ? WHERE id = ?').run(newId(15), a.id);
  res.json(albumOut(db.prepare('SELECT * FROM albums WHERE id = ?').get(a.id)));
});
photosApi.delete('/albums/:id/share', (req, res) => {
  db.prepare('UPDATE albums SET share_token = NULL WHERE id = ?').run(loadAlbum(req).id);
  res.json({ ok: true });
});

// ---- people

const personOut = (p) => ({ id: p.id, name: p.name, count: p.count, hidden: !!p.hidden, cover: p.cover_face ? `/api/faces/${p.cover_face}/thumb` : null });

photosApi.get('/people', (req, res) => {
  const rows = db.prepare(`SELECT * FROM people WHERE owner = ? AND (count >= 2 OR name != '') ORDER BY (name != '') DESC, count DESC`).all(req.user.sub);
  const pending = db.prepare(`SELECT COUNT(*) n FROM photos p JOIN files f ON f.id = p.file_id WHERE ${VISIBLE} AND p.faces_state = 'pending' AND p.state = 'ready'`).get(req.user.sub).n;
  res.json({ people: rows.map(personOut), pending });
});
photosApi.get('/people/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM people WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const rows = db.prepare(`${SELECT} WHERE ${VISIBLE} AND p.file_id IN (SELECT file_id FROM faces WHERE person_id = ?) ORDER BY p.taken_at DESC`).all(req.user.sub, p.id);
  res.json({ ...personOut(p), items: rows.map(itemOut) });
});
photosApi.patch('/people/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM people WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  if (!p) return res.status(404).end();
  if (req.body.name !== undefined) {
    const name = String(req.body.name).trim().slice(0, 100);
    // Giving two groups the same name merges them, like Google Photos.
    const same = name && db.prepare('SELECT id FROM people WHERE owner = ? AND lower(name) = lower(?) AND id != ?').get(req.user.sub, name, p.id);
    if (same) {
      db.prepare('UPDATE faces SET person_id = ? WHERE person_id = ?').run(same.id, p.id);
      db.prepare('DELETE FROM people WHERE id = ?').run(p.id);
      recomputeCentroid(same.id); refreshPeople(req.user.sub);
      return res.json({ merged_into: same.id });
    }
    db.prepare('UPDATE people SET name = ? WHERE id = ?').run(name, p.id);
  }
  if (req.body.hidden !== undefined) db.prepare('UPDATE people SET hidden = ? WHERE id = ?').run(req.body.hidden ? 1 : 0, p.id);
  res.json(personOut(db.prepare('SELECT * FROM people WHERE id = ?').get(p.id)));
});
photosApi.post('/people/:id/merge', (req, res) => {
  const p = db.prepare('SELECT * FROM people WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  const into = db.prepare('SELECT * FROM people WHERE id = ? AND owner = ?').get(String(req.body.into), req.user.sub);
  if (!p || !into || p.id === into.id) return res.status(400).json({ error: 'bad_request' });
  db.prepare('UPDATE faces SET person_id = ? WHERE person_id = ?').run(into.id, p.id);
  db.prepare('DELETE FROM people WHERE id = ?').run(p.id);
  recomputeCentroid(into.id); refreshPeople(req.user.sub);
  res.json(personOut(db.prepare('SELECT * FROM people WHERE id = ?').get(into.id)));
});
photosApi.delete('/faces/:id/person', (req, res) => {
  const f = db.prepare('SELECT * FROM faces WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  if (!f) return res.status(404).end();
  db.prepare('UPDATE faces SET person_id = NULL WHERE id = ?').run(f.id);
  if (f.person_id) recomputeCentroid(f.person_id);
  refreshPeople(req.user.sub);
  res.json({ ok: true });
});

photosApi.get('/faces/:id/thumb', wrap(async (req, res) => {
  const face = db.prepare('SELECT * FROM faces WHERE id = ? AND owner = ?').get(req.params.id, req.user.sub);
  if (!face) return res.status(404).end();
  const out = path.join(config.dataDir, 'faces', `${face.id}.jpg`);
  if (!fs.existsSync(out)) {
    const src = await ensureThumb(S.getFile(face.file_id), 'm');
    const [x, y, w, h] = JSON.parse(face.box);
    const pad = Math.max(w, h) * 0.35; const side = Math.max(w, h) + pad * 2;
    const cx = x + w / 2; const cy = y + h / 2;
    await cropThumb(config.ffmpeg, src, out, [Math.max(0, cx - side / 2), Math.max(0, cy - side / 2), Math.min(side, 1), Math.min(side, 1)], 192);
  }
  res.set('Cache-Control', 'private, max-age=86400').type('image/jpeg').sendFile(out);
}));

/** The browser finds faces (Human, WebGL) and posts boxes + descriptors here; see photos/web/src/lib/faces.js. */
photosApi.get('/faces/pending', (req, res) => {
  const rows = db.prepare(`${SELECT} WHERE ${VISIBLE} AND p.faces_state = 'pending' AND p.state = 'ready' ORDER BY p.taken_at DESC LIMIT ?`)
    .all(req.user.sub, Math.min(50, Number(req.query.limit) || 20));
  res.json(rows.map((r) => ({ id: r.file_id, url: `/api/photos/${r.file_id}/thumb?s=m&v=${r.etag}` })));
});

photosApi.post('/faces', express.json({ limit: '4mb' }), (req, res) => {
  const r = loadPhoto(req, String(req.body.id));
  const faces = [].concat(req.body.faces || []).slice(0, 40);
  db.transaction(() => {
    for (const old of db.prepare('SELECT id FROM faces WHERE file_id = ?').all(r.file_id)) fs.rm(path.join(config.dataDir, 'faces', `${old.id}.jpg`), { force: true }, () => {});
    db.prepare('DELETE FROM faces WHERE file_id = ?').run(r.file_id);
    for (const f of faces) {
      const box = [].concat(f.box || []).map(Number);
      const emb = [].concat(f.embedding || []).map(Number);
      if (box.length !== 4 || box[2] < 0.03 || emb.length < 64 || emb.some((n) => !Number.isFinite(n)) || Number(f.score) < 0.6) continue;
      const id = newId(9);
      db.prepare('INSERT INTO faces (id, owner, file_id, box, score, embedding, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, req.user.sub, r.file_id, JSON.stringify(box.map((n) => Math.round(n * 10000) / 10000)), Number(f.score) || 0, toBuf(emb), now());
      assignFace(req.user.sub, id, new Float32Array(emb));
    }
    db.prepare(`UPDATE photos SET faces_state = 'done' WHERE file_id = ?`).run(r.file_id);
  })();
  refreshPeople(req.user.sub);
  res.json({ ok: true });
});

// ---- places

photosApi.get('/places', (req, res) => {
  const rows = db.prepare(`SELECT p.city, p.region, p.country, COUNT(*) n, MAX(p.taken_at) last,
      (SELECT p2.file_id FROM photos p2 JOIN files f2 ON f2.id = p2.file_id WHERE p2.owner = p.owner AND p2.city = p.city AND p2.country = p.country AND f2.trashed_at IS NULL ORDER BY p2.taken_at DESC LIMIT 1) cover
    FROM photos p JOIN files f ON f.id = p.file_id WHERE ${VISIBLE} AND p.city IS NOT NULL AND p.archived = 0
    GROUP BY p.country, p.city ORDER BY n DESC`).all(req.user.sub);
  res.json(rows.map((r) => ({ city: r.city, region: r.region, country: r.country, count: r.n, cover: `/api/photos/${r.cover}/thumb?s=m` })));
});

photosApi.get('/places/photos', (req, res) => {
  const where = [VISIBLE]; const params = [req.user.sub];
  if (req.query.city) { where.push('p.city = ?'); params.push(String(req.query.city)); }
  if (req.query.country) { where.push('p.country = ?'); params.push(String(req.query.country)); }
  const rows = db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.taken_at DESC LIMIT 2000`).all(...params);
  res.json({ items: rows.map(itemOut) });
});

// ---- search: people, places, albums, file names, years and months

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
photosApi.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  if (!q) return res.json({ items: [], people: [], places: [], albums: [] });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const people = db.prepare(`SELECT * FROM people WHERE owner = ? AND lower(name) LIKE ? AND name != ''`).all(req.user.sub, like);
  const albums = db.prepare(`SELECT * FROM albums WHERE owner = ? AND lower(title) LIKE ?`).all(req.user.sub, like);
  const conds = ['lower(p.city) LIKE ?', 'lower(p.country) LIKE ?', 'lower(p.region) LIKE ?', 'lower(f.name) LIKE ?', 'lower(p.camera) LIKE ?'];
  const params = [like, like, like, like, like];
  if (people.length) { conds.push(`p.file_id IN (SELECT file_id FROM faces WHERE person_id IN (${people.map(() => '?').join(',')}))`); params.push(...people.map((p) => p.id)); }
  if (/^(19|20)\d\d$/.test(q)) { conds.push(`strftime('%Y', p.taken_at / 1000, 'unixepoch', 'localtime') = ?`); params.push(q); }
  const mi = MONTHS.findIndex((m) => m.startsWith(q) && q.length >= 3);
  if (mi >= 0) { conds.push(`strftime('%m', p.taken_at / 1000, 'unixepoch', 'localtime') = ?`); params.push(String(mi + 1).padStart(2, '0')); }
  if (/^videos?$/.test(q)) conds.push('p.is_video = 1');
  if (/^(favou?rites?|starred)$/.test(q)) conds.push('p.favorite = 1');
  const rows = db.prepare(`${SELECT} WHERE ${VISIBLE} AND (${conds.join(' OR ')}) ORDER BY p.taken_at DESC LIMIT 1000`).all(req.user.sub, ...params);
  res.json({ items: rows.map(itemOut), people: people.map(personOut), albums: albums.map((a) => albumOut(a)) });
});

photosApi.patch('/settings', (req, res) => {
  const s = { ...JSON.parse(req.user.settings || '{}') };
  if (req.body.faces !== undefined) s.faces = !!req.body.faces;
  db.prepare('UPDATE users SET settings = ? WHERE sub = ?').run(JSON.stringify(s), req.user.sub);
  res.json(s);
});

photosApi.use((err, req, res, next) => {
  if (err instanceof S.StorageError) return res.status(err.status).json({ error: err.code, message: err.message });
  console.error('[photos]', err);
  res.status(500).json({ error: 'server_error', message: err.message });
});

// ---------------------------------------------------------------- shared albums (anyone with the link)

export const sharedAlbumApi = express.Router();
const sharedAlbum = (token) => db.prepare('SELECT * FROM albums WHERE share_token = ?').get(String(token || ''));

sharedAlbumApi.get('/:token', (req, res) => {
  const a = sharedAlbum(req.params.token);
  if (!a) return res.status(404).json({ error: 'not_found', message: 'This album link doesn’t work anymore.' });
  const owner = db.prepare('SELECT name, picture FROM users WHERE sub = ?').get(a.owner);
  const rows = db.prepare(`${SELECT} JOIN album_items ai ON ai.file_id = p.file_id WHERE ai.album_id = ? AND f.trashed_at IS NULL ORDER BY p.taken_at DESC`).all(a.id);
  const base = `/api/shared/${req.params.token}`;
  res.json({
    title: a.title, owner,
    items: rows.map((r) => ({ ...itemOut(r), thumb: `${base}/${r.file_id}/thumb?v=${r.etag}`, url: `${base}/${r.file_id}/content` })),
  });
});
function sharedItem(req, res) {
  const a = sharedAlbum(req.params.token);
  const ok = a && db.prepare('SELECT 1 FROM album_items ai JOIN files f ON f.id = ai.file_id WHERE ai.album_id = ? AND ai.file_id = ? AND f.trashed_at IS NULL').get(a.id, req.params.id);
  if (!ok) { res.status(404).end(); return null; }
  return S.getFile(req.params.id);
}
sharedAlbumApi.get('/:token/:id/thumb', (req, res) => { const f = sharedItem(req, res); if (f) sendThumb(res, f, String(req.query.s || 's')); });
sharedAlbumApi.get('/:token/:id/content', (req, res) => { const f = sharedItem(req, res); if (f) sendContent(req, res, f, { download: !!req.query.download }); });
sharedAlbumApi.get('/:token/download', (req, res) => {
  const a = sharedAlbum(req.params.token);
  if (!a) return res.status(404).end();
  const files = db.prepare('SELECT f.* FROM album_items ai JOIN files f ON f.id = ai.file_id WHERE ai.album_id = ? AND f.trashed_at IS NULL').all(a.id);
  sendZip(res, files, `${a.title}.zip`);
});

export { thumbPath };
