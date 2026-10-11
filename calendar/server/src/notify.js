// Mirai Calendar's notifications: event reminders (the "Notification: 10 minutes before" on each event),
// shown under the bell in every app and as push notifications. Invitations and replies already arrive as
// email (and so as Mail notifications), so they aren't notified twice.
import { config } from './config.js';
import { db, now } from './db.js';
import { expand, validTz } from './ical.js';
import { makeNotifier } from '../../../shared/notify.js';

export const notifier = makeNotifier({ accountsUrl: config.accountsInternalUrl, clientId: config.calendar.clientId, clientSecret: config.calendar.clientSecret });

db.exec(`CREATE TABLE IF NOT EXISTS reminders_sent (key TEXT PRIMARY KEY, at INTEGER NOT NULL)`);

const MAX_LEAD = 40320 * 60e3; // reminders can be up to 4 weeks before
const CATCH_UP = 15 * 60e3;    // after a restart, still send reminders that came due in the last 15 minutes
let lastCheck = now() - CATCH_UP;

function when(ev, tz) {
  if (ev.all_day) {
    const days = Math.round((Date.parse(ev.start_date) - Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: tz }))) / 864e5);
    return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(ev.start).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' });
  }
  const mins = Math.round((ev.start - now()) / 60e3);
  const at = new Date(ev.start).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  if (mins <= 0) return `Now · ${at}`;
  if (mins < 60) return `In ${mins} minute${mins === 1 ? '' : 's'} · ${at}`;
  return `${new Date(ev.start).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' })} · ${at}`;
}

function checkReminders() {
  const t = now();
  const from = lastCheck;
  lastCheck = t;
  const rows = db.prepare(`SELECT o.*, c.owner, c.timezone AS ctz, c.name AS cname, u.settings, u.email
    FROM objects o JOIN collections c ON c.id = o.coll_id JOIN users u ON u.sub = c.owner
    WHERE o.component = 'VEVENT' AND o.data LIKE '%BEGIN:VALARM%' AND o.start_at < ? AND o.end_at >= ?`).all(t + MAX_LEAD, from - 864e5);
  for (const o of rows) {
    let s = {};
    try { s = JSON.parse(o.settings || '{}'); } catch { /* defaults */ }
    const tz = [o.ctz, s.timezone, config.defaultTimezone].find((z) => z && validTz(z)) || 'UTC';
    let occ = [];
    try { occ = expand(o.data, from, t + MAX_LEAD, { obj: o, tz, email: String(o.email || '').toLowerCase() }); } catch { continue; }
    for (const ev of occ) {
      if (ev.status === 'cancelled' || ev.my_status === 'declined') continue;
      for (const m of ev.reminders) {
        const due = ev.start - m * 60e3;
        if (due <= from || due > t) continue;
        const key = `${o.id}|${ev.start}|${m}`;
        if (db.prepare('INSERT OR IGNORE INTO reminders_sent (key, at) VALUES (?, ?)').run(key, t).changes === 0) continue;
        notifier.notify(o.owner, {
          kind: 'reminder',
          title: ev.title || '(No title)',
          body: [when(ev, tz), ev.location].filter(Boolean).join(' · '),
          url: `${config.calendar.publicUrl}/?date=${new Date(ev.start).toISOString().slice(0, 10)}`,
          tag: `reminder:${o.id}:${ev.start}`,
        });
      }
    }
  }
  db.prepare('DELETE FROM reminders_sent WHERE at < ?').run(t - 60 * 864e5);
}

export function startReminders() {
  setInterval(() => { try { checkReminders(); } catch (e) { console.error('[reminders]', e.message); } }, 30e3).unref();
}
