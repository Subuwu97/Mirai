// Calendars, address books and the objects in them — shared by the web API, CalDAV/CardDAV and the internal API,
// so every change bumps the collection's sync token and phones pick it up on their next sync.
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, now, newId, json } from './db.js';
import { indexCalendar, parseCalendar, addTimezones, serialize, validTz } from './ical.js';
import { parseCard, cardIndex, serializeCard } from './vcard.js';

export class DavError extends Error {
  constructor(message, status = 400, code = 'bad_request') { super(message); this.status = status; this.code = code; }
}

const COLORS = ['#4b55c9', '#2bb3a3', '#e0609b', '#f29b4b', '#7d8cff', '#22a06b', '#b49cff', '#5cc8ff'];

export function ensureUser(acct) {
  let u = db.prepare('SELECT * FROM users WHERE sub = ?').get(acct.sub);
  if (!u) {
    db.prepare('INSERT INTO users (sub, username, name, email, picture, created_at) VALUES (?,?,?,?,?,?)')
      .run(acct.sub, String(acct.username || acct.sub).toLowerCase(), acct.name || acct.username || 'User', acct.email || null, acct.picture || null, now());
    u = db.prepare('SELECT * FROM users WHERE sub = ?').get(acct.sub);
  } else if ((acct.name && acct.name !== u.name) || (acct.picture !== undefined && (acct.picture || null) !== u.picture) || (acct.email && acct.email !== u.email)) {
    db.prepare('UPDATE users SET name = ?, picture = ?, email = COALESCE(?, email), username = COALESCE(?, username) WHERE sub = ?')
      .run(acct.name || u.name, acct.picture === undefined ? u.picture : acct.picture || null, acct.email || null, acct.username ? String(acct.username).toLowerCase() : null, u.sub);
    u = db.prepare('SELECT * FROM users WHERE sub = ?').get(acct.sub);
  }
  ensureDefaults(u);
  return u;
}

export const settingsOf = (u) => ({ timezone: config.defaultTimezone, weekStart: 0, ...json(u.settings, {}) });
export const userTz = (u) => { const tz = settingsOf(u).timezone; return validTz(tz) ? tz : config.defaultTimezone; };

/** Everyone starts with a calendar named after them and a "Contacts" address book. */
function ensureDefaults(u) {
  if (!db.prepare(`SELECT 1 FROM collections WHERE owner = ? AND kind = 'cal'`).get(u.sub)) {
    createCollection(u, 'cal', { name: u.name, color: COLORS[0], is_default: 1 });
  }
  if (!db.prepare(`SELECT 1 FROM collections WHERE owner = ? AND kind = 'card'`).get(u.sub)) {
    createCollection(u, 'card', { name: 'Contacts', is_default: 1 });
  }
}

export function createCollection(u, kind, { name, color, description, timezone, is_default = 0, id } = {}) {
  const cid = id && /^[\w.-]{1,80}$/.test(id) && !db.prepare('SELECT 1 FROM collections WHERE id = ?').get(id) ? id : newId(9);
  const n = db.prepare('SELECT COUNT(*) n FROM collections WHERE owner = ? AND kind = ?').get(u.sub, kind).n;
  db.prepare(`INSERT INTO collections (id, owner, kind, name, color, description, timezone, position, is_default, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(cid, u.sub, kind, String(name || (kind === 'cal' ? 'Calendar' : 'Contacts')).slice(0, 200), /^#[0-9a-f]{6}/i.test(color || '') ? color.slice(0, 7) : COLORS[n % COLORS.length],
      String(description || '').slice(0, 1000), validTz(timezone) ? timezone : null, n, is_default, now());
  return db.prepare('SELECT * FROM collections WHERE id = ?').get(cid);
}

export const collectionsOf = (u, kind) => db.prepare('SELECT * FROM collections WHERE owner = ? AND kind = ? ORDER BY is_default DESC, position, created_at').all(u.sub, kind);
export function getCollection(u, id, kind) {
  const c = db.prepare('SELECT * FROM collections WHERE id = ? AND owner = ?').get(String(id), u.sub);
  if (!c || (kind && c.kind !== kind)) throw new DavError('Not found', 404, 'not_found');
  return c;
}
export const defaultCollection = (u, kind) => collectionsOf(u, kind)[0];

function bump(collId, href, deleted = 0) {
  db.prepare('UPDATE collections SET sync_seq = sync_seq + 1 WHERE id = ?').run(collId);
  const seq = db.prepare('SELECT sync_seq FROM collections WHERE id = ?').get(collId).sync_seq;
  db.prepare('INSERT INTO changes (coll_id, seq, href, deleted) VALUES (?,?,?,?)').run(collId, seq, href, deleted);
  return seq;
}
export const touchCollection = (collId) => bump(collId, '', 0);

const etagOf = (data) => crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20);

/**
 * Stores an object (raw iCalendar or vCard text) at href in a collection.
 * opts: { ifMatch, ifNoneMatch } (HTTP preconditions), { tz } fallback time zone for floating times.
 * Returns { obj, created }.
 */
export function putObject(coll, href, text, { ifMatch, ifNoneMatch, tz } = {}) {
  let data = String(text || '');
  let idx;
  if (coll.kind === 'cal') {
    let cal;
    try { cal = parseCalendar(data); } catch (e) { throw new DavError(`Invalid iCalendar data: ${e.message}`, 400, 'invalid'); }
    addTimezones(cal);
    data = serialize(cal);
    try { idx = indexCalendar(data, coll.timezone || tz || config.defaultTimezone); } catch (e) { throw new DavError(e.message, 400, 'invalid'); }
  } else {
    let card;
    try { card = parseCard(data); } catch (e) { throw new DavError(`Invalid vCard data: ${e.message}`, 400, 'invalid'); }
    idx = cardIndex(card);
    if (!idx.uid) { card.addPropertyWithValue('uid', crypto.randomUUID()); data = serializeCard(card); idx = cardIndex(card); } else data = serializeCard(card);
  }
  const existing = db.prepare('SELECT * FROM objects WHERE coll_id = ? AND href = ?').get(coll.id, href);
  if (ifNoneMatch === '*' && existing) throw new DavError('Already exists', 412, 'exists');
  if (ifMatch && ifMatch !== '*' && (!existing || !ifMatch.split(',').map((s) => s.trim().replace(/^W\//, '').replace(/"/g, '')).includes(existing.etag))) throw new DavError('Changed on the server', 412, 'changed');
  if (ifMatch === '*' && !existing) throw new DavError('Not found', 412, 'missing');
  // A UID can only live once per collection (CalDAV no-uid-conflict).
  const dupe = db.prepare('SELECT href FROM objects WHERE coll_id = ? AND uid = ? AND href != ?').get(coll.id, idx.uid, href);
  if (dupe) throw new DavError(`UID already used by ${dupe.href}`, 409, 'uid_conflict');
  const etag = etagOf(data);
  const t = now();
  if (existing) {
    db.prepare('UPDATE objects SET data = ?, etag = ?, uid = ?, component = ?, summary = ?, start_at = ?, end_at = ?, search = ?, updated_at = ? WHERE id = ?')
      .run(data, etag, idx.uid, idx.component, idx.summary, idx.start_at ?? null, idx.end_at ?? null, idx.search, t, existing.id);
  } else {
    db.prepare(`INSERT INTO objects (id, coll_id, href, uid, data, etag, component, summary, start_at, end_at, search, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(newId(), coll.id, href, idx.uid, data, etag, idx.component, idx.summary, idx.start_at ?? null, idx.end_at ?? null, idx.search, t, t);
  }
  bump(coll.id, href);
  return { obj: db.prepare('SELECT * FROM objects WHERE coll_id = ? AND href = ?').get(coll.id, href), created: !existing };
}

export function deleteObject(coll, href, { ifMatch } = {}) {
  const o = db.prepare('SELECT * FROM objects WHERE coll_id = ? AND href = ?').get(coll.id, href);
  if (!o) throw new DavError('Not found', 404, 'not_found');
  if (ifMatch && ifMatch !== '*' && !ifMatch.replace(/"/g, '').split(',').map((s) => s.trim().replace(/^W\//, '')).includes(o.etag)) throw new DavError('Changed on the server', 412, 'changed');
  db.prepare('DELETE FROM objects WHERE id = ?').run(o.id);
  bump(coll.id, href, 1);
  return o;
}

export function moveObject(obj, fromColl, toColl) {
  if (fromColl.id === toColl.id) return obj;
  if (db.prepare('SELECT 1 FROM objects WHERE coll_id = ? AND uid = ?').get(toColl.id, obj.uid)) throw new DavError('That calendar already has this event', 409, 'uid_conflict');
  db.prepare('UPDATE objects SET coll_id = ?, updated_at = ? WHERE id = ?').run(toColl.id, now(), obj.id);
  bump(fromColl.id, obj.href, 1);
  bump(toColl.id, obj.href);
  return db.prepare('SELECT * FROM objects WHERE id = ?').get(obj.id);
}

/** Changes since a sync token: { seq, changed: [href], deleted: [href] } — or null if the token is too old. */
export function changesSince(coll, token) {
  const from = Number(token) || 0;
  if (from > coll.sync_seq) return null;
  const rows = db.prepare('SELECT href, MAX(seq) seq, deleted FROM changes WHERE coll_id = ? AND seq > ? AND href != \'\' GROUP BY href').all(coll.id, from);
  const latest = new Map(db.prepare(`SELECT href, deleted FROM changes c WHERE coll_id = ? AND seq = (SELECT MAX(seq) FROM changes WHERE coll_id = c.coll_id AND href = c.href)`).all(coll.id).map((r) => [r.href, r.deleted]));
  const changed = []; const deleted = [];
  for (const r of rows) (latest.get(r.href) ? deleted : changed).push(r.href);
  return { seq: coll.sync_seq, changed, deleted };
}

export const hrefFor = (uid, kind) => `${String(uid).replace(/[^\w.@-]/g, '_').slice(0, 120)}.${kind === 'cal' ? 'ics' : 'vcf'}`;
