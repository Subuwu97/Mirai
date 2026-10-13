// ffprobe / ffmpeg: probing uploads, adaptive HLS transcoding, thumbnails, and the job queue.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { config, MEDIA_DIR } from './config.js';
import { db, now } from './db.js';
import { run, makeThumb as ffThumb } from '../../../shared/media.js';
import { announceVideo } from './notify.js';
import { videoProfile, inputArgs, encoderArgs, CPU } from './hwaccel.js';
import { queueRecognition } from './music.js';

export const videoDir = (id) => path.join(MEDIA_DIR, 'videos', id);

/**
 * Streams and tags of an upload. Audio-only files (music) have hasVideo = false; `cover` is the index of
 * embedded cover art, if any. Text subtitle tracks (SRT, ASS, mov_text, WebVTT) are listed so they can be extracted.
 */
export async function probe(file) {
  const out = await run(config.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  const info = JSON.parse(out);
  const v = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = info.streams.find((s) => s.codec_type === 'audio');
  const cover = info.streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1);
  if (!v && !a) throw new Error('No video or audio found in this file');
  let width = v?.width || 1920;
  let height = v?.height || 1080;
  const rot = Math.abs(Number(v?.tags?.rotate || v?.side_data_list?.find((x) => x.rotation !== undefined)?.rotation || 0)) % 360;
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  const duration = Number(info.format?.duration || v?.duration || a?.duration || 0);
  const tags = Object.fromEntries(Object.entries({ ...(a?.tags || {}), ...(info.format?.tags || {}) }).map(([k, x]) => [k.toLowerCase(), String(x)]));
  const subtitles = info.streams.filter((x) => x.codec_type === 'subtitle' && ['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'].includes(x.codec_name))
    .map((x, i) => ({ n: info.streams.filter((y) => y.codec_type === 'subtitle').indexOf(x), i, lang: x.tags?.language || 'und', title: x.tags?.title || '' }));
  const [fn, fd] = String(v?.avg_frame_rate || v?.r_frame_rate || '30/1').split('/').map(Number);
  const fps = fn && fd ? Math.min(120, Math.max(1, fn / fd)) : 30;
  return { width, height, duration, fps, hasAudio: !!a, hasVideo: !!v, cover: cover ? cover.index : null, tags, subtitles };
}

/** Music uploads become videos: the album cover (or an animated waveform) over the audio, at 1080p. */
async function audioToVideo(src, dest, meta) {
  const common = ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', dest];
  if (meta.cover !== null) {
    await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-filter_complex',
      `[0:${meta.cover}]scale=1080:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x1A1F3D,loop=-1:1:0,setsar=1[v]`,
      '-map', '[v]', '-map', '0:a:0', ...common]);
  } else {
    await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-filter_complex',
      '[0:a:0]showwaves=s=1920x1080:mode=cline:rate=30:colors=0xB49CFF|0x5CC8FF,format=yuv420p[w];color=c=0x1A1F3D:s=1920x1080:r=30[bg];[bg][w]overlay=shortest=1[v]',
      '-map', '[v]', '-map', '0:a:0', ...common]);
  }
}

/** Any subtitle file ffmpeg reads (SRT, ASS/SSA, WebVTT) → WebVTT for the player. */
export async function toVtt(srcFile, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', srcFile, '-f', 'webvtt', dest]);
}
export const subtitlePath = (videoId, subId) => path.join(videoDir(videoId), 'subs', `${subId}.vtt`);

const LANGS = new Intl.DisplayNames(['en'], { type: 'language' });
export const languageName = (code) => { try { return LANGS.of(code) || code; } catch { return code; } };
const iso2 = { eng: 'en', jpn: 'ja', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it', por: 'pt', rus: 'ru', chi: 'zh', zho: 'zh', kor: 'ko', ara: 'ar', hin: 'hi', dut: 'nl', nld: 'nl', swe: 'sv', pol: 'pl', tur: 'tr', vie: 'vi', tha: 'th', ind: 'id', ukr: 'uk' };

const LADDER = [
  { p: 2160, kbps: 14000 }, { p: 1440, kbps: 8000 }, { p: 1080, kbps: 5000 },
  { p: 720, kbps: 2800 }, { p: 480, kbps: 1400 }, { p: 360, kbps: 800 }, { p: 240, kbps: 400 },
];

export function renditionsFor(width, height) {
  const short = Math.min(width, height);
  let r = LADDER.filter((l) => l.p <= Math.min(short, config.maxRendition));
  if (!r.length) r = [{ p: short - (short % 2), kbps: 400 }];
  return r.slice(0, 6); // a 4K upload gets 2160p down to 360p, so slow connections still play smoothly
}

/** One ffmpeg run that encodes every rendition into HLS, with the given encoder profile. */
function hlsArgs(src, out, meta, rs, p) {
  const vertical = meta.height > meta.width;
  const tail = p.tail || '';
  const split = `[0:v]split=${rs.length}${rs.map((_, i) => `[s${i}]`).join('')}`;
  const scales = rs.map((r, i) => `[s${i}]scale=${vertical ? `${r.p}:-2` : `-2:${r.p}`}${tail}[v${i}]`);
  const args = ['-y', '-hide_banner', '-nostats', ...inputArgs(p), '-i', src, '-filter_complex', [split, ...scales].join(';')];
  rs.forEach((r, i) => {
    args.push('-map', `[v${i}]`, `-b:v:${i}`, `${r.kbps}k`, `-maxrate:v:${i}`, `${Math.round(r.kbps * 1.1)}k`, `-bufsize:v:${i}`, `${r.kbps * 2}k`);
  });
  if (meta.hasAudio) rs.forEach(() => args.push('-map', '0:a:0'));
  // A keyframe every 2 seconds on every encoder, so all renditions switch cleanly at segment boundaries.
  const gop = String(Math.round((meta.fps || 30) * 2));
  args.push(...encoderArgs(p), '-g', gop, '-keyint_min', gop, '-force_key_frames', 'expr:gte(t,n_forced*2)');
  if (p.id === 'cpu') args.push('-sc_threshold', '0');
  if (p.id === 'nvenc') args.push('-forced-idr', '1', '-no-scenecut', '1');
  if (meta.hasAudio) args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000');
  args.push(
    '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments',
    '-hls_segment_filename', path.join(out, 'v%v', 'seg_%04d.ts'),
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', rs.map((_, i) => (meta.hasAudio ? `v:${i},a:${i}` : `v:${i}`)).join(' '),
    '-progress', 'pipe:1',
    path.join(out, 'v%v', 'index.m3u8'),
  );
  return args;
}

/** Progress from ffmpeg's -progress output, saved as a percentage. */
function progress(videoId, duration) {
  let last = 0;
  return (chunk) => {
    const m = chunk.match(/out_time_us=(\d+)/g);
    if (!m || !duration) return;
    const sec = Number(m[m.length - 1].split('=')[1]) / 1e6;
    const pct = Math.min(99, (sec / duration) * 100);
    if (pct - last >= 1) {
      last = pct;
      db.prepare('UPDATE videos SET progress = ? WHERE id = ?').run(Math.round(pct), videoId);
    }
  };
}

const makeThumb = (src, dest, at) => ffThumb(config.ffmpeg, src, dest, { at: Math.max(0, at), maxWidth: 1280 });

async function transcode(video) {
  const dir = videoDir(video.id);
  let src = path.join(dir, video.source);
  let meta = await probe(src);

  // Music: tags fill "Music in this video", and audio-only uploads get a picture to go with the sound.
  const tg = meta.tags;
  const artist = tg.artist || tg.album_artist || tg.albumartist || '';
  if ((tg.title && artist) && !db.prepare('SELECT 1 FROM video_music WHERE video_id = ?').get(video.id)) {
    db.prepare(`INSERT INTO video_music (video_id, position, title, artist, album, year, source) VALUES (?,0,?,?,?,?, 'tags')`)
      .run(video.id, tg.title.slice(0, 200), artist.slice(0, 200), (tg.album || '').slice(0, 200), String(tg.date || tg.year || '').slice(0, 4));
  }
  if (!meta.hasVideo) {
    const rendered = path.join(dir, 'source-video.mp4');
    if (meta.cover !== null && !video.thumb) {
      await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', `0:${meta.cover}`, '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", path.join(dir, 'thumb.jpg')]).catch(() => {});
    }
    await audioToVideo(src, rendered, meta);
    db.prepare(`UPDATE videos SET category = 'Music' WHERE id = ? AND category = 'Entertainment'`).run(video.id);
    if (tg.title && artist) db.prepare('UPDATE videos SET title = ? WHERE id = ? AND title = ?').run(`${artist} - ${tg.title}`.slice(0, 100), video.id, path.parse(video.source).name);
    const subtitles = meta.subtitles;
    src = rendered;
    meta = { ...(await probe(rendered)), subtitles };
  }

  // Subtitles carried inside the file (MKV / MP4) become selectable captions.
  for (const old of db.prepare(`SELECT id FROM video_subtitles WHERE video_id = ? AND source = 'embedded'`).all(video.id)) {
    fs.rmSync(subtitlePath(video.id, old.id), { force: true });
  }
  db.prepare(`DELETE FROM video_subtitles WHERE video_id = ? AND source = 'embedded'`).run(video.id);
  for (const st of meta.subtitles) {
    const id = crypto.randomBytes(6).toString('base64url');
    try {
      fs.mkdirSync(path.join(dir, 'subs'), { recursive: true });
      await run(config.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', path.join(dir, video.source), '-map', `0:s:${st.n}`, '-f', 'webvtt', subtitlePath(video.id, id)]);
      const lang = iso2[st.lang] || (st.lang === 'und' ? 'und' : st.lang);
      db.prepare(`INSERT INTO video_subtitles (id, video_id, lang, label, source, created_at) VALUES (?,?,?,?, 'embedded', ?)`)
        .run(id, video.id, lang, st.title || (lang === 'und' ? `Subtitles ${st.i + 1}` : languageName(lang)), now());
    } catch (e) { console.warn(`[transcode] ${video.id}: subtitle track ${st.n} skipped (${e.message})`); }
  }

  const current = db.prepare('SELECT is_short FROM videos WHERE id = ?').get(video.id)?.is_short ?? video.is_short;
  const isShort = current === -1 /* auto */ ? (meta.height > meta.width && meta.duration <= config.shortsMaxSeconds ? 1 : 0) : current;
  db.prepare('UPDATE videos SET duration = ?, width = ?, height = ?, is_short = ? WHERE id = ?')
    .run(meta.duration, meta.width, meta.height, isShort, video.id);

  if (!video.thumb) {
    if (!fs.existsSync(path.join(dir, 'thumb.jpg'))) await makeThumb(src, path.join(dir, 'thumb.jpg'), Math.min(meta.duration * 0.25, 30));
    db.prepare('UPDATE videos SET thumb = ? WHERE id = ?').run(`/media/videos/${video.id}/thumb.jpg?v=${now()}`, video.id);
  }

  const out = path.join(dir, 'hls');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const rs = renditionsFor(meta.width, meta.height);
  const profile = await videoProfile();
  const encode = (p) => {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    return run(config.ffmpeg, hlsArgs(src, out, meta, rs, p), { onStdout: progress(video.id, meta.duration) });
  };
  try {
    await encode(profile);
  } catch (e) {
    if (!profile.gpu) throw e;
    if (profile.hwDecode) {
      // Some formats can't be decoded by the GPU (e.g. 10-bit or unusual codecs): keep GPU encoding, decode on the CPU.
      try { await encode({ ...profile, hwDecode: false }); return finish(video, dir); } catch { /* fall through to the CPU */ }
    }
    // A GPU can refuse some inputs (odd sizes, 10-bit, too many encode sessions); the CPU always manages.
    console.warn(`[transcode] ${video.id}: ${profile.label} failed (${e.message.slice(0, 200)}); retrying on the CPU`);
    db.prepare('UPDATE videos SET progress = 0 WHERE id = ?').run(video.id);
    await encode(CPU);
  }

  finish(video, dir);
}

function finish(video, dir) {
  db.prepare(`UPDATE videos SET status = 'ready', progress = 100, error = NULL, published_at = COALESCE(published_at, ?) WHERE id = ?`)
    .run(now(), video.id);
  fs.rm(path.join(dir, 'source-video.mp4'), { force: true }, () => {});
  announceVideo(video.id);
  queueRecognition(video.id); // in the background: fills in "Music in this video"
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
