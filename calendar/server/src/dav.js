// CalDAV (RFC 4791) + CardDAV (RFC 6352) with sync-collection (RFC 6578), so iPhone/iPad/macOS, Android (DAVx5),
// Thunderbird and Evolution sync calendars and contacts natively.
//
//   Server:   https://calendar.example.com      (clients find /dav/ through /.well-known/caldav and /.well-known/carddav)
//   Username: your address      Password: an app password
//
//   /dav/principals/<user>/                   the signed-in person
//   /dav/calendars/<user>/<calendar>/<x>.ics  events and to-dos
//   /dav/addressbooks/<user>/<book>/<x>.vcf   contacts
import express from 'express';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { davUser } from './auth.js';
import * as St from './store.js';
import { userTz } from './store.js';
import { parseXml, deep, find, findAll, multistatus, requestedProps, httpDate, esc } from '../../../shared/xml.js';
import { ICAL } from './ical.js';

export const dav = express.Router();
const D = 'DAV:';
const C = 'urn:ietf:params:xml:ns:caldav';
const CR = 'urn:ietf:params:xml:ns:carddav';
const CS = 'http://calendarserver.org/ns/';
const A = 'http://apple.com/ns/ical/';
const realm = `Basic realm="${config.brand} Calendar", charset="UTF-8"`;
const syncToken = (seq) => `${config.calendar.publicUrl}/ns/sync/${seq}`;
const tokenSeq = (t) => Number(String(t || '').split('/').pop()) || 0;

const readBody = (req, max = 8 * 1024 * 1024) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const seg = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const enc = encodeURIComponent;
const send207 = (res, xml) => res.status(207).type('application/xml; charset=utf-8').send(xml);

// ---------------------------------------------------------------- resource resolution

/** Maps a path under /dav to { type, user, coll, obj, href } */
function resolve(req, path) {
  const s = String(path).split('/').filter(Boolean).map(seg);
  const u = req.user;
  if (!s.length) return { type: 'root' };
  const [area, who, cid, name] = s;
  if (!['principals', 'calendars', 'addressbooks'].includes(area)) return { type: 'none' };
  if (!who) return { type: area === 'principals' ? 'principals' : 'none' };
  if (who.toLowerCase() !== u.username.toLowerCase() && who.toLowerCase() !== String(u.email || '').toLowerCase()) return { type: 'forbidden' };
  if (area === 'principals') return s.length === 2 ? { type: 'principal' } : { type: 'none' };
  const kind = area === 'calendars' ? 'cal' : 'card';
  if (!cid) return { type: `${kind}home`, kind };
  const coll = db.prepare('SELECT * FROM collections WHERE id = ? AND owner = ? AND kind = ?').get(cid, u.sub, kind);
  if (!name) return { type: coll ? kind : 'newcoll', kind, coll, cid };
  if (!coll || s.length > 4) return { type: 'none' };
  const obj = db.prepare('SELECT * FROM objects WHERE coll_id = ? AND href = ?').get(coll.id, name);
  return { type: obj ? 'obj' : 'newobj', kind, coll, obj, href: name };
}

const base = (u) => ({
  principal: `/dav/principals/${enc(u.username)}/`,
  calhome: `/dav/calendars/${enc(u.username)}/`,
  cardhome: `/dav/addressbooks/${enc(u.username)}/`,
});
const collHref = (u, c) => `${c.kind === 'cal' ? base(u).calhome : base(u).cardhome}${enc(c.id)}/`;
const objHref = (u, c, o) => `${collHref(u, c)}${enc(o.href)}`;

// ---------------------------------------------------------------- properties

const href = (h) => ({ xml: `<d:href>${esc(h)}</d:href>` });
const PRIVS = { xml: ['read', 'write', 'write-properties', 'write-content', 'bind', 'unbind', 'read-current-user-privilege-set', 'all'].map((p) => `<d:privilege><d:${p}/></d:privilege>`).join('') + '<d:privilege><cal:read-free-busy/></d:privilege>' };
const reports = (list) => ({ xml: list.map(([ns, n]) => `<d:supported-report><d:report><${ns}:${n}/></d:report></d:supported-report>`).join('') });

function propsOf(u, r, { withData } = {}) {
  const b = base(u);
  const common = [
    { ns: D, name: 'current-user-principal', value: href(b.principal) },
    { ns: D, name: 'principal-collection-set', value: href('/dav/principals/') },
    { ns: D, name: 'current-user-privilege-set', value: PRIVS },
    { ns: D, name: 'owner', value: href(b.principal) },
  ];
  switch (r.type) {
    case 'root':
    case 'principals':
      return [...common, { ns: D, name: 'resourcetype', value: { xml: '<d:collection/>' } }, { ns: D, name: 'displayname', value: `${config.brand} Calendar` }];
    case 'principal':
      return [...common,
        { ns: D, name: 'resourcetype', value: { xml: '<d:principal/><d:collection/>' } },
        { ns: D, name: 'displayname', value: u.name },
        { ns: D, name: 'principal-URL', value: href(b.principal) },
        { ns: C, name: 'calendar-home-set', value: href(b.calhome) },
        { ns: CR, name: 'addressbook-home-set', value: href(b.cardhome) },
        { ns: C, name: 'calendar-user-address-set', value: { xml: `<d:href>mailto:${esc(u.email || '')}</d:href><d:href>${esc(b.principal)}</d:href>` } },
        { ns: C, name: 'calendar-user-type', value: 'INDIVIDUAL' },
        { ns: CS, name: 'email-address-set', value: { xml: `<cs:email-address>${esc(u.email || '')}</cs:email-address>` } },
        { ns: D, name: 'supported-report-set', value: reports([['d', 'expand-property'], ['d', 'principal-property-search'], ['d', 'principal-search-property-set']]) },
      ];
    case 'calhome':
    case 'cardhome':
      return [...common, { ns: D, name: 'resourcetype', value: { xml: '<d:collection/>' } }, { ns: D, name: 'displayname', value: r.type === 'calhome' ? 'Calendars' : 'Address books' },
        { ns: D, name: 'sync-token', value: syncToken(0) }];
    case 'cal': case 'card': {
      const c = r.coll;
      const out = [...common,
        { ns: D, name: 'displayname', value: c.name },
        { ns: CS, name: 'getctag', value: String(c.sync_seq) },
        { ns: D, name: 'sync-token', value: syncToken(c.sync_seq) },
        { ns: D, name: 'getetag', value: `"c${c.sync_seq}"` },
      ];
      if (c.kind === 'cal') {
        out.push(
          { ns: D, name: 'resourcetype', value: { xml: '<d:collection/><cal:calendar/>' } },
          { ns: C, name: 'calendar-description', value: c.description },
          { ns: C, name: 'supported-calendar-component-set', value: { xml: '<cal:comp name="VEVENT"/><cal:comp name="VTODO"/>' } },
          { ns: C, name: 'supported-calendar-data', value: { xml: '<cal:calendar-data content-type="text/calendar" version="2.0"/>' } },
          { ns: C, name: 'schedule-calendar-transp', value: { xml: '<cal:opaque/>' } },
          { ns: C, name: 'max-resource-size', value: '8000000' },
          { ns: A, name: 'calendar-color', value: `${c.color}FF`.toUpperCase() },
          { ns: A, name: 'calendar-order', value: String(c.position + 1) },
          { ns: D, name: 'supported-report-set', value: reports([['cal', 'calendar-multiget'], ['cal', 'calendar-query'], ['d', 'sync-collection']]) },
        );
      } else {
        out.push(
          { ns: D, name: 'resourcetype', value: { xml: '<d:collection/><card:addressbook/>' } },
          { ns: CR, name: 'addressbook-description', value: c.description },
          { ns: CR, name: 'supported-address-data', value: { xml: '<card:address-data-type content-type="text/vcard" version="3.0"/><card:address-data-type content-type="text/vcard" version="4.0"/>' } },
          { ns: CR, name: 'max-resource-size', value: '2000000' },
          { ns: D, name: 'supported-report-set', value: reports([['card', 'addressbook-multiget'], ['card', 'addressbook-query'], ['d', 'sync-collection']]) },
        );
      }
      return out;
    }
    case 'obj': {
      const o = r.obj;
      const out = [
        { ns: D, name: 'resourcetype', value: null },
        { ns: D, name: 'getetag', value: `"${o.etag}"` },
        { ns: D, name: 'getcontenttype', value: r.kind === 'cal' ? `text/calendar; charset=utf-8; component=${String(o.component || 'VEVENT').toLowerCase()}` : 'text/vcard; charset=utf-8' },
        { ns: D, name: 'getcontentlength', value: String(Buffer.byteLength(o.data)) },
        { ns: D, name: 'getlastmodified', value: httpDate(o.updated_at) },
        { ns: D, name: 'current-user-privilege-set', value: PRIVS },
      ];
      if (withData) out.push(r.kind === 'cal' ? { ns: C, name: 'calendar-data', value: o.data } : { ns: CR, name: 'address-data', value: o.data });
      return out;
    }
    default: return [];
  }
}

/** Splits into found / missing for the requested props. */
function pick(all, wanted, extraNames = []) {
  if (!wanted) return { props: all.filter((p) => !['calendar-data', 'address-data'].includes(p.name) || extraNames.includes(p.name)) };
  if (wanted === 'names') return { props: all.map((p) => ({ ns: p.ns, name: p.name, value: null })) };
  const props = []; const missing = [];
  for (const w of wanted) {
    const hit = all.find((p) => p.name === w.name && p.ns === w.ns);
    if (hit) props.push(hit); else missing.push(w);
  }
  return { props, missing };
}

const wantsData = (wanted) => Array.isArray(wanted) && wanted.some((w) => w.name === 'calendar-data' || w.name === 'address-data');

// ---------------------------------------------------------------- auth & routing

dav.use(async (req, res, next) => {
  res.set('DAV', '1, 2, 3, calendar-access, addressbook, extended-mkcol, calendar-auto-schedule');
  if (req.method === 'OPTIONS') {
    res.set('Allow', 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, REPORT, MKCALENDAR, MKCOL, MOVE, COPY, LOCK, UNLOCK');
    return res.status(200).end();
  }
  const u = await davUser(req);
  if (u?.insecure) return res.status(403).type('text').send('Use https:// to connect, or connect from your own network.');
  if (!u) return res.status(401).set('WWW-Authenticate', realm).type('text').send('Sign in with your address and an app password (Account → Security → App passwords).');
  req.user = db.prepare('SELECT * FROM users WHERE sub = ?').get(u.sub) || u;
  req.r = resolve(req, req.path);
  next();
});

async function propfind(req, res) {
  const r = req.r; const u = req.user;
  if (r.type === 'none' || r.type === 'newcoll' || r.type === 'newobj') return res.status(404).end();
  if (r.type === 'forbidden') return res.status(403).end();
  const wanted = requestedProps(parseXml(await readBody(req)));
  const depth = req.get('depth') === '0' ? 0 : 1;
  const withData = wantsData(wanted);
  const selfHref = { root: '/dav/', principals: '/dav/principals/', principal: base(u).principal, calhome: base(u).calhome, cardhome: base(u).cardhome }[r.type]
    || (r.coll && r.type !== 'obj' ? collHref(u, r.coll) : r.obj ? objHref(u, r.coll, r.obj) : req.originalUrl);
  const out = [{ href: selfHref, ...pick(propsOf(u, r, { withData }), wanted) }];
  if (depth) {
    if (r.type === 'root') {
      out.push({ href: base(u).principal, ...pick(propsOf(u, { type: 'principal' }), wanted) });
    } else if (r.type === 'principals') {
      out.push({ href: base(u).principal, ...pick(propsOf(u, { type: 'principal' }), wanted) });
    } else if (r.type === 'calhome' || r.type === 'cardhome') {
      for (const c of St.collectionsOf(u, r.kind)) out.push({ href: collHref(u, c), ...pick(propsOf(u, { type: r.kind, coll: c }), wanted) });
    } else if (r.type === 'cal' || r.type === 'card') {
      for (const o of db.prepare('SELECT * FROM objects WHERE coll_id = ?').all(r.coll.id)) {
        out.push({ href: objHref(u, r.coll, o), ...pick(propsOf(u, { type: 'obj', kind: r.kind, coll: r.coll, obj: o }, { withData }), wanted, withData ? ['calendar-data', 'address-data'] : []) });
      }
    }
  }
  send207(res, multistatus(out));
}

/** Applies <set>/<remove> on a calendar or address book. */
function applyCollectionProps(coll, doc) {
  const done = [];
  for (const op of doc?.children || []) {
    const prop = find(op, 'prop', D);
    for (const p of prop?.children || []) {
      const val = op.name === 'remove' ? '' : p.text;
      if (p.name === 'displayname' && val) db.prepare('UPDATE collections SET name = ? WHERE id = ?').run(val.slice(0, 200), coll.id);
      else if (p.name === 'calendar-color' && /^#[0-9a-f]{6}/i.test(val)) db.prepare('UPDATE collections SET color = ? WHERE id = ?').run(val.slice(0, 7), coll.id);
      else if ((p.name === 'calendar-description' || p.name === 'addressbook-description')) db.prepare('UPDATE collections SET description = ? WHERE id = ?').run(val.slice(0, 1000), coll.id);
      else if (p.name === 'calendar-order' && Number(val) > 0) db.prepare('UPDATE collections SET position = ? WHERE id = ?').run(Number(val) - 1, coll.id);
      else if (p.name === 'calendar-timezone' && val) {
        try { const tz = new ICAL.Component(ICAL.parse(val)).getFirstSubcomponent('vtimezone')?.getFirstPropertyValue('tzid'); if (tz) db.prepare('UPDATE collections SET timezone = ? WHERE id = ?').run(tz, coll.id); } catch { /* ignore */ }
      }
      done.push({ ns: p.ns, name: p.name, value: null });
    }
  }
  St.touchCollection(coll.id);
  return done;
}

async function proppatch(req, res) {
  const r = req.r;
  const doc = parseXml(await readBody(req));
  if (r.type === 'cal' || r.type === 'card') return send207(res, multistatus([{ href: collHref(req.user, r.coll), props: applyCollectionProps(r.coll, doc) }]));
  // Anything else (principal, objects): accept and ignore, like most servers.
  const names = (doc?.children || []).flatMap((op) => (find(op, 'prop', D)?.children || []).map((p) => ({ ns: p.ns, name: p.name, value: null })));
  send207(res, multistatus([{ href: req.originalUrl, props: names }]));
}

async function mkcollection(req, res) {
  const r = req.r;
  if (r.type !== 'newcoll') return res.status(r.coll ? 405 : 409).end();
  const doc = parseXml(await readBody(req));
  let kind = r.kind;
  if (req.method === 'MKCOL') {
    const rt = deep(doc, 'resourcetype', D);
    if (rt && find(rt, 'calendar', C)) kind = 'cal';
    else if (rt && find(rt, 'addressbook', CR)) kind = 'card';
    else return res.status(403).end();
    if (kind !== r.kind) return res.status(403).end();
  }
  const name = deep(doc, 'displayname', D)?.text;
  const color = deep(doc, 'calendar-color', A)?.text;
  const coll = St.createCollection(req.user, kind, { id: r.cid, name, color, description: deep(doc, 'calendar-description', C)?.text || deep(doc, 'addressbook-description', CR)?.text });
  if (coll.id !== r.cid) db.prepare('UPDATE collections SET id = ? WHERE id = ?').run(r.cid, coll.id);
  res.status(201).set('Location', collHref(req.user, { ...coll, id: r.cid })).end();
}

function get(req, res) {
  const r = req.r;
  if (r.type === 'obj') {
    res.set({ ETag: `"${r.obj.etag}"`, 'Last-Modified': httpDate(r.obj.updated_at), 'Content-Type': r.kind === 'cal' ? 'text/calendar; charset=utf-8' : 'text/vcard; charset=utf-8' });
    return res.send(r.obj.data);
  }
  if (r.type === 'cal') {
    // A whole calendar as one .ics (handy for subscribing or exporting).
    const objs = db.prepare('SELECT data FROM objects WHERE coll_id = ?').all(r.coll.id);
    const body = objs.map((o) => o.data.replace(/^[\s\S]*?BEGIN:VCALENDAR\r?\n/, '').replace(/END:VCALENDAR\s*$/, '').replace(/^(VERSION|PRODID|CALSCALE|METHOD):.*\r?\n/gm, '')).join('');
    return res.type('text/calendar; charset=utf-8').send(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Mirai//Calendar//EN\r\nX-WR-CALNAME:${r.coll.name}\r\n${body}END:VCALENDAR\r\n`);
  }
  if (r.type === 'card') return res.type('text/vcard; charset=utf-8').send(db.prepare('SELECT data FROM objects WHERE coll_id = ?').all(r.coll.id).map((o) => o.data).join(''));
  if (r.type === 'forbidden') return res.status(403).end();
  if (r.type === 'none' || r.type.startsWith('new')) return res.status(404).end();
  res.type('text').send(`${config.brand} Calendar & Contacts — connect your calendar app to ${config.calendar.publicUrl}`);
}

async function put(req, res) {
  const r = req.r;
  if (r.type !== 'obj' && r.type !== 'newobj') return res.status(r.type === 'forbidden' ? 403 : 409).end();
  const body = await readBody(req);
  try {
    const { obj, created } = St.putObject(r.coll, r.href, body, { ifMatch: req.get('if-match'), ifNoneMatch: req.get('if-none-match'), tz: userTz(req.user) });
    res.set('ETag', `"${obj.etag}"`).status(created ? 201 : 204).end();
  } catch (e) {
    if (e.status === 409 && e.code === 'uid_conflict') {
      return res.status(409).type('application/xml').send(`<?xml version="1.0" encoding="utf-8"?><d:error xmlns:d="DAV:" xmlns:cal="${C}"><cal:no-uid-conflict/></d:error>`);
    }
    res.status(e.status || 500).type('text').send(e.message);
  }
}

function del(req, res) {
  const r = req.r;
  try {
    if (r.type === 'obj') { St.deleteObject(r.coll, r.href, { ifMatch: req.get('if-match') }); return res.status(204).end(); }
    if (r.type === 'cal' || r.type === 'card') { db.prepare('DELETE FROM collections WHERE id = ?').run(r.coll.id); return res.status(204).end(); }
    res.status(r.type === 'forbidden' ? 403 : 404).end();
  } catch (e) { res.status(e.status || 500).end(); }
}

function move(req, res) {
  const r = req.r;
  if (r.type !== 'obj') return res.status(404).end();
  let destPath;
  try { destPath = new URL(req.get('destination'), `http://${req.get('host')}`).pathname; } catch { return res.status(400).end(); }
  if (!destPath.startsWith('/dav/')) return res.status(400).end();
  const d = resolve(req, destPath.slice(4));
  if (d.type !== 'newobj' && d.type !== 'obj') return res.status(409).end();
  if (d.kind !== r.kind) return res.status(403).end();
  if (d.type === 'obj' && (req.get('overwrite') || 'T').toUpperCase() === 'F') return res.status(412).end();
  try {
    if (d.type === 'obj' && d.obj.id !== r.obj.id) St.deleteObject(d.coll, d.href);
    const moved = St.moveObject(r.obj, r.coll, d.coll);
    if (d.href !== moved.href) {
      db.prepare('UPDATE objects SET href = ? WHERE id = ?').run(d.href, moved.id);
      St.touchCollection(d.coll.id);
    }
    res.status(d.type === 'obj' ? 204 : 201).end();
  } catch (e) { res.status(e.status || 500).type('text').send(e.message); }
}

// ---------------------------------------------------------------- REPORT

const icalUtc = (s) => { const m = String(s || '').match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d))?Z?$/); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null; };

async function report(req, res) {
  const r = req.r; const u = req.user;
  const doc = parseXml(await readBody(req));
  if (!doc) return res.status(400).end();
  const wanted = requestedProps(doc);
  const withData = wantsData(wanted) || !wanted;
  const objResp = (coll, o) => ({ href: objHref(u, coll, o), ...pick(propsOf(u, { type: 'obj', kind: coll.kind, coll, obj: o }, { withData }), wanted, ['calendar-data', 'address-data']) });

  switch (doc.name) {
    case 'calendar-multiget':
    case 'addressbook-multiget': {
      const out = [];
      for (const h of findAll(doc, 'href', D)) {
        const rr = resolve(req, decodeURI(h.text).replace(/^.*?\/dav/, ''));
        if (rr.type === 'obj') out.push(objResp(rr.coll, rr.obj));
        else out.push({ href: h.text, status: '404 Not Found' });
      }
      return send207(res, multistatus(out));
    }
    case 'calendar-query': {
      if (r.type !== 'cal') return res.status(403).end();
      // <comp-filter name="VCALENDAR"><comp-filter name="VEVENT"><time-range start end/></comp-filter></comp-filter>
      const outer = deep(doc, 'filter', C);
      const inner = outer && deep(outer, 'comp-filter', C)?.children.find((c) => c.name === 'comp-filter');
      const comp = inner?.attrs.name?.toUpperCase();
      const tr = inner && find(inner, 'time-range', C);
      const from = tr ? icalUtc(tr.attrs.start) ?? -8.64e15 : -8.64e15;
      const to = tr ? icalUtc(tr.attrs.end) ?? 8.64e15 : 8.64e15;
      let rows = db.prepare('SELECT * FROM objects WHERE coll_id = ?').all(r.coll.id);
      if (comp) rows = rows.filter((o) => o.component === comp);
      if (tr) rows = rows.filter((o) => o.start_at == null || (o.start_at < to && (o.end_at ?? o.start_at) >= from));
      return send207(res, multistatus(rows.map((o) => objResp(r.coll, o))));
    }
    case 'addressbook-query': {
      if (r.type !== 'card') return res.status(403).end();
      let rows = db.prepare('SELECT * FROM objects WHERE coll_id = ?').all(r.coll.id);
      const tm = deep(doc, 'text-match', CR);
      if (tm?.text) rows = rows.filter((o) => o.search.includes(tm.text.toLowerCase()));
      const limit = Number(deep(doc, 'nresults', CR)?.text) || 0;
      if (limit) rows = rows.slice(0, limit);
      return send207(res, multistatus(rows.map((o) => objResp(r.coll, o))));
    }
    case 'sync-collection': {
      if (r.type !== 'cal' && r.type !== 'card') return res.status(403).end();
      const coll = db.prepare('SELECT * FROM collections WHERE id = ?').get(r.coll.id);
      const token = find(doc, 'sync-token', D)?.text;
      const out = [];
      if (!token) {
        for (const o of db.prepare('SELECT * FROM objects WHERE coll_id = ?').all(coll.id)) out.push(objResp(coll, o));
      } else {
        const ch = St.changesSince(coll, tokenSeq(token));
        if (!ch) return res.status(403).type('application/xml').send('<?xml version="1.0" encoding="utf-8"?><d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>');
        for (const h of ch.changed) {
          const o = db.prepare('SELECT * FROM objects WHERE coll_id = ? AND href = ?').get(coll.id, h);
          if (o) out.push(objResp(coll, o));
        }
        for (const h of ch.deleted) out.push({ href: `${collHref(u, coll)}${enc(h)}`, status: '404 Not Found' });
      }
      return send207(res, multistatus(out, `<d:sync-token>${esc(syncToken(coll.sync_seq))}</d:sync-token>`));
    }
    case 'expand-property':
    case 'principal-property-search':
      return send207(res, multistatus(r.type === 'principal' ? [{ href: base(u).principal, props: [] }] : []));
    case 'principal-search-property-set':
      return res.status(200).type('application/xml').send('<?xml version="1.0" encoding="utf-8"?><d:principal-search-property-set xmlns:d="DAV:"/>');
    default:
      return res.status(501).end();
  }
}

const handlers = {
  PROPFIND: propfind, PROPPATCH: proppatch, MKCALENDAR: mkcollection, MKCOL: mkcollection, GET: get, HEAD: get, PUT: put, DELETE: del, MOVE: move, REPORT: report,
  LOCK: (req, res) => res.status(200).set('Lock-Token', `<opaquelocktoken:${crypto.randomUUID()}>`).type('application/xml').send('<?xml version="1.0"?><d:prop xmlns:d="DAV:"><d:lockdiscovery/></d:prop>'),
  UNLOCK: (req, res) => res.status(204).end(),
};

dav.use((req, res) => {
  const h = handlers[req.method];
  if (!h) return res.status(405).end();
  Promise.resolve(h(req, res)).catch((e) => {
    console.error('[caldav]', req.method, req.originalUrl, e.message);
    if (!res.headersSent) res.status(e.status || 500).end();
  });
});

/** Clients look for /.well-known/caldav and /.well-known/carddav first. */
export const wellKnown = (req, res) => res.redirect(301, '/dav/');
