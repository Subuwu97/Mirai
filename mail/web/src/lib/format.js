// Gmail-style dates: "3:45 PM" today, "Oct 8" this year, "10/8/25" before that.
export function listDate(ms) {
  const d = new Date(ms);
  const n = new Date();
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.getFullYear() === n.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' });
}

export function relative(ms) {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [sec, name] of units) { const v = Math.floor(s / sec); if (v >= 1) return `${v} ${name}${v > 1 ? 's' : ''} ago`; }
  return '';
}

export const fullDate = (ms) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export function size(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${Math.round(b / 1024)} KB`;
  return `${(b / 1024 ** 2).toFixed(1)} MB`;
}

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const who = (a) => (a?.name ? a.name : a?.address || '');
export const nameOrMe = (a, me) => (a?.address === me ? 'me' : who(a));

export function avatarColor(s = '') {
  const colors = ['#1a73e8', '#e8710a', '#188038', '#d93025', '#9334e6', '#007b83', '#c5221f', '#b06000', '#3949ab', '#00897b', '#ad1457'];
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
}

export function linkifyText(text) {
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

export function fileIcon(type = '', name = '') {
  if (type.startsWith('image/')) return { label: 'IMG', color: '#d93025' };
  if (type === 'application/pdf') return { label: 'PDF', color: '#ea4335' };
  if (/zip|compressed|tar/.test(type)) return { label: 'ZIP', color: '#5f6368' };
  if (/word|document/.test(type) || /\.docx?$/.test(name)) return { label: 'DOC', color: '#4285f4' };
  if (/sheet|excel|csv/.test(type) || /\.(xlsx?|csv)$/.test(name)) return { label: 'XLS', color: '#0f9d58' };
  if (type.startsWith('video/')) return { label: 'VID', color: '#d93025' };
  if (type.startsWith('audio/')) return { label: 'AUD', color: '#f4b400' };
  return { label: (name.split('.').pop() || 'FILE').slice(0, 4).toUpperCase(), color: '#5f6368' };
}
