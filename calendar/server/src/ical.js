// iCalendar (RFC 5545) helpers on top of ical.js: time zones, indexing, recurrence expansion and building events.
// IANA time zones come from Node's built-in Intl data, so no tz database needs to be shipped.
import ICAL from 'ical.js';
import crypto from 'node:crypto';

export { ICAL };
const FAR = 8.64e15;

// ---------------------------------------------------------------- time zones

const fmtCache = new Map();
function partsIn(ms, tz) {
  if (!fmtCache.has(tz)) fmtCache.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const p = Object.fromEntries(fmtCache.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
export function validTz(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
/** Minutes east of UTC for `tz` at instant `ms`. */
export function tzOffset(ms, tz) {
  const p = partsIn(ms, tz);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000) / 60000);
}
/** Wall-clock time in `tz` → UTC ms (handles DST gaps/overlaps like most calendar apps). */
export function zonedToUtc(y, m, d, h, mi, s, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let off = tzOffset(guess, tz);
  let t = guess - off * 60000;
  const off2 = tzOffset(t, tz);
  if (off2 !== off) t = guess - off2 * 60000;
  return t;
}
/** UTC ms → { y, m, d, h, mi, s } wall clock in tz. */
export const utcToZoned = (ms, tz) => partsIn(ms, tz);

/** ICAL.Time → UTC ms. All-day dates become UTC midnight. Floating times use `fallbackTz`. */
export function timeToMs(t, fallbackTz) {
  if (!t) return null;
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day);
  if (t.zone === ICAL.Timezone.utcTimezone || t.timezone === 'Z' || t.timezone === 'UTC') return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  const tzid = t.timezone && t.timezone !== 'floating' ? t.timezone : t.zone?.tzid && t.zone.tzid !== 'floating' ? t.zone.tzid : null;
  if (tzid && validTz(tzid)) return zonedToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, tzid);
  // Non-IANA names (e.g. Outlook's "Eastern Standard Time") use the VTIMEZONE sent with the event.
  const reg = tzid && ICAL.TimezoneService.get(tzid);
  if (reg) { const c = t.clone(); c.zone = reg; return c.toUnixTime() * 1000; }
  return zonedToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, validTz(fallbackTz) ? fallbackTz : 'UTC');
}

/** Builds a VTIMEZONE for an IANA zone from Intl data (two yearly rules, or a fixed offset). */
export function vtimezone(tz) {
  const year = new Date().getUTCFullYear();
  const fmtOff = (min) => `${min < 0 ? '-' : '+'}${String(Math.floor(Math.abs(min) / 60)).padStart(2, '0')}${String(Math.abs(min) % 60).padStart(2, '0')}`;
  const transitions = [];
  let prev = tzOffset(Date.UTC(year, 0, 1), tz);
  for (let day = 1; day <= 366; day++) {
    const ms = Date.UTC(year, 0, 1) + day * 864e5;
    const off = tzOffset(ms, tz);
    if (off !== prev) {
      // narrow to the hour
      let lo = ms - 864e5; let hi = ms;
      while (hi - lo > 60e3) { const mid = Math.floor((lo + hi) / 2); if (tzOffset(mid, tz) === prev) lo = mid; else hi = mid; }
      transitions.push({ at: hi, from: prev, to: off });
      prev = off;
    }
  }
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tz}`];
  if (!transitions.length) {
    const o = fmtOff(prev);
    lines.push('BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:${o}`, `TZOFFSETTO:${o}`, 'END:STANDARD');
  } else {
    const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    for (const tr of transitions.slice(0, 2)) {
      const local = new Date(tr.at + tr.from * 60000); // wall clock just before the change
      const dom = local.getUTCDate();
      const daysInMonth = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
      const nth = dom + 7 > daysInMonth ? -1 : Math.ceil(dom / 7);
      const kind = tr.to > tr.from ? 'DAYLIGHT' : 'STANDARD';
      const p = (n) => String(n).padStart(2, '0');
      lines.push(`BEGIN:${kind}`, `DTSTART:1970${p(local.getUTCMonth() + 1)}${p(dom)}T${p(local.getUTCHours())}${p(local.getUTCMinutes())}00`,
        `RRULE:FREQ=YEARLY;BYMONTH=${local.getUTCMonth() + 1};BYDAY=${nth}${DAYS[local.getUTCDay()]}`,
        `TZOFFSETFROM:${fmtOff(tr.from)}`, `TZOFFSETTO:${fmtOff(tr.to)}`, `END:${kind}`);
    }
  }
  lines.push('END:VTIMEZONE');
  return new ICAL.Component(ICAL.parse(`BEGIN:VCALENDAR\r\n${lines.join('\r\n')}\r\nEND:VCALENDAR`)).getFirstSubcomponent('vtimezone');
}

// ---------------------------------------------------------------- parsing

export function parseCalendar(text) {
  const root = new ICAL.Component(ICAL.parse(String(text)));
  const cal = root.name === 'vcalendar' ? root : null;
  if (!cal) throw new Error('Not an iCalendar object');
  for (const vtz of cal.getAllSubcomponents('vtimezone')) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (tzid && !validTz(tzid) && !ICAL.TimezoneService.has(tzid)) ICAL.TimezoneService.register(vtz);
  }
  return cal;
}

/** The series master (or the only component) and its overrides. */
export function components(cal) {
  const all = [...cal.getAllSubcomponents('vevent'), ...cal.getAllSubcomponents('vtodo')];
  const master = all.find((c) => !c.hasProperty('recurrence-id')) || all[0];
  const overrides = all.filter((c) => c !== master && c.hasProperty('recurrence-id'));
  return { master, overrides, all };
}

function endOf(ev, fallbackTz) {
  const s = ev.startDate;
  if (ev.endDate) return timeToMs(ev.endDate, fallbackTz);
  if (!s) return null;
  return timeToMs(s, fallbackTz) + (s.isDate ? 864e5 : 0);
}

/** Fields stored next to the raw text, used for range queries and search. */
export function indexCalendar(text, fallbackTz) {
  const cal = parseCalendar(text);
  const { master, overrides } = components(cal);
  if (!master) throw new Error('No VEVENT or VTODO in this calendar object');
  const uid = master.getFirstPropertyValue('uid');
  if (!uid) throw new Error('Missing UID');
  const kind = master.name.toUpperCase();
  let start = null; let end = null;
  if (kind === 'VEVENT') {
    const ev = new ICAL.Event(master);
    start = timeToMs(ev.startDate, fallbackTz);
    end = endOf(ev, fallbackTz) ?? start;
    if (ev.isRecurring()) {
      const rule = master.getFirstPropertyValue('rrule');
      if (rule && (rule.until || rule.count)) {
        const it = ev.iterator(); let last = null; let n = 0;
        for (let next = it.next(); next && n < 20000; next = it.next(), n++) last = next;
        end = last ? timeToMs(last, fallbackTz) + (end - start) : end;
      } else end = FAR;
    }
    for (const o of overrides) {
      const oe = new ICAL.Event(o);
      start = Math.min(start, timeToMs(oe.startDate, fallbackTz));
      end = Math.max(end, endOf(oe, fallbackTz) ?? end);
    }
  } else {
    const due = master.getFirstPropertyValue('due') || master.getFirstPropertyValue('dtstart');
    start = due ? timeToMs(due, fallbackTz) : null; end = start;
  }
  const text2 = ['summary', 'location', 'description'].map((p) => master.getFirstPropertyValue(p) || '').join(' ');
  const attendees = master.getAllProperties('attendee').map((a) => String(a.getFirstValue()).replace(/^mailto:/i, '')).join(' ');
  return { uid, component: kind, summary: String(master.getFirstPropertyValue('summary') || ''), start_at: start, end_at: end, search: `${text2} ${attendees}`.toLowerCase().slice(0, 4000) };
}

// ---------------------------------------------------------------- JSON for the web app

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

function people(comp) {
  return comp.getAllProperties('attendee').map((a) => ({
    email: String(a.getFirstValue() || '').replace(/^mailto:/i, '').toLowerCase(),
    name: a.getParameter('cn') || '',
    status: String(a.getParameter('partstat') || 'NEEDS-ACTION').toLowerCase(),
    optional: a.getParameter('role') === 'OPT-PARTICIPANT',
  }));
}

function rruleOut(comp) {
  const r = comp.getFirstPropertyValue('rrule');
  if (!r) return null;
  return {
    freq: r.freq, interval: r.interval || 1, count: r.count || null,
    until: r.until ? ymd(timeToMs(r.until, 'UTC')) : null,
    byday: r.parts?.BYDAY || [], bymonthday: r.parts?.BYMONTHDAY || [], text: r.toString(),
  };
}

/** One event (or one occurrence of a series) for the web app. */
export function eventJson(comp, { start, end, recurrenceId, obj, calendar, tz, email }) {
  const allDay = comp.getFirstPropertyValue('dtstart')?.isDate || false;
  const org = comp.getFirstProperty('organizer');
  const alarms = comp.getAllSubcomponents('valarm').map((a) => {
    const t = a.getFirstPropertyValue('trigger');
    return t && typeof t.toSeconds === 'function' ? Math.round(-t.toSeconds() / 60) : null;
  }).filter((m) => m != null && m >= 0);
  const dtstartProp = comp.getFirstProperty('dtstart');
  return {
    id: obj.id, uid: obj.uid, calendar_id: obj.coll_id, color: calendar?.color, calendar_name: calendar?.name,
    title: String(comp.getFirstPropertyValue('summary') || ''), description: String(comp.getFirstPropertyValue('description') || ''),
    location: String(comp.getFirstPropertyValue('location') || ''), url: String(comp.getFirstPropertyValue('url') || ''),
    start, end, all_day: allDay, start_date: allDay ? ymd(start) : null, end_date: allDay ? ymd(end) : null,
    timezone: dtstartProp?.getParameter('tzid') || tz,
    recurrence: rruleOut(comp), recurrence_id: recurrenceId || null, recurring: !!(recurrenceId || comp.hasProperty('rrule')),
    status: String(comp.getFirstPropertyValue('status') || 'CONFIRMED').toLowerCase(),
    transparency: String(comp.getFirstPropertyValue('transp') || 'OPAQUE').toLowerCase(),
    organizer: org ? { email: String(org.getFirstValue()).replace(/^mailto:/i, '').toLowerCase(), name: org.getParameter('cn') || '' } : null,
    attendees: people(comp), reminders: alarms,
    // The signed-in person's answer when someone else organised the event.
    my_status: email && org && String(org.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() !== email ? (people(comp).find((p) => p.email === email)?.status || null) : null,
  };
}

/** Occurrences of a stored event that overlap [from, to). */
export function expand(text, from, to, ctx) {
  const cal = parseCalendar(text);
  const { master, overrides } = components(cal);
  if (!master || master.name !== 'vevent') return [];
  const ev = new ICAL.Event(master);
  overrides.forEach((o) => ev.relateException(o));
  const out = [];
  if (!ev.isRecurring()) {
    const s = timeToMs(ev.startDate, ctx.tz); const e = endOf(ev, ctx.tz) ?? s;
    if (s < to && (e > from || (e === s && s >= from))) out.push(eventJson(master, { start: s, end: e, ...ctx }));
    return out;
  }
  const it = ev.iterator();
  for (let next = it.next(), n = 0; next && n < 5000; next = it.next(), n++) {
    const d = ev.getOccurrenceDetails(next);
    const s = timeToMs(d.startDate, ctx.tz);
    const e = d.endDate ? timeToMs(d.endDate, ctx.tz) : s + (d.startDate.isDate ? 864e5 : 0);
    if (timeToMs(next, ctx.tz) >= to && s >= to) break;
    if (s < to && e > from && String(d.item.component.getFirstPropertyValue('status') || '').toUpperCase() !== 'CANCELLED') {
      out.push(eventJson(d.item.component, { start: s, end: e, recurrenceId: d.recurrenceId.toString(), ...ctx }));
    }
  }
  return out;
}

// ---------------------------------------------------------------- building events from the web app

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function setTime(comp, name, ms, { allDay, tz }) {
  comp.removeAllProperties(name);
  let t;
  if (allDay) {
    const d = new Date(ms);
    t = ICAL.Time.fromData({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), isDate: true });
    comp.addPropertyWithValue(name, t);
    return;
  }
  const p = utcToZoned(ms, tz);
  t = ICAL.Time.fromData({ year: p.y, month: p.m, day: p.d, hour: p.h, minute: p.mi, second: p.s, isDate: false });
  const prop = comp.addPropertyWithValue(name, t);
  if (tz !== 'UTC') prop.setParameter('tzid', tz);
  else { t.zone = ICAL.Timezone.utcTimezone; prop.setValue(t); }
}

/**
 * Applies web-app fields to a VEVENT component.
 * b: { title, description, location, start, end, all_day, timezone, recurrence:{freq,interval,count,until,byday}, reminders:[min], attendees:[{email,name}], status, transparency }
 */
export function applyEvent(comp, b, { tz, organizer }) {
  const set = (name, v) => { comp.removeAllProperties(name); if (v != null && v !== '') comp.addPropertyWithValue(name, v); };
  if (b.title !== undefined) set('summary', String(b.title).slice(0, 500));
  if (b.description !== undefined) set('description', String(b.description).slice(0, 20000));
  if (b.location !== undefined) set('location', String(b.location).slice(0, 500));
  if (b.status !== undefined) set('status', ['tentative', 'cancelled'].includes(b.status) ? b.status.toUpperCase() : 'CONFIRMED');
  if (b.transparency !== undefined) set('transp', b.transparency === 'transparent' ? 'TRANSPARENT' : 'OPAQUE');
  const zone = validTz(b.timezone) ? b.timezone : tz;
  if (b.start !== undefined) {
    const allDay = !!b.all_day;
    let end = Number(b.end) || Number(b.start) + (allDay ? 864e5 : 3600e3);
    if (end <= Number(b.start)) end = Number(b.start) + (allDay ? 864e5 : 15 * 60e3);
    setTime(comp, 'dtstart', Number(b.start), { allDay, tz: zone });
    comp.removeAllProperties('duration');
    setTime(comp, 'dtend', end, { allDay, tz: zone });
  }
  if (b.recurrence !== undefined && !comp.hasProperty('recurrence-id')) {
    comp.removeAllProperties('rrule');
    const r = b.recurrence;
    if (r && ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(String(r.freq).toUpperCase())) {
      const parts = { freq: String(r.freq).toUpperCase() };
      if (Number(r.interval) > 1) parts.interval = Number(r.interval);
      if (Number(r.count) > 0) parts.count = Number(r.count);
      else if (r.until) parts.until = ICAL.Time.fromData({ ...(([y, m, d]) => ({ year: y, month: m, day: d }))(String(r.until).split('-').map(Number)), hour: 23, minute: 59, second: 59, isDate: false, timezone: 'Z' });
      const byday = [].concat(r.byday || []).filter((x) => /^(-?\d)?(MO|TU|WE|TH|FR|SA|SU)$/.test(x));
      if (byday.length) parts.byday = byday;
      const rec = new ICAL.Recur(parts);
      if (parts.until) rec.until.zone = ICAL.Timezone.utcTimezone;
      comp.addPropertyWithValue('rrule', rec);
    }
  }
  if (b.reminders !== undefined) {
    for (const a of comp.getAllSubcomponents('valarm')) comp.removeSubcomponent(a);
    for (const m of [...new Set([].concat(b.reminders || []).map(Number).filter((n) => n >= 0 && n <= 40320))]) {
      const a = new ICAL.Component('valarm');
      a.addPropertyWithValue('action', 'DISPLAY');
      a.addPropertyWithValue('description', 'Reminder');
      a.addPropertyWithValue('trigger', ICAL.Duration.fromSeconds(-m * 60));
      comp.addSubcomponent(a);
    }
  }
  if (b.attendees !== undefined) {
    const before = Object.fromEntries(people(comp).map((p) => [p.email, p.status]));
    comp.removeAllProperties('attendee');
    const list = [].concat(b.attendees || []).filter((a) => /^[^\s@]+@[^\s@]+$/.test(a.email || ''));
    if (list.length) {
      comp.removeAllProperties('organizer');
      const o = comp.addPropertyWithValue('organizer', `mailto:${organizer.email}`);
      if (organizer.name) o.setParameter('cn', organizer.name);
      const me = comp.addPropertyWithValue('attendee', `mailto:${organizer.email}`);
      me.setParameter('cn', organizer.name || organizer.email); me.setParameter('partstat', 'ACCEPTED'); me.setParameter('role', 'CHAIR');
      for (const a of list) {
        if (a.email.toLowerCase() === organizer.email.toLowerCase()) continue;
        const p = comp.addPropertyWithValue('attendee', `mailto:${a.email.toLowerCase()}`);
        if (a.name) p.setParameter('cn', a.name);
        p.setParameter('partstat', (before[a.email.toLowerCase()] || 'needs-action').toUpperCase());
        p.setParameter('role', a.optional ? 'OPT-PARTICIPANT' : 'REQ-PARTICIPANT');
        p.setParameter('rsvp', 'TRUE');
      }
    } else comp.removeAllProperties('organizer');
  }
  // Bookkeeping every client expects.
  set('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  set('last-modified', ICAL.Time.fromJSDate(new Date(), true));
  if (!comp.hasProperty('created')) comp.addPropertyWithValue('created', ICAL.Time.fromJSDate(new Date(), true));
  comp.updatePropertyWithValue('sequence', (Number(comp.getFirstPropertyValue('sequence')) || 0) + (b.start !== undefined || b.recurrence !== undefined ? 1 : 0));
}

/** Makes sure every TZID used has a VTIMEZONE in the calendar (RFC 5545 requires it; iOS relies on it). */
export function addTimezones(cal) {
  const have = new Set(cal.getAllSubcomponents('vtimezone').map((z) => z.getFirstPropertyValue('tzid')));
  const used = new Set();
  for (const c of [...cal.getAllSubcomponents('vevent'), ...cal.getAllSubcomponents('vtodo')]) {
    for (const p of c.getAllProperties()) { const t = p.getParameter('tzid'); if (t) used.add(t); }
  }
  for (const tz of used) if (!have.has(tz) && validTz(tz)) cal.addSubcomponent(vtimezone(tz));
}

export function newCalendar(method) {
  const cal = new ICAL.Component(['vcalendar', [], []]);
  cal.addPropertyWithValue('prodid', '-//Mirai//Calendar//EN');
  cal.addPropertyWithValue('version', '2.0');
  if (method) cal.addPropertyWithValue('method', method);
  return cal;
}

export function newEvent(uid) {
  const ev = new ICAL.Component('vevent');
  ev.addPropertyWithValue('uid', uid || `${crypto.randomUUID()}@mirai`);
  return ev;
}

export const serialize = (cal) => cal.toString().replace(/\r?\n/g, '\r\n') + '\r\n';
export { DAYS, FAR };
