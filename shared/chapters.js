// Video chapters, YouTube's way: timestamps in the description ("0:00 Intro", "Intro - 1:23", "(02:10) Outro").
// They count as chapters only if the first is at 0:00, there are at least 3, they go up in order, and every
// chapter (including the last, when the duration is known) is at least 10 seconds long.
// Plain JS with no imports, so the Tsunami server and web app share it.

export const MIN_CHAPTERS = 3;
export const MIN_CHAPTER_SECONDS = 10;

const TS = '(\\d{1,2}:)?\\d{1,2}:\\d{2}';
const LEAD = new RegExp(`^\\s*(?:[-*•▶►]\\s*)?[([]?(${TS})[)\\]]?\\s*(?:[-–—:|.]\\s*)?(.+?)\\s*$`);
const TRAIL = new RegExp(`^\\s*(?:[-*•▶►]\\s*)?(.+?)\\s*(?:[-–—:|]\\s*)?[([]?(${TS})[)\\]]?\\s*$`);

/** "1:02:03" → 3723 */
export function parseTime(s) {
  const p = String(s).split(':').map(Number);
  if (p.some((n) => !Number.isFinite(n)) || p.slice(1).some((n) => n >= 60)) return NaN;
  return p.reduce((acc, n) => acc * 60 + n, 0);
}

/** Checks a list of { start, title } against the rules; returns the cleaned list or null. */
export function validChapters(list, duration = 0) {
  if (!Array.isArray(list) || list.length < MIN_CHAPTERS) return null;
  const out = list.map((c) => ({ start: Math.max(0, Math.round(Number(c.start) || 0)), title: String(c.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) }));
  if (out[0].start !== 0 || out.some((c) => !c.title)) return null;
  for (let i = 1; i < out.length; i++) if (out[i].start - out[i - 1].start < MIN_CHAPTER_SECONDS) return null;
  if (duration > 0 && (duration - out[out.length - 1].start < MIN_CHAPTER_SECONDS || out[out.length - 1].start >= duration)) return null;
  return out;
}

/** Chapters found in a description, or null when it doesn't have valid ones. */
export function chaptersFromDescription(text, duration = 0) {
  const found = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    let m = LEAD.exec(line);
    let ts; let title;
    if (m) { ts = m[1]; title = m[3]; } else if ((m = TRAIL.exec(line))) { ts = m[2]; title = m[1]; } else continue;
    title = title.replace(/^[-–—:|.\s]+|[-–—:|\s]+$/g, '');
    if (title && !Number.isNaN(parseTime(ts))) found.push({ start: parseTime(ts), title });
  }
  return validChapters(found, duration);
}

/** The chapter playing at `t` (index into chapters), or -1. */
export const chapterAt = (chapters, t) => {
  if (!chapters?.length) return -1;
  let i = 0;
  while (i + 1 < chapters.length && chapters[i + 1].start <= t) i++;
  return i;
};
