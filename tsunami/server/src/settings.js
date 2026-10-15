// Server settings an admin changes in the admin panel (Settings), kept in the database.
// Anything not saved yet uses the default below.
import { db } from './db.js';

export const DEFAULTS = {
  nsfw_enabled: true,      // scan new uploads for 18+ content
  nsfw_auto: 0.9,          // a frame scoring this or more (porn + hentai) counts as clearly explicit
  nsfw_auto_frames: 2,     // ...and this many such frames age-restrict the video automatically
  nsfw_review: 0.6,        // a frame scoring this or more sends the video to the moderators' 18+ queue
  nsfw_backfill: true,     // scan videos that were never scanned, in the background, when the server starts
  enhanced_enabled: true,  // make an "Enhanced bitrate" copy of 1080p and up
  enhanced_signed_in: false, // only signed-in viewers can pick it
};

const get = db.prepare('SELECT value FROM settings WHERE key = ?');
const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

export function setting(key) {
  const row = get.get(key);
  if (!row) return DEFAULTS[key];
  try { return JSON.parse(row.value); } catch { return DEFAULTS[key]; }
}
export const allSettings = () => Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, setting(k)]));

/** Saves the known keys in `patch`, coerced to the default's type (numbers clamped to 0..1, frames to 1..60). */
export function saveSettings(patch) {
  for (const [k, def] of Object.entries(DEFAULTS)) {
    if (patch[k] === undefined) continue;
    let v = patch[k];
    if (typeof def === 'boolean') v = !!v;
    else if (k === 'nsfw_auto_frames') v = Math.min(60, Math.max(1, Math.round(Number(v) || def)));
    else v = Math.min(1, Math.max(0.01, Number(v) || def));
    put.run(k, JSON.stringify(v));
  }
  return allSettings();
}
