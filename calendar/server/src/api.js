// REST API for the Mirai Calendar and Mirai Contacts web apps (both origins mount the same router).
import express from 'express';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db, now, json } from './db.js';
import { requireUser } from './auth.js';
import * as St from './store.js';
import { userTz, settingsOf, DavError } from './store.js';
import { ICAL, parseCalendar, components, expand, eventJson, applyEvent, newCalendar, newEvent, serialize, timeToMs, validTz } from './ical.js';
import { parseCard, cardJson, applyCard, newCard, serializeCard } from './vcard.js';
import { sendItip, inviteText } from './mailer.js';

export const api = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

api.get('/me', (req, res) => {
  const base = { accountsUrl: config.accountsUrl, brand: config.brand, calendarUrl: config.calendar.publicUrl, contactsUrl: config.contacts.publicUrl, mailUrl: config.mailUrl };
  if (!req.user) return res.json({ ...base, user: null });
  const u = req.user;
  res.json({
    ...base,
    user: { name: u.name, email: u.email, picture: u.picture, username: u.username },
    settings: settingsOf(u),
    dav: { url: config.calendar.publicUrl, path: `${config.calendar.publicUrl}/dav/`, username: u.email || u.username },
  });
});

api.use(requireUser);

api.patch('/settings', (req, res) => {
  const s = settingsOf(req.user);
  const b = req.body;
  if (b.timezone !== undefined && validTz(b.timezone)) s.timezone = b.timezone;
  if (b.weekStart !== undefined) s.weekStart = [0, 1, 6].includes(Number(b.weekStart)) ? Number(b.weekStart) : 0;
  if (b.defaultView !== undefined && ['day', 'week', 'month', 'schedule', '4day'].includes(b.defaultView)) s.defaultView = b.defaultView;
  if (b.birthdays !== undefined) s.birthdays = !!b.birthdays;
  if (b.defaultReminder !== undefined) s.defaultReminder = Number(b.defaultReminder) >= 0 ? Number(b.defaultReminder) : null;
  if (b.tzAutoSet) s.tzAutoSet = true;
  db.prepare('UPDATE users SET settings = ? WHERE sub = ?').run(JSON.stringify(s), req.user.sub);
  res.json(s);
});

// ---------------------------------------------------------------- calendars

const calOut = (c) => ({ id: c.id, name: c.name, color: c.color, description: c.description, hidden: !!c.hidden, is_default: !!c.is_default, timezone: c.timezone });

api.get('/calendars', (req, res) => {
  const list = St.collectionsOf(req.user, 'cal').map(calOut);
  if (settingsOf(req.user).birthdays !== false) list.push({ id: 'birthdays', name: 'Birthdays', color: '#e0609b', virtual: true, hidden: !!json(req.user.settings, {}).birthdaysHidden });
  res.json(list);
});
api.post('/calendars', (req, res) => res.status(201).json(calOut(St.createCollection(req.user, 'cal', req.body))));
api.patch('/calendars/:id', (req, res) => {
  if (req.params.id === 'birthdays') {
    const s = json(req.user.settings, {}); s.birthdaysHidden = !!req.body.hidden;
    db.prepare('UPDATE users SET settings = ? WHERE sub = ?').run(JSON.stringify(s), req.user.sub);
    return res.json({ ok: true });
  }
  const c = St.getCollection(req.user, req.params.id, 'cal');
  const b = req.body;
  db.prepare('UPDATE collections SET name = ?, color = ?, description = ?, hidden = ?, timezone = ? WHERE id = ?').run(
    b.name !== undefined ? String(b.name).slice(0, 200) || c.name : c.name, /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : c.color,
    b.description !== undefined ? String(b.description).slice(0, 1000) : c.description, b.hidden !== undefined ? (b.hidden ? 1 : 0) : c.hidden,
    b.timezone !== undefined ? (validTz(b.timezone) ? b.timezone : null) : c.timezone, c.id);
  if (b.name !== undefined || b.color !== undefined || b.description !== undefined) St.touchCollection(c.id);
  if (b.is_default) { db.prepare(`UPDATE collections SET is_default = 0 WHERE owner = ? AND kind = 'cal'`).run(req.user.sub); db.prepare('UPDATE collections SET is_default = 1 WHERE id = ?').run(c.id); }
  res.json(calOut(St.getCollection(req.user, c.id)));
});
api.delete('/calendars/:id', (req, res) => {
  const c = St.getCollection(req.user, req.params.id, 'cal');
  if (St.collectionsOf(req.user, 'cal').length < 2) throw new DavError('You need at least one calendar.', 400, 'last');
  db.prepare('DELETE FROM collections WHERE id = ?').run(c.id);
  res.json({ ok: true });
});
api.get('/calendars/:id/export', (req, res) => {
  const c = St.getCollection(req.user, req.params.id, 'cal');
  const objs = db.prepare('SELECT data FROM objects WHERE coll_id = ?').all(c.id);
  const out = newCalendar(); out.addPropertyWithValue('x-wr-calname', c.name);
  const seen = new Set();
  for (const o of objs) for (const sub of parseCalendar(o.data).getAllSubcomponents()) {
    if (sub.name === 'vtimezone') { const id = sub.getFirstPropertyValue('tzid'); if (seen.has(id)) continue; seen.add(id); }
    out.addSubcomponent(sub);
  }
  res.attachment(`${c.name}.ics`).type('text/calendar').send(serialize(out));
});
/** Import an .ics file (body = file text) into a calendar. Events with a known UID are updated. */
api.post('/calendars/:id/import', express.text({ type: () => true, limit: '20mb' }), (req, res) => {
  const c = St.getCollection(req.user, req.params.id, 'cal');
  const cal = parseCalendar(req.body);
  const byUid = new Map();
  for (const sub of [...cal.getAllSubcomponents('vevent'), ...cal.getAllSubcomponents('vtodo')]) {
    const uid = sub.getFirstPropertyValue('uid'); if (!uid) continue;
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid).push(sub);
  }
  const tzs = cal.getAllSubcomponents('vtimezone');
  let n = 0; const errors = [];
  for (const [uid, subs] of byUid) {
    const one = newCalendar(); tzs.forEach((z) => one.addSubcomponent(z)); subs.forEach((s) => one.addSubcomponent(s));
    const existing = db.prepare('SELECT href FROM objects WHERE coll_id = ? AND uid = ?').get(c.id, uid);
    try { St.putObject(c, existing?.href || St.hrefFor(uid, 'cal'), serialize(one), { tz: userTz(req.user) }); n++; } catch (e) { errors.push(e.message); }
  }
  res.json({ imported: n, errors: errors.slice(0, 5) });
});

// ---------------------------------------------------------------- events

function loadEvent(u, id) {
  const o = db.prepare('SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE o.id = ? AND c.owner = ? AND c.kind = \'cal\'').get(String(id), u.sub);
  if (!o) throw new DavError('Event not found', 404, 'not_found');
  return { obj: o, coll: db.prepare('SELECT * FROM collections WHERE id = ?').get(o.coll_id) };
}

function birthdays(u, from, to) {
  const out = [];
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card' AND o.data LIKE '%BDAY%'`).all(u.sub);
  for (const o of rows) {
    let j; try { j = cardJson(parseCard(o.data), o); } catch { continue; }
    const m = j.birthday.match(/^(\d{4}|-{2})-?(\d\d)-(\d\d)$/); if (!m) continue;
    for (let y = new Date(from).getUTCFullYear(); y <= new Date(to).getUTCFullYear(); y++) {
      const s = Date.UTC(y, +m[2] - 1, +m[3]);
      if (s + 864e5 <= from || s >= to) continue;
      const age = /^\d{4}$/.test(m[1]) ? y - Number(m[1]) : null;
      out.push({ id: `bday-${o.id}-${y}`, contact_id: o.id, calendar_id: 'birthdays', color: '#e0609b', title: `${j.name}’s birthday${age > 0 ? ` (${age})` : ''}`,
        start: s, end: s + 864e5, all_day: true, start_date: new Date(s).toISOString().slice(0, 10), end_date: new Date(s + 864e5).toISOString().slice(0, 10), readonly: true, attendees: [], reminders: [] });
    }
  }
  return out;
}

/** GET /api/events?start=ms&end=ms[&calendars=a,b] — occurrences in range, recurring events expanded. */
api.get('/events', (req, res) => {
  const from = Number(req.query.start) || now() - 31 * 864e5;
  const to = Math.min(Number(req.query.end) || from + 62 * 864e5, from + 400 * 864e5);
  const cals = St.collectionsOf(req.user, 'cal');
  const want = req.query.calendars ? new Set(String(req.query.calendars).split(',')) : null;
  const tz = userTz(req.user);
  const out = [];
  for (const c of cals) {
    if (want && !want.has(c.id)) continue;
    const rows = db.prepare(`SELECT * FROM objects WHERE coll_id = ? AND component = 'VEVENT' AND start_at < ? AND end_at >= ?`).all(c.id, to, from - 864e5);
    for (const o of rows) {
      try { out.push(...expand(o.data, from, to, { obj: o, calendar: c, tz: c.timezone || tz, email: String(req.user.email).toLowerCase() })); } catch (e) { console.warn('[calendar] skip broken event', o.id, e.message); }
    }
  }
  if (settingsOf(req.user).birthdays !== false && (!want || want.has('birthdays'))) out.push(...birthdays(req.user, from, to));
  out.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  res.json(out);
});

api.get('/events/:id', (req, res) => {
  const { obj, coll } = loadEvent(req.user, req.params.id);
  const { master } = components(parseCalendar(obj.data));
  const ev = new ICAL.Event(master);
  res.json(eventJson(master, { start: timeToMs(ev.startDate, userTz(req.user)), end: timeToMs(ev.endDate || ev.startDate, userTz(req.user)), obj, calendar: coll, tz: userTz(req.user), email: String(req.user.email).toLowerCase() }));
});

api.get('/search', (req, res) => {
  const q = `%${String(req.query.q || '').toLowerCase().replace(/[%_]/g, '').slice(0, 100)}%`;
  const tz = userTz(req.user);
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'cal' AND o.component = 'VEVENT' AND o.search LIKE ?
    ORDER BY ABS(o.start_at - ?) LIMIT 100`).all(req.user.sub, q, now());
  const out = [];
  for (const o of rows) {
    const coll = db.prepare('SELECT * FROM collections WHERE id = ?').get(o.coll_id);
    // Show the next occurrence (or the last one for past series).
    const occ = expand(o.data, Math.max(o.start_at, now() - 864e5 * 365), Math.min(o.end_at, now() + 864e5 * 366) + 1, { obj: o, calendar: coll, tz, email: String(req.user.email).toLowerCase() });
    const next = occ.find((e) => e.end >= now()) || occ[occ.length - 1];
    if (next) out.push(next);
    else { const { master } = components(parseCalendar(o.data)); out.push(eventJson(master, { start: o.start_at, end: o.end_at, obj: o, calendar: coll, tz })); }
  }
  res.json(out.sort((a, b) => b.start - a.start));
});

const organizerOf = (u) => ({ email: String(u.email || `${u.username}`).toLowerCase(), name: u.name });
const amOrganizer = (comp, u) => {
  const o = comp.getFirstPropertyValue('organizer');
  return !o || String(o).replace(/^mailto:/i, '').toLowerCase() === String(u.email).toLowerCase();
};
const guests = (comp, u) => comp.getAllProperties('attendee').map((a) => ({ email: String(a.getFirstValue()).replace(/^mailto:/i, '').toLowerCase(), name: a.getParameter('cn') || '' }))
  .filter((a) => a.email !== String(u.email).toLowerCase());

async function notifyGuests(u, comp, kind, tz, only = null) {
  const to = only || guests(comp, u);
  if (!to.length || !amOrganizer(comp, u)) return null;
  const ev = eventJson(comp, { start: timeToMs(comp.getFirstPropertyValue('dtstart'), tz), end: timeToMs(comp.getFirstPropertyValue('dtend') || comp.getFirstPropertyValue('dtstart'), tz), obj: {}, tz });
  const subject = `${kind === 'cancel' ? 'Canceled event' : kind === 'update' ? 'Updated invitation' : 'Invitation'}: ${ev.title || '(No title)'} @ ${new Date(ev.start).toLocaleString('en-US', ev.all_day ? { dateStyle: 'medium', timeZone: 'UTC' } : { dateStyle: 'medium', timeStyle: 'short', timeZone: tz })}`;
  try {
    await sendItip(u, { method: kind === 'cancel' ? 'CANCEL' : 'REQUEST', comp, to, subject, text: inviteText(ev, { organizer: organizerOf(u), kind, tz }) });
    return { sent: to.length };
  } catch (e) { return { error: e.message }; }
}

api.post('/events', wrap(async (req, res) => {
  const b = req.body;
  const coll = b.calendar_id ? St.getCollection(req.user, b.calendar_id, 'cal') : St.defaultCollection(req.user, 'cal');
  const tz = userTz(req.user);
  const cal = newCalendar();
  const ev = newEvent();
  applyEvent(ev, { reminders: settingsOf(req.user).defaultReminder != null ? [settingsOf(req.user).defaultReminder] : [], ...b }, { tz, organizer: organizerOf(req.user) });
  cal.addSubcomponent(ev);
  const { obj } = St.putObject(coll, St.hrefFor(ev.getFirstPropertyValue('uid'), 'cal'), serialize(cal), { tz });
  const mail = b.notify === false ? null : await notifyGuests(req.user, ev, 'invite', tz);
  res.status(201).json({ id: obj.id, mail });
}));

function occurrenceTime(master, recurrenceId) {
  // Recurrence ids from the web app are ICAL.Time strings in the series' own time zone.
  const t = ICAL.Time.fromString(recurrenceId);
  const ds = master.getFirstProperty('dtstart');
  const val = ds.getFirstValue();
  if (val.isDate) return ICAL.Time.fromData({ year: t.year, month: t.month, day: t.day, isDate: true });
  if (val.zone === ICAL.Timezone.utcTimezone) t.zone = ICAL.Timezone.utcTimezone;
  return t;
}
function setRecurrenceProp(comp, name, master, recurrenceId) {
  const t = occurrenceTime(master, recurrenceId);
  const p = comp.addPropertyWithValue(name, t);
  const tzid = master.getFirstProperty('dtstart').getParameter('tzid');
  if (tzid && !t.isDate) p.setParameter('tzid', tzid);
  return p;
}
const sameRid = (comp, master, rid) => {
  const v = comp.getFirstPropertyValue('recurrence-id');
  return v && v.toString().replace(/Z$/, '') === occurrenceTime(master, rid).toString().replace(/Z$/, '');
};

/** PATCH /api/events/:id  { scope: 'all' | 'this' | 'following', recurrence_id, occurrence_start, calendar_id, ...fields, notify } */
api.patch('/events/:id', wrap(async (req, res) => {
  const { obj, coll } = loadEvent(req.user, req.params.id);
  const b = { ...req.body };
  const tz = userTz(req.user);
  const cal = parseCalendar(obj.data);
  const { master, overrides } = components(cal);
  const scope = b.recurrence_id && master.hasProperty('rrule') ? (b.scope || 'all') : 'all';
  const fields = { ...b }; delete fields.scope; delete fields.recurrence_id; delete fields.occurrence_start; delete fields.calendar_id; delete fields.notify;
  let target = master;
  let result = obj;

  if (scope === 'this') {
    target = overrides.find((o) => sameRid(o, master, b.recurrence_id));
    if (!target) {
      target = new ICAL.Component(master.toJSON());
      for (const p of ['rrule', 'rdate', 'exdate']) target.removeAllProperties(p);
      setRecurrenceProp(target, 'recurrence-id', master, b.recurrence_id);
      // Keep this occurrence's own times unless new ones were given.
      if (fields.start === undefined && b.occurrence_start) {
        const len = timeToMs(master.getFirstPropertyValue('dtend') || master.getFirstPropertyValue('dtstart'), tz) - timeToMs(master.getFirstPropertyValue('dtstart'), tz);
        Object.assign(fields, { start: Number(b.occurrence_start), end: Number(b.occurrence_start) + len, all_day: master.getFirstPropertyValue('dtstart').isDate });
      }
      cal.addSubcomponent(target);
    }
    delete fields.recurrence;
    applyEvent(target, fields, { tz, organizer: organizerOf(req.user) });
  } else if (scope === 'following') {
    // End the old series just before this occurrence, and start a new one from here.
    const occ = occurrenceTime(master, b.recurrence_id);
    const rule = master.getFirstPropertyValue('rrule');
    const until = occ.clone(); until.isDate = false; until.adjust(0, 0, 0, -1);
    const untilMs = timeToMs(until, tz);
    const u2 = ICAL.Time.fromJSDate(new Date(untilMs), true);
    const next = new ICAL.Component(master.toJSON());
    next.updatePropertyWithValue('uid', `${crypto.randomUUID()}@mirai`);
    delete rule.count; rule.until = u2;
    master.updatePropertyWithValue('rrule', rule);
    const len = timeToMs(master.getFirstPropertyValue('dtend') || master.getFirstPropertyValue('dtstart'), tz) - timeToMs(master.getFirstPropertyValue('dtstart'), tz);
    const start = fields.start !== undefined ? fields : { start: Number(b.occurrence_start), end: Number(b.occurrence_start) + len, all_day: occ.isDate, ...fields };
    applyEvent(next, start, { tz, organizer: organizerOf(req.user) });
    St.putObject(coll, obj.href, serialize(cal), { tz });
    const nc = newCalendar(); nc.addSubcomponent(next);
    const target2 = b.calendar_id ? St.getCollection(req.user, b.calendar_id, 'cal') : coll;
    const created = St.putObject(target2, St.hrefFor(next.getFirstPropertyValue('uid'), 'cal'), serialize(nc), { tz }).obj;
    const mail = b.notify === false ? null : await notifyGuests(req.user, next, 'update', tz);
    return res.json({ id: created.id, mail });
  } else {
    // Whole series: moving one occurrence's time moves every occurrence by the same amount.
    if (fields.start !== undefined && b.occurrence_start && master.hasProperty('rrule')) {
      const delta = Number(fields.start) - Number(b.occurrence_start);
      const len = Number(fields.end) - Number(fields.start);
      const s0 = timeToMs(master.getFirstPropertyValue('dtstart'), tz) + delta;
      fields.start = s0; fields.end = s0 + len;
    }
    const before = guests(master, req.user).map((g) => g.email);
    applyEvent(master, fields, { tz, organizer: organizerOf(req.user) });
    if (fields.title !== undefined || fields.location !== undefined) for (const o of overrides) applyEvent(o, { title: fields.title, location: fields.location }, { tz, organizer: organizerOf(req.user) });
    // People taken off the guest list get a cancellation.
    const removed = before.filter((e) => !guests(master, req.user).some((g) => g.email === e));
    if (removed.length && b.notify !== false) await notifyGuests(req.user, master, 'cancel', tz, removed.map((email) => ({ email, name: '' })));
  }
  St.putObject(coll, obj.href, serialize(cal), { tz });
  if (b.calendar_id && b.calendar_id !== coll.id) result = St.moveObject(db.prepare('SELECT * FROM objects WHERE id = ?').get(obj.id), coll, St.getCollection(req.user, b.calendar_id, 'cal'));
  const mail = b.notify === false ? null : await notifyGuests(req.user, target, 'update', tz);
  res.json({ id: result.id, mail });
}));

/** DELETE /api/events/:id?scope=all|this&recurrence_id=…&notify=0 */
api.delete('/events/:id', wrap(async (req, res) => {
  const { obj, coll } = loadEvent(req.user, req.params.id);
  const tz = userTz(req.user);
  const cal = parseCalendar(obj.data);
  const { master, overrides } = components(cal);
  const rid = req.query.recurrence_id;
  const notify = req.query.notify !== '0';
  if (rid && master.hasProperty('rrule') && req.query.scope === 'this') {
    for (const o of overrides) if (sameRid(o, master, rid)) cal.removeSubcomponent(o);
    setRecurrenceProp(master, 'exdate', master, rid);
    St.putObject(coll, obj.href, serialize(cal), { tz });
    if (notify) {
      const cancel = new ICAL.Component(master.toJSON());
      for (const p of ['rrule', 'exdate', 'rdate']) cancel.removeAllProperties(p);
      setRecurrenceProp(cancel, 'recurrence-id', master, rid);
      await notifyGuests(req.user, cancel, 'cancel', tz);
    }
    return res.json({ ok: true });
  }
  St.deleteObject(coll, obj.href);
  if (notify) await notifyGuests(req.user, master, 'cancel', tz);
  res.json({ ok: true });
}));

/** RSVP to an event someone else organised: { status: accepted | tentative | declined } */
api.post('/events/:id/rsvp', wrap(async (req, res) => {
  const { obj, coll } = loadEvent(req.user, req.params.id);
  const status = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' }[req.body.status];
  if (!status) throw new DavError('Choose yes, maybe or no.', 400);
  const tz = userTz(req.user);
  const cal = parseCalendar(obj.data);
  const { master } = components(cal);
  const me = String(req.user.email).toLowerCase();
  let mine = master.getAllProperties('attendee').find((a) => String(a.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() === me);
  if (!mine) { mine = master.addPropertyWithValue('attendee', `mailto:${me}`); mine.setParameter('cn', req.user.name); }
  mine.setParameter('partstat', status);
  St.putObject(coll, obj.href, serialize(cal), { tz });
  let mail = null;
  const org = master.getFirstPropertyValue('organizer');
  if (org && req.body.notify !== false && String(org).replace(/^mailto:/i, '').toLowerCase() !== me) {
    const title = master.getFirstPropertyValue('summary') || '(No title)';
    const word = { ACCEPTED: 'Accepted', TENTATIVE: 'Tentatively accepted', DECLINED: 'Declined' }[status];
    try {
      mail = await sendItip(req.user, { method: 'REPLY', comp: master, to: [{ email: String(org).replace(/^mailto:/i, ''), name: master.getFirstProperty('organizer').getParameter('cn') || '' }],
        subject: `${word}: ${title}`, text: `${req.user.name} ${word.toLowerCase()} this invitation.` });
    } catch (e) { mail = { error: e.message }; }
  }
  res.json({ ok: true, mail });
}));

// ---------------------------------------------------------------- contacts

function loadContact(u, id) {
  const o = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE o.id = ? AND c.owner = ? AND c.kind = 'card'`).get(String(id), u.sub);
  if (!o) throw new DavError('Contact not found', 404, 'not_found');
  return { obj: o, coll: db.prepare('SELECT * FROM collections WHERE id = ?').get(o.coll_id) };
}
const contactOut = (o) => { try { return cardJson(parseCard(o.data), o); } catch { return null; } };

api.get('/addressbooks', (req, res) => res.json(St.collectionsOf(req.user, 'card').map((c) => ({ id: c.id, name: c.name, is_default: !!c.is_default }))));

api.get('/contacts', (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  const where = [`c.owner = ?`, `c.kind = 'card'`]; const params = [req.user.sub];
  if (q) { where.push('o.search LIKE ?'); params.push(`%${q.replace(/[%_]/g, '')}%`); }
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE ${where.join(' AND ')} ORDER BY lower(o.summary)`).all(...params);
  let list = rows.map(contactOut).filter(Boolean);
  if (req.query.label) list = list.filter((c) => (req.query.label === 'starred' ? c.starred : c.labels.includes(req.query.label)));
  // Lists don't need full photos; the detail view loads them.
  res.json(list.map((c) => ({ ...c, photo: c.photo ? `/api/contacts/${c.id}/photo?v=${c.updated_at}` : null })));
});

api.get('/contacts/:id', (req, res) => res.json(contactOut(loadContact(req.user, req.params.id).obj)));

api.get('/contacts/:id/photo', (req, res) => {
  const c = contactOut(loadContact(req.user, req.params.id).obj);
  const m = String(c?.photo || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400').type(m[1]).send(Buffer.from(m[2], 'base64'));
});

api.post('/contacts', (req, res) => {
  const coll = req.body.book_id ? St.getCollection(req.user, req.body.book_id, 'card') : St.defaultCollection(req.user, 'card');
  const card = applyCard(newCard(), req.body);
  const { obj } = St.putObject(coll, St.hrefFor(card.getFirstPropertyValue('uid'), 'card'), serializeCard(card));
  res.status(201).json(contactOut(obj));
});

api.patch('/contacts/:id', (req, res) => {
  const { obj, coll } = loadContact(req.user, req.params.id);
  const current = contactOut(obj);
  const card = applyCard(parseCard(obj.data), { ...current, ...req.body, photo: req.body.photo });
  const saved = St.putObject(coll, obj.href, serializeCard(card)).obj;
  res.json(contactOut(saved));
});

api.delete('/contacts/:id', (req, res) => {
  const { obj, coll } = loadContact(req.user, req.params.id);
  St.deleteObject(coll, obj.href);
  res.json({ ok: true });
});

api.post('/contacts/bulk', (req, res) => {
  const ids = [].concat(req.body.ids || []);
  for (const id of ids) {
    const { obj, coll } = loadContact(req.user, id);
    if (req.body.action === 'delete') St.deleteObject(coll, obj.href);
    else if (req.body.action === 'label' || req.body.action === 'unlabel' || req.body.action === 'star' || req.body.action === 'unstar') {
      const c = contactOut(obj);
      const labels = req.body.action === 'label' ? [...c.labels, req.body.label] : req.body.action === 'unlabel' ? c.labels.filter((l) => l !== req.body.label) : c.labels;
      const starred = req.body.action === 'star' ? true : req.body.action === 'unstar' ? false : c.starred;
      St.putObject(coll, obj.href, serializeCard(applyCard(parseCard(obj.data), { ...c, labels, starred })));
    }
  }
  res.json({ ok: true, count: ids.length });
});

api.get('/labels', (req, res) => {
  const counts = {};
  let starred = 0;
  for (const o of db.prepare(`SELECT o.data FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card'`).all(req.user.sub)) {
    const c = contactOut(o); if (!c) continue;
    if (c.starred) starred++;
    for (const l of c.labels) counts[l] = (counts[l] || 0) + 1;
  }
  res.json({ starred, labels: Object.entries(counts).map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)) });
});

/** Rename (to) or delete (no to) a label across all contacts. */
api.post('/labels/rename', (req, res) => {
  const from = String(req.body.from || ''); const to = String(req.body.to || '').trim();
  for (const o of db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card' AND o.search LIKE ?`).all(req.user.sub, `%${from.toLowerCase()}%`)) {
    const c = contactOut(o);
    if (!c?.labels.includes(from)) continue;
    const labels = c.labels.filter((l) => l !== from).concat(to ? [to] : []);
    St.putObject(db.prepare('SELECT * FROM collections WHERE id = ?').get(o.coll_id), o.href, serializeCard(applyCard(parseCard(o.data), { ...c, labels })));
  }
  res.json({ ok: true });
});

/** Import a .vcf (one or many cards). */
api.post('/contacts/import', express.text({ type: () => true, limit: '20mb' }), (req, res) => {
  const coll = St.defaultCollection(req.user, 'card');
  const cards = String(req.body).match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) || [];
  let n = 0; const errors = [];
  for (const text of cards) {
    try {
      const card = parseCard(text);
      if (!card.hasProperty('uid')) card.addPropertyWithValue('uid', crypto.randomUUID());
      const uid = card.getFirstPropertyValue('uid');
      const existing = db.prepare('SELECT href FROM objects WHERE coll_id = ? AND uid = ?').get(coll.id, uid);
      St.putObject(coll, existing?.href || St.hrefFor(uid, 'card'), serializeCard(card)); n++;
    } catch (e) { errors.push(e.message); }
  }
  res.json({ imported: n, errors: errors.slice(0, 5) });
});

api.get('/contacts-export', (req, res) => {
  const ids = req.query.ids ? new Set(String(req.query.ids).split(',')) : null;
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card'`).all(req.user.sub).filter((o) => !ids || ids.has(o.id));
  res.attachment('contacts.vcf').type('text/vcard').send(rows.map((o) => o.data).join(''));
});

/** Address suggestions for inviting guests: your contacts first, then people on this server. */
api.get('/people', wrap(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  if (!q) return res.json([]);
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card' AND o.search LIKE ? LIMIT 20`).all(req.user.sub, `%${q.replace(/[%_]/g, '')}%`);
  const out = [];
  for (const o of rows) { const c = contactOut(o); for (const e of c?.emails || []) out.push({ name: c.name, email: e.value.toLowerCase() }); }
  try {
    const auth = 'Basic ' + Buffer.from(`${encodeURIComponent(config.calendar.clientId)}:${encodeURIComponent(config.calendar.clientSecret)}`).toString('base64');
    const r = await fetch(`${config.accountsInternalUrl}/api/internal/directory?q=${encodeURIComponent(q)}`, { headers: { authorization: auth } });
    if (r.ok) for (const d of await r.json()) out.push({ name: d.name, email: d.email, picture: d.picture });
  } catch { /* directory unavailable */ }
  const seen = new Set();
  res.json(out.filter((p) => p.email && !seen.has(p.email) && seen.add(p.email) && p.email !== String(req.user.email).toLowerCase()).slice(0, 10));
}));

api.use((err, req, res, next) => {
  if (err instanceof DavError) return res.status(err.status).json({ error: err.code, message: err.message });
  console.error('[calendar api]', err);
  res.status(500).json({ error: 'server_error', message: err.message });
});
