// WebDAV (RFC 4918, class 1 + 2) so Windows, macOS, Linux file managers and phone apps can mount
// Minami Cloud as a drive: https://cloud.example.com/dav/  — username = your address, password = an app password.
import express from 'express';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { db, now } from './db.js';
import { davUser } from './auth.js';
import * as S from './storage.js';
import { sendContent } from './api.js';
import { parseXml, deep, find, multistatus, requestedProps, httpDate, esc } from '../../../shared/xml.js';

export const dav = express.Router();
const D = 'DAV:';
const MS = 'urn:schemas-microsoft-com:';
const realm = `Basic realm="${config.cloudName}", charset="UTF-8"`;

const readBody = (req, max = 1024 * 1024) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

/** "/dav/a/b%20c/" → ['a', 'b c'] */
function segmentsOf(p) {
  return String(p).split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
}
const hrefOf = (segs, folder) => `/dav/${segs.map((s) => encodeURIComponent(s)).join('/')}${folder && segs.length ? '/' : ''}`;

function destination(req) {
  const d = req.get('destination');
  if (!d) return null;
  let p;
  try { p = new URL(d, `http://${req.get('host')}`).pathname; } catch { return null; }
  if (!p.startsWith('/dav')) return null;
  return segmentsOf(p.slice(4));
}

// ---------------------------------------------------------------- auth

dav.use(async (req, res, next) => {
  res.set({ DAV: '1, 2', 'MS-Author-Via': 'DAV' });
  if (req.method === 'OPTIONS') {
    res.set('Allow', 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, COPY, MOVE, LOCK, UNLOCK');
    return res.status(200).end();
  }
  const u = await davUser(req);
  if (u?.insecure) return res.status(403).type('text').send('Use https:// to connect, or connect from your own network.');
  if (!u) return res.status(401).set('WWW-Authenticate', realm).type('text').send('Sign in with your address and an app password (Account → Security → App passwords).');
  req.user = u;
  req.segs = segmentsOf(req.path);
  req.target = S.resolvePath(u.root_id, req.segs);
  next();
});

// ---------------------------------------------------------------- PROPFIND / PROPPATCH

function propsFor(user, f, segs, wanted) {
  const folder = !!f.is_folder;
  const all = [
    { ns: D, name: 'displayname', value: f.parent_id ? f.name : config.cloudName },
    { ns: D, name: 'resourcetype', value: folder ? { xml: '<d:collection/>' } : null },
    { ns: D, name: 'getlastmodified', value: httpDate(f.modified_at) },
    { ns: D, name: 'creationdate', value: new Date(f.created_at).toISOString() },
    { ns: D, name: 'getetag', value: `"${f.etag}"` },
    { ns: D, name: 'supportedlock', value: { xml: '<d:lockentry><d:lockscope><d:exclusive/></d:lockscope><d:locktype><d:write/></d:locktype></d:lockentry>' } },
    { ns: D, name: 'lockdiscovery', value: null },
    { ns: MS, name: 'Win32FileAttributes', value: folder ? '00000010' : '00000020' },
  ];
  if (!folder) {
    all.push({ ns: D, name: 'getcontentlength', value: String(f.size) }, { ns: D, name: 'getcontenttype', value: f.mime || 'application/octet-stream' });
  } else if (!f.parent_id || wanted) {
    const used = S.usageOf(user.sub);
    all.push({ ns: D, name: 'quota-used-bytes', value: String(used) }, { ns: D, name: 'quota-available-bytes', value: String(Math.max(0, S.quotaOf(user) - used)) });
  }
  if (!wanted) return { props: all.filter((p) => !p.name.startsWith('quota') || !f.parent_id) };
  if (wanted === 'names') return { props: all.map((p) => ({ ns: p.ns, name: p.name, value: null })) };
  const props = []; const missing = [];
  for (const w of wanted) {
    const hit = all.find((p) => p.name === w.name && p.ns === w.ns);
    if (hit) props.push(hit); else missing.push(w);
  }
  return { props, missing };
}

const dav_propfind = async (req, res) => {
  const f = req.target;
  if (!f || f.trashed_at) return res.status(404).end();
  const doc = parseXml(await readBody(req));
  const wanted = requestedProps(doc);
  const depth = req.get('depth') === '0' ? 0 : 1;
  const out = [{ href: hrefOf(req.segs, f.is_folder), ...propsFor(req.user, f, req.segs, wanted) }];
  if (depth && f.is_folder) {
    for (const c of S.listChildren(f.id)) out.push({ href: hrefOf([...req.segs, c.name], c.is_folder), ...propsFor(req.user, c, [...req.segs, c.name], wanted) });
  }
  res.status(207).type('application/xml; charset=utf-8').send(multistatus(out));
};

const dav_proppatch = async (req, res) => {
  const f = req.target;
  if (!f) return res.status(404).end();
  const doc = parseXml(await readBody(req));
  const names = [];
  for (const set of doc?.children || []) {
    const prop = find(set, 'prop', D);
    for (const p of prop?.children || []) {
      names.push({ ns: p.ns, name: p.name, value: null });
      // Keep the file's own time when Windows / macOS copy it in.
      if (set.name === 'set' && (p.name === 'Win32LastModifiedTime' || p.name === 'getlastmodified') && p.text) {
        const t = Date.parse(p.text);
        if (t > 0) db.prepare('UPDATE files SET modified_at = ? WHERE id = ?').run(t, f.id);
      }
    }
  }
  res.status(207).type('application/xml; charset=utf-8').send(multistatus([{ href: hrefOf(req.segs, f.is_folder), props: names }]));
};

// ---------------------------------------------------------------- GET / PUT / DELETE / MKCOL

function sendFolderListing(req, res, f) {
  const rows = S.listChildren(f.id).map((c) => `<li><a href="${esc(hrefOf([...req.segs, c.name], c.is_folder))}">${esc(c.name)}${c.is_folder ? '/' : ''}</a></li>`).join('');
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>${esc(f.parent_id ? f.name : config.cloudName)}</title><h1>${esc(f.parent_id ? f.name : config.cloudName)}</h1><ul>${req.segs.length ? '<li><a href="../">../</a></li>' : ''}${rows}</ul>`);
}

const dav_get = (req, res) => {
  const f = req.target;
  if (!f || f.trashed_at) return res.status(404).end();
  if (f.is_folder) return sendFolderListing(req, res, f);
  res.set('ETag', `"${f.etag}"`);
  sendContent(req, res, f, { download: true });
};

const dav_put = async (req, res) => {
  if (!req.segs.length) return res.status(405).end();
  const parent = S.resolvePath(req.user.root_id, req.segs.slice(0, -1));
  if (!parent || !parent.is_folder) return res.status(409).type('text').send('Parent folder does not exist');
  const existing = req.target;
  if (existing?.is_folder) return res.status(405).end();
  if (req.get('if-none-match') === '*' && existing) return res.status(412).end();
  const im = req.get('if-match');
  if (im && (!existing || !im.split(',').map((s) => s.trim().replace(/^W\//, '')).includes(`"${existing.etag}"`))) return res.status(412).end();
  try {
    const size = req.get('content-length') ?? req.get('x-expected-entity-length');
    const f = await S.writeFile(parent.id, req.segs[req.segs.length - 1], req, { replace: true, size, mime: req.get('content-type') });
    res.set('ETag', `"${f.etag}"`).status(existing ? 204 : 201).end();
  } catch (e) {
    res.status(e.status === 507 ? 507 : e.status || 500).type('text').send(e.message);
  }
};

const dav_delete = (req, res) => {
  const f = req.target;
  if (!f || f.trashed_at) return res.status(404).end();
  if (!f.parent_id) return res.status(403).end();
  S.trash(f); // goes to Trash, so a mistaken delete in a file manager can be undone in the web app
  res.status(204).end();
};

const dav_mkcol = async (req, res) => {
  const body = await readBody(req, 1024);
  if (body.length) return res.status(415).end();
  if (req.target) return res.status(405).end();
  const parent = S.resolvePath(req.user.root_id, req.segs.slice(0, -1));
  if (!parent || !parent.is_folder) return res.status(409).end();
  try { S.createFolder(req.user.sub, parent.id, req.segs[req.segs.length - 1]); res.status(201).end(); }
  catch (e) { res.status(e.status || 500).type('text').send(e.message); }
};

// ---------------------------------------------------------------- COPY / MOVE

async function copyOrMove(req, res, isMove) {
  const src = req.target;
  if (!src || src.trashed_at) return res.status(404).end();
  if (!src.parent_id) return res.status(403).end();
  const dest = destination(req);
  if (!dest || !dest.length) return res.status(400).type('text').send('Bad Destination');
  const destParent = S.resolvePath(req.user.root_id, dest.slice(0, -1));
  if (!destParent || !destParent.is_folder) return res.status(409).end();
  const name = dest[dest.length - 1];
  const existing = S.childByName(destParent.id, name);
  const overwrite = (req.get('overwrite') || 'T').toUpperCase() !== 'F';
  if (existing && existing.id === src.id) {
    // Same item (e.g. a case-only rename on Windows)
    if (isMove && name !== src.name) S.rename(src, name);
    return res.status(204).end();
  }
  if (existing && !overwrite) return res.status(412).end();
  try {
    if (existing) S.trash(existing);
    if (isMove) S.move(src, destParent.id, name);
    else await S.copy(src, destParent.id, name);
    res.status(existing ? 204 : 201).end();
  } catch (e) { res.status(e.status || 500).type('text').send(e.message); }
}

// ---------------------------------------------------------------- LOCK / UNLOCK
// Locks aren't enforced (one person's Drive), but Windows and macOS need them to write.

const locks = new Map(); // token -> { path, expires }

const dav_lock = async (req, res) => {
  const lockBody = await readBody(req, 64 * 1024);
  const key = req.segs.join('/').toLowerCase();
  const ifHdr = req.get('if') || '';
  let token = (ifHdr.match(/<(opaquelocktoken:[^>]+)>/) || [])[1];
  if (!token || !locks.has(token)) token = `opaquelocktoken:${crypto.randomUUID()}`;
  const secs = Math.min(3600, Number(String(req.get('timeout') || '').match(/Second-(\d+)/)?.[1]) || 3600);
  locks.set(token, { path: key, expires: now() + secs * 1000 });
  let created = false;
  if (!req.target && req.segs.length) {
    // LOCK on a name that doesn't exist yet creates an empty file (RFC 4918 §9.10.4).
    const parent = S.resolvePath(req.user.root_id, req.segs.slice(0, -1));
    if (!parent || !parent.is_folder) return res.status(409).end();
    await S.writeFile(parent.id, req.segs[req.segs.length - 1], Readable.from([]), { replace: false }).catch(() => {});
    created = true;
  }
  const ownerEl = deep(parseXml(lockBody), 'owner', D);
  const owner = ownerEl ? `<d:owner>${esc(ownerEl.text || deep(ownerEl, 'href', D)?.text || '')}</d:owner>` : '';
  res.status(created ? 201 : 200).set('Lock-Token', `<${token}>`).type('application/xml; charset=utf-8').send(
    `<?xml version="1.0" encoding="utf-8"?><d:prop xmlns:d="DAV:"><d:lockdiscovery><d:activelock><d:locktype><d:write/></d:locktype><d:lockscope><d:exclusive/></d:lockscope>`
    + `<d:depth>${req.get('depth') === '0' ? '0' : 'infinity'}</d:depth>${owner}<d:timeout>Second-${secs}</d:timeout><d:locktoken><d:href>${token}</d:href></d:locktoken>`
    + `<d:lockroot><d:href>${esc(hrefOf(req.segs, req.target?.is_folder))}</d:href></d:lockroot></d:activelock></d:lockdiscovery></d:prop>`,
  );
};

const dav_unlock = (req, res) => {
  const token = (req.get('lock-token') || '').replace(/[<>]/g, '');
  locks.delete(token);
  res.status(204).end();
};

setInterval(() => { for (const [t, l] of locks) if (l.expires < now()) locks.delete(t); }, 600e3).unref();

// ---------------------------------------------------------------- dispatch

const handlers = {
  PROPFIND: dav_propfind, PROPPATCH: dav_proppatch, GET: dav_get, HEAD: dav_get, PUT: dav_put, DELETE: dav_delete,
  MKCOL: dav_mkcol, COPY: (q, r) => copyOrMove(q, r, false), MOVE: (q, r) => copyOrMove(q, r, true), LOCK: dav_lock, UNLOCK: dav_unlock,
};

dav.use((req, res) => {
  const h = handlers[req.method];
  if (!h) return res.status(405).end();
  Promise.resolve(h(req, res)).catch((e) => {
    console.error('[dav]', req.method, req.originalUrl, e.message);
    if (!res.headersSent) res.status(e.status || 500).end();
  });
});
