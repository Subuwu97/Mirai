// ffprobe / ffmpeg: probing uploads, adaptive HLS transcoding, thumbnails, and the job queue.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, MEDIA_DIR } from './config.js';
import { db, now } from './db.js';

export const videoDir = (id) => path.join(MEDIA_DIR, 'videos', id);

function run(cmd, args, { onStdout } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; onStdout?.(String(d)); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`))));
  });
}

export async function probe(file) {
  const out = await run(config.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  const info = JSON.parse(out);
  const v = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = info.streams.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('No video stream found in this file');
  let width = v.width;
  let height = v.height;
  const rot = Math.abs(Number(v.tags?.rotate || v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0)) % 360;
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  const duration = Number(info.format?.duration || v.duration || 0);
  return { width, height, duration, hasAudio: !!a };
}

const LADDER = [
  { p: 2160, kbps: 14000 }, { p: 1440, kbps: 8000 }, { p: 1080, kbps: 5000 },
  { p: 720, kbps: 2800 }, { p: 480, kbps: 1400 }, { p: 360, kbps: 800 }, { p: 240, kbps: 400 },
];

export function renditionsFor(width, height) {
  const short = Math.min(width, height);
  let r = LADDER.filter((l) => l.p <= Math.min(short, config.maxRendition));
  if (!r.length) r = [{ p: short - (short % 2), kbps: 400 }];
  return r.slice(0, 4);
}

async function makeThumb(src, dest, at) {
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, at)), '-i', src,
    '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '3', dest]);
}

async function transcode(video) {
  const dir = videoDir(video.id);
  const src = path.join(dir, video.source);
  const meta = await probe(src);
  const current = db.prepare('SELECT is_short FROM videos WHERE id = ?').get(video.id)?.is_short ?? video.is_short;
  const isShort = current === -1 /* auto */ ? (meta.height > meta.width && meta.duration <= config.shortsMaxSeconds ? 1 : 0) : current;
  db.prepare('UPDATE videos SET duration = ?, width = ?, height = ?, is_short = ? WHERE id = ?')
    .run(meta.duration, meta.width, meta.height, isShort, video.id);

  if (!video.thumb) {
    await makeThumb(src, path.join(dir, 'thumb.jpg'), Math.min(meta.duration * 0.25, 30));
    db.prepare('UPDATE videos SET thumb = ? WHERE id = ?').run(`/media/videos/${video.id}/thumb.jpg?v=${now()}`, video.id);
  }

  const out = path.join(dir, 'hls');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const rs = renditionsFor(meta.width, meta.height);
  const vertical = meta.height > meta.width;
  const split = `[0:v]split=${rs.length}${rs.map((_, i) => `[s${i}]`).join('')}`;
  const scales = rs.map((r, i) => `[s${i}]scale=${vertical ? `${r.p}:-2` : `-2:${r.p}`}[v${i}]`);
  const args = ['-y', '-hide_banner', '-nostats', '-i', src, '-filter_complex', [split, ...scales].join(';')];
  rs.forEach((r, i) => {
    args.push('-map', `[v${i}]`, `-b:v:${i}`, `${r.kbps}k`, `-maxrate:v:${i}`, `${Math.round(r.kbps * 1.1)}k`, `-bufsize:v:${i}`, `${r.kbps * 2}k`);
  });
  if (meta.hasAudio) rs.forEach(() => args.push('-map', '0:a:0'));
  args.push('-c:v', config.videoEncoder, '-pix_fmt', 'yuv420p');
  if (config.videoEncoder === 'libx264') args.push('-preset', 'veryfast', '-profile:v', 'high');
  else if (config.videoEncoder.includes('nvenc')) args.push('-preset', 'p4');
  args.push('-force_key_frames', 'expr:gte(t,n_forced*2)', '-sc_threshold', '0');
  if (meta.hasAudio) args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000');
  args.push(
    '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments',
    '-hls_segment_filename', path.join(out, 'v%v', 'seg_%04d.ts'),
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', rs.map((_, i) => (meta.hasAudio ? `v:${i},a:${i}` : `v:${i}`)).join(' '),
    '-progress', 'pipe:1',
    path.join(out, 'v%v', 'index.m3u8'),
  );

  let last = 0;
  await run(config.ffmpeg, args, {
    onStdout: (chunk) => {
      const m = chunk.match(/out_time_us=(\d+)/g);
      if (!m || !meta.duration) return;
      const sec = Number(m[m.length - 1].split('=')[1]) / 1e6;
      const pct = Math.min(99, (sec / meta.duration) * 100);
      if (pct - last >= 1) {
        last = pct;
        db.prepare('UPDATE videos SET progress = ? WHERE id = ?').run(Math.round(pct), video.id);
      }
    },
  });

  db.prepare(`UPDATE videos SET status = 'ready', progress = 100, error = NULL, published_at = COALESCE(published_at, ?) WHERE id = ?`)
    .run(now(), video.id);
}

export async function saveCustomThumb(videoId, tmpFile) {
  const dest = path.join(videoDir(videoId), `thumb-custom.jpg`);
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpFile, '-vf', "scale='min(1280,iw)':-2", '-q:v', '3', dest]);
  fs.rm(tmpFile, { force: true }, () => {});
  const url = `/media/videos/${videoId}/thumb-custom.jpg?v=${now()}`;
  db.prepare('UPDATE videos SET thumb = ? WHERE id = ?').run(url, videoId);
  return url;
}

export async function saveImage(tmpFile, destRel, maxWidth) {
  const dest = path.join(MEDIA_DIR, destRel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpFile, '-vf', `scale='min(${maxWidth},iw)':-2`, '-q:v', '3', dest]);
  fs.rm(tmpFile, { force: true }, () => {});
  return `/media/${destRel}?v=${now()}`;
}

// ---------------------------------------------------------------- job queue
const queue = [];
let active = 0;

export function enqueue(videoId) {
  if (!queue.includes(videoId)) queue.push(videoId);
  pump();
}

function pump() {
  while (active < config.transcodeConcurrency && queue.length) {
    const id = queue.shift();
    const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
    if (!video) continue;
    active++;
    const t0 = Date.now();
    console.log(`[transcode] ${id} "${video.title}" started`);
    transcode(video)
      .then(() => console.log(`[transcode] ${id} done in ${((Date.now() - t0) / 1000).toFixed(1)}s`))
      .catch((e) => {
        console.error(`[transcode] ${id} failed:`, e.message);
        db.prepare(`UPDATE videos SET status = 'failed', error = ? WHERE id = ?`).run(e.message.slice(0, 500), id);
      })
      .finally(() => { active--; pump(); });
  }
}

export const queueState = () => ({ active, waiting: queue.length });

export function resumePending() {
  const rows = db.prepare(`SELECT id FROM videos WHERE status = 'processing' ORDER BY created_at`).all();
  rows.forEach((r) => enqueue(r.id));
  if (rows.length) console.log(`[transcode] resumed ${rows.length} pending job(s)`);
}
