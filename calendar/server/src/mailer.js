// Meeting invitations, updates, cancellations and RSVPs are sent by Mirai Mail (iMIP, RFC 6047),
// from the person's own address, through Mail's internal API.
import { SignJWT } from 'jose';
import { config } from './config.js';
import { ICAL, newCalendar, serialize, addTimezones } from './ical.js';

const key = new TextEncoder().encode(config.suiteSecret || 'unset');

async function token(u) {
  return new SignJWT({ username: u.username, name: u.name, email: u.email, iss: 'calendar' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(u.sub).setAudience('mail').setIssuedAt().setExpirationTime('5m').sign(key);
}

/** Sends an iTIP message. comp = the VEVENT to include; method = REQUEST | CANCEL | REPLY. */
export async function sendItip(u, { method, comp, to, subject, text }) {
  if (!config.suiteSecret || !to.length) return { sent: 0 };
  const cal = newCalendar(method);
  const c = new ICAL.Component(comp.toJSON());
  if (method === 'REPLY') {
    // A reply carries only the replying attendee.
    for (const a of c.getAllProperties('attendee')) if (String(a.getFirstValue()).replace(/^mailto:/i, '').toLowerCase() !== String(u.email).toLowerCase()) c.removeProperty(a);
    for (const al of c.getAllSubcomponents('valarm')) c.removeSubcomponent(al);
  }
  if (method === 'CANCEL') c.updatePropertyWithValue('status', 'CANCELLED');
  cal.addSubcomponent(c);
  addTimezones(cal);
  const r = await fetch(`${config.mailInternalUrl}/internal/calendar-mail`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token(u)}` },
    body: JSON.stringify({ to, subject, text, ics: serialize(cal), method }),
  }).catch((e) => ({ ok: false, statusText: e.message }));
  if (!r.ok) throw new Error(`Mail couldn’t send the invitation (${r.status || r.statusText}).`);
  return r.json();
}

const fmt = (ms, allDay, tz) => new Date(ms).toLocaleString('en-US', allDay
  ? { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }
  : { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz, timeZoneName: 'short' });

/** Plain-text body for invitation emails. */
export function inviteText(ev, { organizer, kind, tz }) {
  const lines = [];
  if (kind === 'cancel') lines.push(`${organizer.name || organizer.email} cancelled this event.`, '');
  else if (kind === 'update') lines.push(`${organizer.name || organizer.email} updated this event.`, '');
  else lines.push(`${organizer.name || organizer.email} invited you to an event.`, '');
  lines.push(ev.title || '(No title)');
  lines.push(`When: ${fmt(ev.start, ev.all_day, tz)}${ev.all_day ? '' : ` – ${new Date(ev.end).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz })}`}`);
  if (ev.recurrence) lines.push(`Repeats: ${String(ev.recurrence.freq).toLowerCase()}`);
  if (ev.location) lines.push(`Where: ${ev.location}`);
  if (ev.attendees?.length) lines.push(`Guests: ${ev.attendees.map((a) => a.name || a.email).join(', ')}`);
  if (ev.description) lines.push('', ev.description);
  if (kind !== 'cancel') lines.push('', 'Reply with Yes, Maybe or No from your mail app or Mirai Mail.');
  return lines.join('\n');
}
