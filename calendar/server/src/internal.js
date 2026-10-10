// Server-to-server API used by Mirai Mail: one-click "Add to calendar" for invitations, RSVPs,
// and contact lookups for address autocomplete. Callers sign a short-lived JWT with SUITE_SECRET (audience "calendar").
import express from 'express';
import { config } from './config.js';
import { db } from './db.js';
import { internalAuth } from './auth.js';
import * as St from './store.js';
import { userTz } from './store.js';
import { parseCalendar, components, newCalendar, serialize, timeToMs, eventJson } from './ical.js';
import { parseCard, cardJson, applyCard, newCard, serializeCard } from './vcard.js';
import { sendItip } from './mailer.js';

export const internal = express.Router();
internal.use(express.json({ limit: '4mb' }));
internal.use(internalAuth);

const PART = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' };
const findByUid = (u, uid) => db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'cal' AND o.uid = ?`).get(u.sub, uid);
const myStatus = (comp, email) => {
  const a = comp?.getAllProperties('attendee').find((p) => String(p.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() === String(email).toLowerCase());
  return a ? String(a.getParameter('partstat') || 'NEEDS-ACTION').toLowerCase() : null;
};
function summary(u, obj) {
  const coll = db.prepare('SELECT * FROM collections WHERE id = ?').get(obj.coll_id);
  const { master } = components(parseCalendar(obj.data));
  const tz = userTz(u);
  const e = eventJson(master, { start: timeToMs(master.getFirstPropertyValue('dtstart'), tz), end: timeToMs(master.getFirstPropertyValue('dtend') || master.getFirstPropertyValue('dtstart'), tz), obj, calendar: coll, tz });
  return { id: obj.id, title: e.title, start: e.start, end: e.end, all_day: e.all_day, location: e.location, calendar: coll.name, status: myStatus(master, u.email),
    url: `${config.calendar.publicUrl}/event/${obj.id}` };
}

/** What's the state of this invitation in the user's calendar? */
internal.get('/invites/status', (req, res) => {
  const o = findByUid(req.user, String(req.query.uid || ''));
  res.json(o ? { exists: true, event: summary(req.user, o) } : { exists: false });
});

/**
 * POST /internal/invites { ics, response?: accepted|tentative|declined, reply?: true }
 * Applies an iMIP message (REQUEST / CANCEL / REPLY) to the user's calendar.
 */
internal.post('/invites', async (req, res) => {
  const u = req.user;
  let cal;
  try { cal = parseCalendar(req.body.ics); } catch (e) { return res.status(400).json({ error: 'invalid', message: e.message }); }
  const method = String(cal.getFirstPropertyValue('method') || 'REQUEST').toUpperCase();
  const { master, all } = components(cal);
  if (!master) return res.status(400).json({ error: 'invalid', message: 'No event in this invitation.' });
  const uid = master.getFirstPropertyValue('uid');
  const existing = findByUid(u, uid);
  const tz = userTz(u);

  if (method === 'CANCEL') {
    if (!existing) return res.json({ status: 'not_found' });
    const coll = db.prepare('SELECT * FROM collections WHERE id = ?').get(existing.coll_id);
    const rid = master.getFirstPropertyValue('recurrence-id');
    if (rid) {
      const stored = parseCalendar(existing.data);
      const sm = components(stored).master;
      const p = sm.addPropertyWithValue('exdate', rid);
      const tzid = master.getFirstProperty('recurrence-id').getParameter('tzid');
      if (tzid) p.setParameter('tzid', tzid);
      St.putObject(coll, existing.href, serialize(stored), { tz });
      return res.json({ status: 'cancelled_occurrence', event: summary(u, existing) });
    }
    St.deleteObject(coll, existing.href);
    return res.json({ status: 'cancelled' });
  }

  if (method === 'REPLY') {
    if (!existing) return res.json({ status: 'not_found' });
    const coll = db.prepare('SELECT * FROM collections WHERE id = ?').get(existing.coll_id);
    const stored = parseCalendar(existing.data);
    const sm = components(stored).master;
    for (const a of master.getAllProperties('attendee')) {
      const email = String(a.getFirstValue()).replace(/^mailto:/i, '').toLowerCase();
      const mine = sm.getAllProperties('attendee').find((p) => String(p.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() === email);
      if (mine) mine.setParameter('partstat', String(a.getParameter('partstat') || 'NEEDS-ACTION'));
    }
    St.putObject(coll, existing.href, serialize(stored), { tz });
    return res.json({ status: 'reply_recorded', event: summary(u, db.prepare('SELECT * FROM objects WHERE id = ?').get(existing.id)) });
  }

  // REQUEST (or PUBLISH): add or update, keeping the user's own answer unless they're giving one now.
  const prev = existing ? myStatus(components(parseCalendar(existing.data)).master, u.email) : null;
  const store = newCalendar();
  for (const z of cal.getAllSubcomponents('vtimezone')) store.addSubcomponent(z);
  for (const c of all) store.addSubcomponent(c);
  const answer = PART[req.body.response] || (prev ? prev.toUpperCase() : null);
  if (answer) {
    for (const c of all) {
      let a = c.getAllProperties('attendee').find((p) => String(p.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() === String(u.email).toLowerCase());
      if (!a) { a = c.addPropertyWithValue('attendee', `mailto:${u.email}`); a.setParameter('cn', u.name); }
      a.setParameter('partstat', answer);
    }
  }
  // Declined invitations stay on the calendar (shown struck through), like Google Calendar.
  const coll = existing ? db.prepare('SELECT * FROM collections WHERE id = ?').get(existing.coll_id) : St.defaultCollection(u, 'cal');
  let saved;
  try { saved = St.putObject(coll, existing?.href || St.hrefFor(uid, 'cal'), serialize(store), { tz }).obj; } catch (e) { return res.status(400).json({ error: 'invalid', message: e.message }); }

  let mail = null;
  const org = master.getFirstPropertyValue('organizer');
  if (req.body.reply && PART[req.body.response] && org) {
    const word = { ACCEPTED: 'Accepted', TENTATIVE: 'Tentatively accepted', DECLINED: 'Declined' }[answer];
    try {
      mail = await sendItip(u, { method: 'REPLY', comp: components(parseCalendar(saved.data)).master, to: [{ email: String(org).replace(/^mailto:/i, ''), name: master.getFirstProperty('organizer').getParameter('cn') || '' }],
        subject: `${word}: ${master.getFirstPropertyValue('summary') || '(No title)'}`, text: `${u.name} ${word.toLowerCase()} this invitation.` });
    } catch (e) { mail = { error: e.message }; }
  }
  res.json({ status: existing ? 'updated' : 'added', event: summary(u, saved), mail });
});

// ---------------------------------------------------------------- contacts for Mail

internal.get('/contacts', (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  if (!q) return res.json([]);
  const rows = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card' AND o.search LIKE ? LIMIT 25`).all(req.user.sub, `%${q.replace(/[%_]/g, '')}%`);
  const out = [];
  for (const o of rows) {
    let c; try { c = cardJson(parseCard(o.data), o); } catch { continue; }
    for (const e of c.emails) out.push({ address: e.value.toLowerCase(), name: c.name, contact: true });
  }
  res.json(out.slice(0, 10));
});

internal.get('/contacts/lookup', (req, res) => {
  const email = String(req.query.email || '').toLowerCase();
  const o = db.prepare(`SELECT o.* FROM objects o JOIN collections c ON c.id = o.coll_id WHERE c.owner = ? AND c.kind = 'card' AND o.search LIKE ? LIMIT 5`).all(req.user.sub, `%${email.replace(/[%_]/g, '')}%`)
    .find((x) => { try { return cardJson(parseCard(x.data)).emails.some((e) => e.value.toLowerCase() === email); } catch { return false; } });
  res.json(o ? { exists: true, id: o.id, url: `${config.contacts.publicUrl}/person/${o.id}` } : { exists: false });
});

internal.post('/contacts', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return res.status(400).json({ error: 'bad_email' });
  const coll = St.defaultCollection(req.user, 'card');
  const name = String(req.body.name || '').trim();
  const [given, ...rest] = name.split(/\s+/);
  const card = applyCard(newCard(), { given: given || '', family: rest.join(' '), emails: [{ type: 'other', value: email }] });
  const { obj } = St.putObject(coll, St.hrefFor(card.getFirstPropertyValue('uid'), 'card'), serializeCard(card));
  res.status(201).json({ id: obj.id, url: `${config.contacts.publicUrl}/person/${obj.id}` });
});

internal.use((err, req, res, next) => {
  console.error('[calendar internal]', err);
  res.status(err.status || 500).json({ error: err.code || 'server_error', message: err.message });
});
