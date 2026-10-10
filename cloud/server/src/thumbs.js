// Thumbnails and previews for images and videos, made with the suite's shared ffmpeg helpers.
// s = 320px grid tile, m = 720px, l = 1920px full-screen preview. Generated on first request, then cached.
import fs from 'node:fs';
import path from 'node:path';
import exifr from 'exifr';
import { config } from './config.js';
import { blobFile } from './storage.js';
import { thumbable } from './mime.js';
import { makeImageThumb, makeThumb } from '../../../shared/media.js';

const SIZES = { s: 320, m: 720, l: 1920 };
export const thumbPath = (id, size) => path.join(config.dataDir, 'thumbs', id.slice(0, 2).toLowerCase(), `${id}-${size}.jpg`);

let active = 0;
const waiting = [];
const inflight = new Map();

function slot() {
  if (active < config.thumbConcurrency) { active++; return Promise.resolve(); }
  return new Promise((r) => waiting.push(r));
}
function release() { const next = waiting.shift(); if (next) next(); else active--; }

async function generate(file, size) {
  const src = blobFile(file);
  const dest = thumbPath(file.id, size);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp.jpg`;
  const isVideo = /^video\//.test(file.mime);
  await slot();
  try {
    try {
      if (size === 'l' && !isVideo) await makeThumb(config.ffmpeg, src, tmp, { maxWidth: SIZES.l, quality: 3 });
      else await makeImageThumb(config.ffmpeg, src, tmp, { size: SIZES[size], at: isVideo ? 1 : 0, quality: size === 's' ? 5 : 4 });
    } catch (e) {
      if (isVideo) {
        // Very short clips: take the first frame instead.
        await makeImageThumb(config.ffmpeg, src, tmp, { size: SIZES[size] });
      } else {
        // HEIC and RAW files ffmpeg can't decode: use the preview JPEG embedded in the file.
        const buf = await exifr.thumbnail(src).catch(() => null);
        if (!buf) throw e;
        fs.writeFileSync(`${tmp}.src`, Buffer.from(buf));
        try { await makeImageThumb(config.ffmpeg, `${tmp}.src`, tmp, { size: SIZES[size] }); } finally { fs.rmSync(`${tmp}.src`, { force: true }); }
      }
    }
    fs.renameSync(tmp, dest);
    return dest;
  } finally {
    fs.rm(tmp, { force: true }, () => {});
    release();
  }
}

/** Path to a cached thumbnail, generating it if needed. Throws if the file can't be previewed. */
export async function ensureThumb(file, size = 's') {
  if (!SIZES[size]) size = 's';
  if (!thumbable(file)) throw new Error('no preview');
  const p = thumbPath(file.id, size);
  if (fs.existsSync(p)) return p; // removed whenever the content changes (storage.removeThumbs)
  const key = `${file.id}-${size}-${file.etag}`;
  if (!inflight.has(key)) inflight.set(key, generate(file, size).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

export function sendThumb(res, file, size) {
  return ensureThumb(file, size)
    .then((p) => res.set('Cache-Control', 'private, max-age=86400').type('image/jpeg').sendFile(p))
    .catch(() => res.status(404).end());
}
