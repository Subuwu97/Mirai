// Live streaming: RTMP ingest (OBS etc.) -> HLS for viewers, live chat over Server-Sent Events,
// and automatic conversion of finished streams into regular videos ("past live streams").
import NodeMediaServer from 'node-media-server';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config, MEDIA_DIR } from './config.js';
import { db, now, newId } from './db.js';
import { enqueue, videoDir } from './media.js';
import { announceLive } from './notify.js';
import { videoProfile, encoderArgs, inputArgs } from './hwaccel.js';

let liveProfile = null;
if (config.liveTranscode) videoProfile().then((p) => { liveProfile = p; }).catch(() => {});

const running = new Map();   // streamKey -> { streamId, proc, sessionId }
// One-time stream keys for streams started by another suite app (SoraLab's "Go live", see internal.js): the app gets a
// key for this stream only, with its own title and options, so the channel's own OBS key never leaves Tsunami.
const pending = new Map();   // one-time key -> { channelId, title, description, visibility, chat, members_chat, origin, expires }
const PENDING_MS = 2 * 60e3; // the app must start publishing within this time
const liveNow = db.prepare(`SELECT id FROM live_streams WHERE channel_id = ? AND status = 'live'`);
let nms = null;
const watchers = new Map();  // streamId -> Set<res>

export const liveDir = (id) => path.join(MEDIA_DIR, 'live', id);
const recordingFile = (id) => path.join(MEDIA_DIR, 'recordings', `${id}.mkv`);

// ---------------------------------------------------------------- SSE: chat + viewer counts
export function viewerCount(streamId) {
  return watchers.get(streamId)?.size || 0;
}

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function broadcast(streamId, event, data) {
  for (const res of watchers.get(streamId) || []) send(res, event, data);
}

export function addWatcher(streamId, req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  if (!watchers.has(streamId)) watchers.set(streamId, new Set());
  const set = watchers.get(streamId);
  set.add(res);
  const n = set.size;
  db.prepare('UPDATE live_streams SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?').run(n, streamId);
  broadcast(streamId, 'viewers', { count: n });
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    set.delete(res);
    broadcast(streamId, 'viewers', { count: set.size });
  });
}

// ---------------------------------------------------------------- RTMP ingest
function startPackager(key, channel, sessionId, opts = null) {
  const t = now();
  const streamId = newId();
  const title = opts?.title || channel.live_title || `${channel.name} live`;
  const visibility = opts?.visibility || 'public';
  db.prepare(`INSERT INTO live_streams (id, channel_id, title, description, category, status, started_at, visibility, chat, members_chat, origin)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(streamId, channel.id, title, opts ? opts.description : channel.live_description, channel.live_category, 'live', t,
      visibility, opts?.chat === false ? 0 : 1, opts?.members_chat == null ? null : opts.members_chat ? 1 : 0, opts?.origin || null);

  const dir = liveDir(streamId);
  fs.mkdirSync(dir, { recursive: true });
  const input = `rtmp://127.0.0.1:${config.rtmpPort}/live/${key}`;
  // Re-encoding (LIVE_TRANSCODE=true) uses the same GPU as uploads when there is one.
  const hw = config.liveTranscode ? liveProfile : null;
  const codec = hw
    ? [...encoderArgs(hw), ...(hw.id === 'cpu' ? ['-tune', 'zerolatency'] : []), ...(hw.tail ? ['-vf', hw.tail.slice(1)] : []),
      '-b:v', '4500k', '-maxrate', '4500k', '-bufsize', '9000k', '-g', '60', '-c:a', 'aac', '-b:a', '160k']
    : ['-c', 'copy'];
  const args = ['-hide_banner', '-loglevel', 'error', ...(hw ? inputArgs(hw, { hwDecode: false }) : []), '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?', ...codec,
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '10',
    '-hls_flags', 'delete_segments+independent_segments+program_date_time',
    '-hls_segment_filename', path.join(dir, 'seg_%05d.ts'), path.join(dir, 'index.m3u8')];
  // Rolling thumbnail for "live now" cards (one frame every 20s).
  args.push('-map', '0:v:0', '-vf', 'fps=1/20,scale=640:-2', '-q:v', '5', '-update', '1', '-f', 'image2', path.join(dir, 'thumb.jpg'));
  if (config.liveRecord) args.push('-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-f', 'matroska', recordingFile(streamId));

  // stdin is kept open so we can ask ffmpeg to stop cleanly with "q" (signals don't work the same on Windows).
  const proc = spawn(config.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  proc.stdin.on('error', () => {});
  proc.stderr.on('data', (d) => process.stderr.write(`[live ${streamId}] ${d}`));
  proc.on('close', () => finishStream(streamId));
  running.set(key, { streamId, proc, sessionId });
  console.log(`[live] ${channel.handle} went live -> stream ${streamId}${opts?.origin ? ` (from ${opts.origin})` : ''}`);
  // Unlisted and private streams aren't announced to subscribers.
  if (visibility === 'public') announceLive(channel.id, streamId, title);
}

function finishStream(streamId) {
  const s = db.prepare('SELECT * FROM live_streams WHERE id = ?').get(streamId);
  if (!s || s.status === 'ended') return;
  const t = now();
  db.prepare(`UPDATE live_streams SET status = 'ended', ended_at = ? WHERE id = ?`).run(t, streamId);
  for (const [k, v] of running) if (v.streamId === streamId) running.delete(k);
  console.log(`[live] stream ${streamId} ended`);

  // Turn the recording into a normal video so it shows up under "Live" on the channel.
  const rec = recordingFile(streamId);
  let vodId = null;
  if (fs.existsSync(rec) && fs.statSync(rec).size > 200_000) {
    vodId = newId();
    fs.mkdirSync(videoDir(vodId), { recursive: true });
    fs.renameSync(rec, path.join(videoDir(vodId), 'source.mkv'));
    db.prepare(`INSERT INTO videos (id, channel_id, title, description, category, visibility, is_short, status, source, live_stream_id, created_at, published_at)
      VALUES (?,?,?,?,?,?, 0, 'processing', 'source.mkv', ?, ?, ?)`)
      .run(vodId, s.channel_id, s.title, s.description, s.category, s.visibility || 'public', streamId, t, s.started_at);
    db.prepare('UPDATE live_streams SET vod_video_id = ? WHERE id = ?').run(vodId, streamId);
    enqueue(vodId);
  } else fs.rm(rec, { force: true }, () => {});

  broadcast(streamId, 'status', { status: 'ended', vod_video_id: vodId });
  setTimeout(() => fs.rm(liveDir(streamId), { recursive: true, force: true }, () => {}), 2 * 60e3);
}

function stopFfmpeg(proc) {
  try { proc.stdin.write('q'); proc.stdin.end(); } catch { /* already gone */ }
  // Fallback if ffmpeg doesn't exit by itself (e.g. it is waiting on the network).
  setTimeout(() => { if (proc.exitCode === null) proc.kill(); }, 8000).unref();
}

/** Admin: end a live stream now (drops the encoder's connection; the recording still becomes a video). */
export function endStream(streamId) {
  for (const [, r] of running) {
    if (r.streamId !== streamId) continue;
    try { nms?.getSession(r.sessionId)?.reject(); } catch { /* already gone */ }
    stopFfmpeg(r.proc);
    return true;
  }
  finishStream(streamId); // not running here (e.g. stale after a crash)
  return false;
}

/** The live stream on a channel right now (id), or null. */
export const liveStreamOf = (channelId) => liveNow.get(channelId)?.id || null;

/**
 * A one-time stream key for a stream another suite app starts on `channel` (the caller checked who may stream).
 * Publishing to rtmp://…/live/<key> starts the stream with these options, through the same checks as OBS.
 */
export function prepareStream(channel, opts) {
  for (const [k, p] of pending) if (p.channelId === channel.id || p.expires < now()) pending.delete(k); // one waiting key per channel
  const key = 'tsl_' + newId(18);
  pending.set(key, { ...opts, channelId: channel.id, expires: now() + PENDING_MS });
  return { key, expires_at: now() + PENDING_MS };
}
/** Forgets the waiting one-time keys of a channel (the app gave up before publishing). */
export function cancelPrepared(channelId) {
  for (const [k, p] of pending) if (p.channelId === channelId) pending.delete(k);
}
/** Which channel (and options) a stream key publishes to: a channel's own key, or a one-time key that hasn't expired. */
function resolveKey(key) {
  const p = key && pending.get(key);
  if (p) {
    if (p.expires < now()) { pending.delete(key); return null; }
    const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(p.channelId);
    return channel ? { channel, opts: p } : null;
  }
  const channel = key && db.prepare('SELECT * FROM channels WHERE stream_key = ?').get(key);
  return channel ? { channel, opts: null } : null;
}

export function startLiveServer() {
  // Anything still marked live after a restart is over.
  for (const s of db.prepare(`SELECT id FROM live_streams WHERE status = 'live'`).all()) finishStream(s.id);
  if (!config.liveEnabled) return;

  nms = new NodeMediaServer({
    logType: 1,
    rtmp: { port: config.rtmpPort, chunk_size: 60000, gop_cache: true, ping: 30, ping_timeout: 60 },
  });

  nms.on('prePublish', (id, streamPath) => {
    const [, app, key] = streamPath.split('/');
    const channel = app === 'live' && resolveKey(key)?.channel;
    // One stream per channel at a time, whichever key it uses (OBS and a suite app can't both be live).
    if (!channel || channel.status === 'suspended' || running.has(key) || liveStreamOf(channel.id)) {
      console.log(`[live] rejected publish to ${app}/${key ? key.slice(0, 8) + '…' : ''}`);
      nms.getSession(id)?.reject();
    }
  });
  nms.on('postPublish', (id, streamPath) => {
    const key = streamPath.split('/')[2];
    const r = resolveKey(key);
    if (!r) return;
    pending.delete(key); // one-time keys are used up once publishing starts
    setTimeout(() => startPackager(key, r.channel, id, r.opts), 500);
  });
  nms.on('donePublish', (id, streamPath) => {
    const key = streamPath.split('/')[2];
    const r = running.get(key);
    if (r) stopFfmpeg(r.proc); // ffmpeg finalizes the recording, then finishStream runs on exit
  });
  // Only the local packager may pull the raw RTMP feed (it carries the stream key).
  nms.on('prePlay', (id) => {
    const s = nms.getSession(id);
    if (s && !s.isLocal) s.reject();
  });

  nms.run();
  console.log(`[live] RTMP ingest listening on :${config.rtmpPort} — OBS server: ${config.rtmpPublicUrl}`);
}
