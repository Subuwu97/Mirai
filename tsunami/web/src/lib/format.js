export function compact(n) {
  n = Number(n) || 0;
  if (n < 1000) return String(n);
  const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, s] of units) {
    if (n >= v) {
      const x = n / v;
      return `${x < 10 ? Math.floor(x * 10) / 10 : Math.floor(x)}${s}`;
    }
  }
  return String(n);
}

export const views = (n) => `${compact(n)} view${n === 1 ? '' : 's'}`;
export const subs = (n) => `${compact(n)} subscriber${n === 1 ? '' : 's'}`;

export function timeAgo(ms) {
  const s = Math.max(1, Math.floor((Date.now() - ms) / 1000));
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  for (const [sec, name] of units) {
    const v = Math.floor(s / sec);
    if (v >= 1) return `${v} ${name}${v > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}

export function duration(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

export const fullDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

// Turn URLs and timestamps (1:23) in descriptions/comments into links.
export function linkify(text, onSeek) {
  const parts = [];
  const re = /(https?:\/\/[^\s]+)|(\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)|(#[\p{L}\d_]+)/gu;
  let last = 0;
  let m;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) parts.push({ type: 'url', value: m[1], key: k++ });
    else if (m[2]) parts.push({ type: 'time', value: m[2], key: k++, seconds: m[2].split(':').reduce((a, b) => a * 60 + Number(b), 0) });
    else parts.push({ type: 'tag', value: m[3], key: k++ });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
