// ffmpeg / ffprobe helpers shared by Tsunami and Minami Cloud / Mirai Photos.
// Node built-ins only, so any package in the suite can import it by relative path.
import { spawn } from 'node:child_process';
import path from 'node:path';

export function run(cmd, args, { onStdout, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    // Optional time limit (ms), e.g. for hardware tests where a broken driver can hang.
    const timer = timeout ? setTimeout(() => { err += '\ntimed out'; p.kill('SIGKILL'); }, timeout) : null;
    p.stdout.on('data', (d) => { out += d; onStdout?.(String(d)); });
    p.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out); else reject(new Error(`${path.basename(cmd)} exited ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`)); });
  });
}

/** One JPEG frame from a video (at `at` seconds) or a resized copy of an image, at most `maxWidth` wide. */
export async function makeThumb(ffmpeg, src, dest, { at = 0, maxWidth = 1280, quality = 3 } = {}) {
  await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...(at > 0 ? ['-ss', String(at)] : []), '-i', src,
    '-frames:v', '1', '-vf', `scale='min(${maxWidth},iw)':-2`, '-q:v', String(quality), dest]);
}

/**
 * Square-ish preview for photo grids: scales so the *short* side is `size` (capped at the original),
 * honouring rotation metadata (ffmpeg auto-rotates by default).
 */
export async function makeImageThumb(ffmpeg, src, dest, { size = 512, at = 0, quality = 4 } = {}) {
  await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', ...(at > 0 ? ['-ss', String(at)] : []), '-i', src,
    '-frames:v', '1', '-vf', `scale='if(gt(iw,ih),-2,min(${size},iw))':'if(gt(iw,ih),min(${size},ih),-2)'`, '-q:v', String(quality), dest]);
}

/** Crops a region (fractions of the image, 0..1) and scales it to `size`×`size`. */
export async function cropThumb(ffmpeg, src, dest, box, size = 160) {
  const [x, y, w, h] = box.map((n) => Math.min(1, Math.max(0, Number(n) || 0)));
  await run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-frames:v', '1',
    '-vf', `crop=iw*${w.toFixed(4)}:ih*${h.toFixed(4)}:iw*${x.toFixed(4)}:ih*${y.toFixed(4)},scale=${size}:${size}`, '-q:v', '3', dest]);
}

/** Width, height, duration and rotation of any image or video ffprobe understands. */
export async function probeAny(ffprobe, file) {
  const info = JSON.parse(await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]));
  const v = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1) || info.streams.find((s) => s.codec_type === 'video');
  if (!v) return null;
  let width = v.width;
  let height = v.height;
  const rot = Math.abs(Number(v.tags?.rotate || v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0)) % 360;
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  const duration = Number(info.format?.duration || v.duration || 0);
  const created = info.format?.tags?.creation_time || v.tags?.creation_time || null;
  const loc = info.format?.tags?.location || info.format?.tags?.['com.apple.quicktime.location.ISO6709'] || null;
  return { width, height, duration, hasAudio: info.streams.some((s) => s.codec_type === 'audio'), codec: v.codec_name, created, location: loc };
}
