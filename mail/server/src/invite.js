// Reads meeting invitations (text/calendar attachments, RFC 6047 iMIP) so Mail can show an invitation card
// with Yes / Maybe / No and "Add to calendar".
import fs from 'node:fs';
import path from 'node:path';
import ICAL from 'ical.js';
import { config } from './config.js';

export const isCalendarAttachment = (a) => /^(text\/calendar|application\/ics)/i.test(a.content_type) || /\.ics$/i.test(a.filename || '');

function zonedToUtc(t, tz) {
  const guess = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  const off = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
  };
  const t1 = guess - off(guess);
  return guess - off(t1);
}
function toMs(t) {
  if (!t) return null;
  if (t.isDate) return Date.UTC(t.year, t.month - 1, t.day);
  if (t.zone === ICAL.Timezone.utcTimezone || t.timezone === 'Z') return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  // Once a VTIMEZONE is registered, ical.js keeps the name on t.zone rather than t.timezone.
  const tzid = t.timezone && t.timezone !== 'floating' ? t.timezone : t.zone?.tzid && t.zone.tzid !== 'floating' ? t.zone.tzid : null;
  if (tzid) { try { return zonedToUtc(t, tzid); } catch { /* not an IANA zone */ } }
  const reg = tzid && ICAL.TimezoneService.get(tzid);
  if (reg) { const c = t.clone(); c.zone = reg; return c.toUnixTime() * 1000; }
  return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
}

/** { method, uid, title, start, end, all_day, location, description, organizer, attendees, recurring, ics } or null */
export function parseInvite(file) {
  let text;
  try { text = fs.readFileSync(path.join(config.dataDir, file), 'utf8'); } catch { return null; }
  try {
    const cal = new ICAL.Component(ICAL.parse(text));
    for (const z of cal.getAllSubcomponents('vtimezone')) {
      const id = z.getFirstPropertyValue('tzid');
      if (id && !ICAL.TimezoneService.has(id)) ICAL.TimezoneService.register(z);
    }
    const ev = cal.getAllSubcomponents('vevent').find((c) => !c.hasProperty('recurrence-id')) || cal.getFirstSubcomponent('vevent');
    if (!ev) return null;
    const e = new ICAL.Event(ev);
    const start = toMs(e.startDate);
    const end = e.endDate ? toMs(e.endDate) : start + (e.startDate?.isDate ? 864e5 : 3600e3);
    const org = ev.getFirstProperty('organizer');
    return {
      method: String(cal.getFirstPropertyValue('method') || 'PUBLISH').toUpperCase(),
      uid: String(ev.getFirstPropertyValue('uid') || ''),
      title: String(ev.getFirstPropertyValue('summary') || '(No title)'),
      start, end, all_day: !!e.startDate?.isDate,
      location: String(ev.getFirstPropertyValue('location') || ''),
      description: String(ev.getFirstPropertyValue('description') || '').slice(0, 2000),
      organizer: org ? { email: String(org.getFirstValue()).replace(/^mailto:/i, '').toLowerCase(), name: org.getParameter('cn') || '' } : null,
      attendees: ev.getAllProperties('attendee').map((a) => ({ email: String(a.getFirstValue()).replace(/^mailto:/i, '').toLowerCase(), name: a.getParameter('cn') || '', status: String(a.getParameter('partstat') || 'NEEDS-ACTION').toLowerCase() })),
      recurring: ev.hasProperty('rrule'),
      cancelled: String(cal.getFirstPropertyValue('method') || '').toUpperCase() === 'CANCEL' || String(ev.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED',
      ics: text,
    };
  } catch { return null; }
}
