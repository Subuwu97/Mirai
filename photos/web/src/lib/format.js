export function bytes(n, digits = 1) {
  if (n == null) return '—';
  if (n < 1024) return `${n} bytes`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024; let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(digits).replace(/\.0$/, '')} ${units[i]}`;
}

/** Drive-style dates: "3:42 PM" today, "Oct 9" this year, "Oct 9, 2024" before. */
export function shortDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms); const n = new Date();
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.getFullYear() === n.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}
export const fullDate = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export function avatarColor(s = '') {
  const colors = ['#5CC8FF', '#B49CFF', '#FF7EB6', '#4b55c9', '#2bb3a3', '#f29b4b', '#7d8cff', '#e0609b'];
  let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}

export const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
