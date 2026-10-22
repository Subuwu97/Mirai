// 18+ detection: after a video is published, frames are classified on this server with NSFWJS (MobileNetV2,
// 224×224, MIT licence). The model ships inside the npm package, so nothing is downloaded and it works offline;
// it runs on TensorFlow.js's WebAssembly backend (about 0.1 s a frame on one core), falling back to plain JS.
//   - about one frame every 5 seconds (keyframes of the smallest stored rendition, so decoding is cheap), up to 60,
//     plus the thumbnail; one video at a time, in the background — it never holds up publishing
//   - a frame's score is porn + hentai. Enough frames over the "clearly explicit" threshold age-restrict the video
//     automatically (the creator is told why); anything over the review threshold goes to the moderators' 18+ queue
//   - thresholds are admin settings; a moderator's decision is never overridden by a later scan
import fs from 'node:fs';
import path from 'node:path';
import { config, MEDIA_DIR } from './config.js';
import { db, now } from './db.js';
import { run } from '../../../shared/media.js';
import { videoDir, hasOriginal } from './media.js';
import { setting } from './settings.js';
import { ageRestricted } from './notify.js';

export const MODEL = { name: 'NSFWJS MobileNetV2 (224×224)', package: 'nsfwjs@4', licence: 'MIT' };
const SIZE = 224;
const FRAME_BYTES = SIZE * SIZE * 3;

let modelP = null;
let backend = null;
/** Loads TensorFlow.js and the bundled model once (a few hundred ms). */
function model() {
  modelP ||= (async () => {
    const tf = await import('@tensorflow/tfjs');
    try {
      await import('@tensorflow/tfjs-backend-wasm');
      await tf.setBackend('wasm');
    } catch { await tf.setBackend('cpu'); }
    await tf.ready();
    backend = tf.getBackend();
    const nsfwjs = await import('nsfwjs');
    const m = await nsfwjs.load('MobileNetV2');
    console.log(`[nsfw] ${MODEL.name} ready (${backend} backend)`);
    return { tf, m };
  })().catch((e) => { modelP = null; throw e; });
  return modelP;
}
export const modelInfo = () => ({ ...MODEL, backend, loaded: !!backend });

/** Class probabilities for one 224×224 RGB frame: { porn, hentai, sexy, neutral, drawing }. */
async function classify(rgb) {
  const { tf, m } = await model();
  const x = tf.tensor3d(new Uint8Array(rgb), [SIZE, SIZE, 3], 'int32');
  try {
    const out = Object.fromEntries((await m.classify(x, 5)).map((p) => [p.className.toLowerCase(), p.probability]));
    return { porn: out.porn || 0, hentai: out.hentai || 0, sexy: out.sexy || 0, neutral: out.neutral || 0, drawing: out.drawing || 0 };
  } finally { x.dispose(); }
}
export const frameScore = (f) => f.porn + f.hentai;

/** The smallest stored rendition (lowest bandwidth in master.m3u8); the original if there's no HLS (yet). */
function sampleSource(v) {
  const hls = path.join(videoDir(v.id), 'hls');
  try {
    const lines = fs.readFileSync(path.join(hls, 'master.m3u8'), 'utf8').split('\n');
    let best = null;
    lines.forEach((l, i) => {
      const bw = Number(/BANDWIDTH=(\d+)/.exec(l)?.[1]);
      if (bw && lines[i + 1] && (!best || bw < best.bw)) best = { bw, file: lines[i + 1].trim() };
    });
    if (best && fs.existsSync(path.join(hls, best.file))) return path.join(hls, best.file);
  } catch { /* no HLS */ }
  return hasOriginal(v) ? path.join(videoDir(v.id), v.source) : null;
}

/** Raw 224×224 RGB frames: every `step` seconds (keyframes only, single thread), at most `max`. */
async function grabFrames(src, duration, tmp) {
  const max = 60;
  const step = Math.max(5, duration / max);
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-threads', '1', '-skip_frame', 'nokey', '-i', src, '-an', '-sn',
    '-vf', `fps=1/${step.toFixed(3)}:start_time=0,scale=${SIZE}:${SIZE}`, '-frames:v', String(max), '-threads', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', tmp], { timeout: 10 * 60e3 });
  const buf = fs.readFileSync(tmp);
  const frames = [];
  for (let i = 0; i + FRAME_BYTES <= buf.length; i += FRAME_BYTES) frames.push({ at: Math.round((i / FRAME_BYTES) * step * 10) / 10, rgb: buf.subarray(i, i + FRAME_BYTES) });
  return frames;
}
async function grabImage(file, tmp) {
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${SIZE}:${SIZE}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', tmp]);
  const buf = fs.readFileSync(tmp);
  return buf.length >= FRAME_BYTES ? buf.subarray(0, FRAME_BYTES) : null;
}
/** /media/videos/<id>/thumb.jpg?v=.. → the file on disk. */
const thumbFile = (thumb) => (thumb && thumb.startsWith('/media/') ? path.join(MEDIA_DIR, thumb.slice(7).split('?')[0]) : null);

/** A heavily blurred copy of the thumbnail: what people who can't watch an age-restricted video see. */
export async function makeBlurThumb(videoId) {
  const v = db.prepare('SELECT thumb FROM videos WHERE id = ?').get(videoId);
  const src = thumbFile(v?.thumb);
  if (!src || !fs.existsSync(src)) return;
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-vf', 'scale=320:-2,boxblur=24:3', '-q:v', '5',
    path.join(videoDir(videoId), 'thumb-blur.jpg')]).catch((e) => console.warn(`[nsfw] ${videoId}: blurred thumbnail failed (${e.message})`));
}

/**
 * Scans a video and applies the verdict. Returns { frames, score, verdict: 'restricted' | 'review' | 'ok' }.
 * force: scan again even if it was scanned before (a new thumbnail, or the admin's "scan everything").
 */
export async function scan(videoId, { force = false } = {}) {
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!v || v.status !== 'ready' || (v.nsfw_scanned_at && !force)) { if (v?.nsfw_pending) db.prepare('UPDATE videos SET nsfw_pending = 0 WHERE id = ?').run(videoId); return null; }
  const src = sampleSource(v);
  if (!src) throw new Error('No stored video to sample');
  const tmp = path.join(MEDIA_DIR, 'tmp', `nsfw-${videoId}-${process.pid}.rgb`);
  const results = [];
  try {
    const frames = await grabFrames(src, v.duration || 0, tmp);
    const th = thumbFile(v.thumb);
    if (th && fs.existsSync(th)) { const rgb = await grabImage(th, tmp); if (rgb) frames.push({ at: -1, rgb }); }
    for (const f of frames) results.push({ at: f.at, ...(await classify(f.rgb)) }); // one at a time: modest CPU
  } finally { fs.rm(tmp, { force: true }, () => {}); }

  db.transaction(() => {
    db.prepare('DELETE FROM video_nsfw_frames WHERE video_id = ?').run(videoId);
    const ins = db.prepare('INSERT OR REPLACE INTO video_nsfw_frames (video_id, at, porn, hentai, sexy, neutral, drawing) VALUES (?,?,?,?,?,?,?)');
    for (const r of results) ins.run(videoId, r.at, r.porn, r.hentai, r.sexy, r.neutral, r.drawing);
  })();
  const score = results.reduce((m, r) => Math.max(m, frameScore(r)), 0);
  const auto = setting('nsfw_auto');
  const hits = results.filter((r) => frameScore(r) >= auto).length;
  const needed = Math.min(setting('nsfw_auto_frames'), results.length);
  const verdict = results.length && hits >= needed ? 'restricted' : score >= setting('nsfw_review') ? 'review' : 'ok';
  const cur = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  const decided = cur.age_source === 'moderator'; // a moderator already looked: their call stands
  if (verdict === 'restricted' && !cur.age_restricted && !decided) {
    const why = `The automatic check found sexual content in ${hits} of ${results.length} sampled frames (highest score ${Math.round(score * 100)}%).`;
    await makeBlurThumb(videoId); // first, so viewers who can't watch never get a missing thumbnail
    db.prepare(`UPDATE videos SET age_restricted = 1, age_source = 'auto', age_note = ?, age_at = ?, age_review = NULL WHERE id = ?`).run(why, now(), videoId);
    ageRestricted(videoId, why);
  } else if (verdict === 'review' && !cur.age_restricted && !decided && !cur.age_review) {
    db.prepare(`UPDATE videos SET age_review = 'borderline', age_review_at = ? WHERE id = ?`).run(now(), videoId);
  }
  if (cur.age_restricted) await makeBlurThumb(videoId); // e.g. a new thumbnail on a restricted video
  db.prepare('UPDATE videos SET nsfw_score = ?, nsfw_scanned_at = ?, nsfw_error = NULL, nsfw_pending = 0 WHERE id = ?').run(score, now(), videoId); // last: "checked" means fully applied
  return { frames: results.length, score, hits, verdict };
}

let chain = Promise.resolve();
let waiting = 0;
/** Queue a scan (one at a time). Does nothing when 18+ detection is off in the admin settings. */
export function queueScan(videoId, opts = {}) {
  if (!setting('nsfw_enabled') && !opts.manual) { db.prepare('UPDATE videos SET nsfw_pending = 0 WHERE id = ?').run(videoId); return Promise.resolve(null); }
  waiting++;
  const p = chain.then(() => scan(videoId, opts)).catch((e) => {
    console.warn(`[nsfw] ${videoId}: ${e.message}`);
    // A check that can't run doesn't hide the video for ever: it shows as failed in the admin panel instead.
    db.prepare('UPDATE videos SET nsfw_error = ?, nsfw_pending = 0 WHERE id = ?').run(e.message.slice(0, 300), videoId);
    return null;
  }).finally(() => { waiting--; });
  chain = p.then(() => {}, () => {});
  return p;
}
export const scanQueue = () => ({ waiting });

/** Existing videos never scanned (or all of them, force): queued in the background. Returns how many. */
export function scanExisting({ force = false } = {}) {
  const rows = db.prepare(`SELECT id FROM videos WHERE status = 'ready' ${force ? '' : 'AND nsfw_scanned_at IS NULL'} ORDER BY published_at DESC`).all();
  for (const r of rows) queueScan(r.id, { force, manual: true });
  return rows.length;
}
export function backfillScans() {
  if (!setting('nsfw_enabled') || !setting('nsfw_backfill')) return;
  const n = scanExisting();
  if (n) console.log(`[nsfw] scanning ${n} existing video(s) in the background`);
}
