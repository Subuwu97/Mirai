// Local-time date helpers. Timed events are shown in the browser's time zone; all-day events use their
// calendar dates (start_date / end_date, end exclusive) so they never shift across zones.
export const DAY = 864e5;
export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMonths = (d, n) => { const x = new Date(d); x.setDate(1); x.setMonth(x.getMonth() + n); return x; };
export const startOfWeek = (d, weekStart = 0) => { const x = startOfDay(d); x.setDate(x.getDate() - ((x.getDay() - weekStart + 7) % 7)); return x; };
export const startOfMonth = (d) => { const x = startOfDay(d); x.setDate(1); return x; };
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
export const isToday = (d) => sameDay(d, new Date());

/** Local Date of an event's first day and the day after its last day. */
export function eventSpan(e) {
  if (e.all_day) return [fromKey(e.start_date), fromKey(e.end_date)];
  const s = startOfDay(new Date(e.start));
  const endT = new Date(Math.max(e.end - 1, e.start));
  return [s, addDays(startOfDay(endT), 1)];
}
/** Shown in the all-day row: all-day events and timed events lasting 24 hours or more. */
export const isLong = (e) => e.all_day || e.end - e.start >= DAY;

export const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
export const timeFull = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const weekdayShort = (d) => d.toLocaleDateString([], { weekday: 'short' }).toUpperCase();

export function rangeLabel(view, date, weekStart) {
  const d = new Date(date);
  if (view === 'day') return d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
  if (view === 'month' || view === 'schedule') return d.toLocaleDateString([], { month: 'long', year: 'numeric' });
  const s = view === '4day' ? startOfDay(d) : startOfWeek(d, weekStart);
  const e = addDays(s, view === '4day' ? 3 : 6);
  if (s.getMonth() === e.getMonth()) return s.toLocaleDateString([], { month: 'long', year: 'numeric' });
  if (s.getFullYear() === e.getFullYear()) return `${s.toLocaleDateString([], { month: 'short' })} – ${e.toLocaleDateString([], { month: 'short', year: 'numeric' })}`;
  return `${s.toLocaleDateString([], { month: 'short', year: 'numeric' })} – ${e.toLocaleDateString([], { month: 'short', year: 'numeric' })}`;
}

/** [from, to) of the visible range. */
export function visibleRange(view, date, weekStart) {
  const d = new Date(date);
  if (view === 'day') return [startOfDay(d), addDays(startOfDay(d), 1)];
  if (view === '4day') return [startOfDay(d), addDays(startOfDay(d), 4)];
  if (view === 'week') { const s = startOfWeek(d, weekStart); return [s, addDays(s, 7)]; }
  if (view === 'schedule') { const s = startOfDay(d); return [s, addDays(s, 60)]; }
  const s = startOfWeek(startOfMonth(d), weekStart);
  return [s, addDays(s, 42)];
}

export function step(view, date, dir) {
  const d = new Date(date);
  if (view === 'day') return addDays(d, dir);
  if (view === '4day') return addDays(d, 4 * dir);
  if (view === 'week') return addDays(d, 7 * dir);
  if (view === 'schedule') return addDays(d, 30 * dir);
  return addMonths(d, dir);
}

const ORD = ['first', 'second', 'third', 'fourth', 'last'];
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** Repeat presets offered for an event starting on `d` (like Google Calendar's menu). */
export function repeatOptions(d) {
  const wd = d.toLocaleDateString([], { weekday: 'long' });
  const nth = Math.min(4, Math.floor((d.getDate() - 1) / 7));
  const isLast = addDays(d, 7).getMonth() !== d.getMonth();
  return [
    { key: 'none', label: 'Does not repeat', value: null },
    { key: 'daily', label: 'Daily', value: { freq: 'DAILY' } },
    { key: 'weekly', label: `Weekly on ${wd}`, value: { freq: 'WEEKLY', byday: [DAYS[d.getDay()]] } },
    { key: 'monthly', label: `Monthly on the ${ORD[isLast ? 4 : nth]} ${wd}`, value: { freq: 'MONTHLY', byday: [`${isLast ? -1 : nth + 1}${DAYS[d.getDay()]}`] } },
    { key: 'yearly', label: `Annually on ${d.toLocaleDateString([], { month: 'long', day: 'numeric' })}`, value: { freq: 'YEARLY' } },
    { key: 'weekdays', label: 'Every weekday (Monday to Friday)', value: { freq: 'WEEKLY', byday: ['MO', 'TU', 'WE', 'TH', 'FR'] } },
  ];
}
export function describeRepeat(r) {
  if (!r) return '';
  const n = r.interval > 1 ? `Every ${r.interval} ${{ DAILY: 'days', WEEKLY: 'weeks', MONTHLY: 'months', YEARLY: 'years' }[r.freq]}` : { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Annually' }[r.freq] || 'Repeats';
  const names = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };
  let s = n;
  if (r.freq === 'WEEKLY' && r.byday?.length) s += r.byday.join() === 'MO,TU,WE,TH,FR' ? ' on weekdays' : ` on ${r.byday.map((x) => names[x.slice(-2)]).join(', ')}`;
  if (r.count) s += `, ${r.count} times`;
  if (r.until) s += `, until ${fromKey(r.until).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`;
  return s;
}
