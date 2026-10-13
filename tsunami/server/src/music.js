// Recognizes the music in uploaded videos and fills in "Music in this video".
//  - AcoustID (free, MusicBrainz): a Chromaprint fingerprint of the audio — not the audio itself — is looked up.
//    Great for music videos and song uploads, where the video is essentially one track.
//  - AudD (optional, Shazam-style): short clips sampled through the video are identified, so songs playing in the
//    background of ordinary videos are found too, with the time each one starts. Paid after its free trial.
// Runs in the background after a video finishes processing; it never holds up publishing.
// Songs the creator typed in, or that came from the file's own tags, are never overwritten.
import path from 'node:path';
import { config } from './config.js';
import { db } from './db.js';
import { run } from '../../../shared/media.js';
import { videoDir } from './media.js';

export const recognitionEnabled = () => !!(config.acoustidKey || config.auddToken) && config.musicRecognition;

let chain = Promise.resolve();
/** Queue a video for recognition (one at a time, so the services aren't flooded). */
export function queueRecognition(videoId, opts) {
  if (!recognitionEnabled()) return Promise.resolve([]);
  const p = chain.then(() => recognize(videoId, opts)).catch((e) => { console.warn(`[music] ${videoId}: ${e.message}`); return []; });
  chain = p.then(() => {}, () => {});
  return p;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]|feat\..*$|[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Finds songs and stores them as source 'recognized'. force: run even if the video already lists music
 * (manual and tag rows are kept; earlier recognized rows are replaced).
 */
export async function recognize(videoId, { force = false } = {}) {
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!v || v.status !== 'ready') return [];
  const existing = db.prepare('SELECT * FROM video_music WHERE video_id = ? ORDER BY position').all(videoId);
  const kept = existing.filter((m) => m.source !== 'recognized');
  if (kept.length && !force) return []; // the creator (or the file's tags) already said what's playing
  const src = path.join(videoDir(videoId), v.source);
  const duration = v.duration || 0;
  if (!duration) return [];

  const found = [];
  const add = (song) => {
    const k = `${norm(song.artist)}|${norm(song.title)}`;
    if (!song.title || found.some((f) => `${norm(f.artist)}|${norm(f.title)}` === k) || kept.some((m) => `${norm(m.artist)}|${norm(m.title)}` === k)) return;
    found.push(song);
  };

  if (config.acoustidKey) {
    const song = await acoustid(src, duration).catch((e) => { console.warn(`[music] AcoustID: ${e.message}`); return null; });
    if (song) add({ ...song, at: 0 });
  }
  // AudD finds songs anywhere in the video (background music, several songs). Skipped when AcoustID already
  // identified a video that is essentially one track.
  const oneTrack = found.length && found[0].length && Math.abs(found[0].length - duration) < Math.max(20, duration * 0.15);
  if (config.auddToken && !oneTrack) {
    for (const at of samplePoints(duration)) {
      const song = await audd(src, at).catch((e) => { console.warn(`[music] AudD: ${e.message}`); return null; });
      // The song started (offset) seconds before the clip, if the video plays it from the top; otherwise use the clip's time.
      if (song) { const start = at - (song.offset || 0); add({ ...song, at: Math.round(start >= 0 ? start : at) }); }
    }
  }

  db.transaction(() => {
    db.prepare(`DELETE FROM video_music WHERE video_id = ? AND source = 'recognized'`).run(videoId);
    let pos = kept.length ? Math.max(...kept.map((m) => m.position)) + 1 : 0;
    for (const s of found.slice(0, 30)) {
      db.prepare(`INSERT INTO video_music (video_id, position, title, artist, album, year, source, at_seconds) VALUES (?,?,?,?,?,?, 'recognized', ?)`)
        .run(videoId, pos++, s.title.slice(0, 200), (s.artist || '').slice(0, 200), (s.album || '').slice(0, 200), String(s.year || '').slice(0, 4), s.at ?? null);
    }
  })();
  if (found.length) console.log(`[music] ${videoId}: recognized ${found.map((s) => `${s.artist} – ${s.title}`).join('; ')}`);
  return found;
}

/** Where to take AudD samples: spread across the video, at most AUDD_MAX_SAMPLES clips (each lookup is billed). */
export function samplePoints(duration) {
  const max = Math.max(1, config.auddMaxSamples);
  if (duration <= 25) return [Math.max(0, duration / 2 - 6)];
  const step = Math.max(45, duration / max);
  const points = [];
  for (let t = Math.min(15, duration / 4); t < duration - 8 && points.length < max; t += step) points.push(Math.round(t));
  return points;
}

// ---------------------------------------------------------------- AcoustID

async function acoustid(src, duration) {
  // Chromaprint over the first two minutes (what AcoustID's own fpcalc does).
  const fp = (await run(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', src, '-vn', '-t', '120', '-ac', '2', '-f', 'chromaprint', '-fp_format', 'base64', '-'], { timeout: 120000 })).trim();
  if (!fp) return null;
  const body = new URLSearchParams({ client: config.acoustidKey, meta: 'recordings releasegroups compress', duration: String(Math.round(duration)), fingerprint: fp });
  const r = await fetch(config.acoustidUrl, { method: 'POST', body, signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (j.status !== 'ok') throw new Error(j.error?.message || `HTTP ${r.status}`);
  const best = (j.results || []).filter((x) => x.score >= 0.6 && x.recordings?.length).sort((a, b) => b.score - a.score)[0];
  const rec = best?.recordings.find((x) => x.title) || null;
  if (!rec) return null;
  const rg = rec.releasegroups?.find((g) => g.type === 'Album') || rec.releasegroups?.[0];
  return {
    title: rec.title, artist: (rec.artists || []).map((a) => a.name + (a.joinphrase || '')).join('').trim() || (rec.artists?.[0]?.name || ''),
    album: rg?.title || '', year: '', length: rec.duration || 0, via: 'acoustid',
  };
}

// ---------------------------------------------------------------- AudD

async function audd(src, at) {
  // A 12-second mono MP3 clip — small enough to send quickly, long enough to recognize.
  const clip = await runBuffer(config.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', src, '-vn', '-t', '12', '-ac', '1', '-ar', '22050', '-b:a', '64k', '-f', 'mp3', 'pipe:1']);
  if (!clip.length) return null;
  const fd = new FormData();
  fd.append('api_token', config.auddToken);
  fd.append('file', new Blob([clip], { type: 'audio/mpeg' }), 'clip.mp3');
  const r = await fetch(config.auddUrl, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
  const j = await r.json();
  if (j.status !== 'success') throw new Error(j.error?.error_message || `HTTP ${r.status}`);
  const s = j.result;
  if (!s?.title) return null;
  // timecode is where in the song the clip was heard ("01:23"), so the song started that long before.
  const [mm, ss] = String(s.timecode || '0:0').split(':').map(Number);
  return { title: s.title, artist: s.artist || '', album: s.album || '', year: (s.release_date || '').slice(0, 4), offset: (mm || 0) * 60 + (ss || 0), via: 'audd' };
}

async function runBuffer(cmd, args) {
  const { spawn } = await import('node:child_process');
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks = [];
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), 60000);
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); if (code === 0) resolve(Buffer.concat(chunks)); else reject(new Error(err.trim().split('\n').pop() || `exit ${code}`)); });
  });
}
