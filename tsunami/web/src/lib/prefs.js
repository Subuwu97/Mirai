// Viewer preferences kept in this browser (speed, caption style, ambient mode…) and, for signed-out viewers, where
// they stopped watching. Reads and writes never throw: storage can be off (private windows, blocked site data).
export function getPref(key, def) {
  try { const v = localStorage.getItem(key); return v === null ? def : JSON.parse(v); } catch { return def; }
}
export function setPref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

// Resume points for signed-out viewers: { [videoId]: { t, d, at } } — signed-in viewers' progress is kept on the server.
const RESUME = 'tsu-resume';
export const localResume = (id) => getPref(RESUME, {})[id]?.t || 0;
export function saveLocalResume(id, t, duration) {
  const all = getPref(RESUME, {});
  if (!t || t < 5) delete all[id]; else all[id] = { t: Math.round(t), d: Math.round(duration || 0), at: Date.now() };
  // Keep the newest 200.
  const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
  setPref(RESUME, Object.fromEntries(keep));
}
/** Where to pick up: not in the first 10 seconds or the last 15, like YouTube. */
export const resumePoint = (t, duration) => (t > 10 && (!duration || t < duration - 15) ? t : 0);

/** ?t= values: 90, 90s, 1m30s, 1h2m3s, 1:30. */
export function parseT(s) {
  if (!s) return 0;
  const str = String(s).trim();
  if (/^\d+(\.\d+)?$/.test(str)) return Number(str);
  if (/^\d+(:\d{1,2}){1,2}$/.test(str)) return str.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(str);
  return m && (m[1] || m[2] || m[3]) ? (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0) : 0;
}
