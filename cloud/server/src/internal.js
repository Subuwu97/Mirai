// Server-to-server API for the rest of the suite (Mail "Save to Cloud", Tsunami "Pick from Cloud").
// Callers sign a short-lived JWT with SUITE_SECRET naming the user; see auth.js → internalAuth.
import express from 'express';
import { db } from './db.js';
import { internalAuth } from './auth.js';
import * as S from './storage.js';
import { roleFor, canWrite } from './access.js';
import { fileOut, sendContent } from './api.js';
import { kindOf } from './mime.js';

export const internal = express.Router();
internal.use(internalAuth);

function load(req, id, write = false) {
  const f = !id || id === 'root' ? S.getFile(req.user.root_id) : S.getFile(id);
  const role = roleFor(req.user, f);
  if (!f || !role || f.trashed_at || (write && !canWrite(role))) throw new S.StorageError('Not found', 404, 'not_found');
  return f;
}

const out = (f, user) => ({ ...fileOut(f, { me: user }), thumb: null, url: null });

internal.get('/me', (req, res) => res.json({ used: S.usageOf(req.user.sub), quota: S.quotaOf(req.user), root_id: req.user.root_id }));

/** Folder listing for pickers. ?kind=video|image|folder narrows files (folders are always listed). */
internal.get('/folders/:id', (req, res) => {
  const f = load(req, req.params.id);
  const kind = String(req.query.kind || '');
  const items = S.listChildren(f.id).filter((c) => c.is_folder || !kind || kindOf(c) === kind);
  const chain = S.ancestry(f);
  res.json({
    folder: out(f, req.user),
    path: chain.filter((x) => roleFor(req.user, x)).map((x) => ({ id: x.id, name: x.parent_id ? x.name : 'My Drive' })),
    items: items.map((c) => out(c, req.user)),
    writable: canWrite(roleFor(req.user, f)),
  });
});

internal.get('/search', (req, res) => {
  const q = `%${String(req.query.q || '').toLowerCase().replace(/[%_]/g, '').slice(0, 100)}%`;
  const kind = String(req.query.kind || '');
  const extra = kind === 'video' ? `AND mime LIKE 'video/%'` : kind === 'image' ? `AND mime LIKE 'image/%'` : '';
  const rows = db.prepare(`SELECT * FROM files WHERE owner = ? AND trashed_at IS NULL AND parent_id IS NOT NULL AND lower(name) LIKE ? ${extra}
    ORDER BY is_folder DESC, modified_at DESC LIMIT 100`).all(req.user.sub, q);
  res.json({ items: rows.map((r) => out(r, req.user)) });
});

internal.get('/files/:id', (req, res) => res.json(out(load(req, req.params.id), req.user)));

internal.get('/files/:id/content', (req, res) => {
  const f = load(req, req.params.id);
  if (f.is_folder) return res.status(400).json({ error: 'is_folder' });
  sendContent(req, res, f, { download: true });
});

/** PUT /internal/upload?parent=ID&name=… — body is the file. Never overwrites: keeps both. */
internal.put('/upload', (req, res, next) => {
  const parent = load(req, String(req.query.parent || 'root'), true);
  if (!parent.is_folder) throw new S.StorageError('Not a folder', 400);
  S.writeFile(parent.id, String(req.query.name || 'Untitled'), req, { replace: 'rename', size: req.get('content-length'), mime: req.get('content-type'), mtime: req.query.mtime })
    .then((f) => res.status(201).json({ ...out(f, req.user), folder_name: parent.parent_id ? parent.name : 'My Drive' }))
    .catch(next);
});

internal.post('/folders', express.json(), (req, res) => {
  const parent = load(req, req.body.parent_id || 'root', true);
  res.status(201).json(out(S.createFolder(req.user.sub, parent.id, req.body.name || 'Untitled folder', { unique: true }), req.user));
});

internal.use((err, req, res, next) => {
  if (err instanceof S.StorageError) return res.status(err.status).json({ error: err.code, message: err.message });
  console.error('[cloud internal]', err);
  res.status(500).json({ error: 'server_error', message: err.message });
});
