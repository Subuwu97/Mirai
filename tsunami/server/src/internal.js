// Server-to-server API for the rest of the suite: SoraLab publishes finished videos here, and goes live (Sora Ningyō).
// Callers sign a short-lived JWT with SUITE_SECRET naming the person (audience "tsunami"), like Cloud's internal API.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { jwtVerify } from 'jose';
import { config } from './config.js';
import { db, now, newId } from './db.js';
import { userForSuite, activeChannel } from './auth.js';
import { enqueue, videoDir } from './media.js';
import { prepareStream, cancelPrepared, liveStreamOf, endStream, viewerCount } from './live.js';

export const internal = express.Router();
const key = new TextEncoder().encode(config.suiteSecret || 'unset');

internal.use(async (req, res, next) => {
  const h = req.get('authorization') || '';
  if (!config.suiteSecret || !h.startsWith('Bearer ')) return res.status(401).json({ error: 'unauthorized' });
  try {
    const { payload } = await jwtVerify(h.slice(7), key, { audience: 'tsunami', maxTokenAge: '15m' });
    if (!payload.sub) throw new Error('missing sub');
    req.user = userForSuite({ sub: payload.sub, name: payload.name, email: payload.email, picture: payload.picture, preferred_username: payload.username });
    req.channel = activeChannel(req.user);
    req.caller = String(payload.iss || 'app');
    next();
  } catch { res.status(401).json({ error: 'unauthorized' }); }
});

const clean = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);

/** PUT /internal/videos?title=&description=&visibility=&name= — the body is the video (or music) file. Starts processing like an upload. */
internal.put('/videos', async (req, res) => {
  if (!req.channel) return res.status(403).json({ error: 'no_channel', message: 'No Tsunami channel for this account.' });
  if (req.channel.status === 'suspended') return res.status(403).json({ error: 'suspended', message: 'This Tsunami channel is suspended.' });
  const max = config.maxUploadMb * 1024 * 1024;
  if (Number(req.get('content-length') || 0) > max) return res.status(413).json({ error: 'too_large', message: `Videos can be up to ${config.maxUploadMb} MB on Tsunami.` });
  const id = newId();
  const dir = videoDir(id);
  const name = clean(req.query.name, 200) || 'video.mp4';
  const source = 'source' + (path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.mp4');
  fs.mkdirSync(dir, { recursive: true });
  try {
    let n = 0;
    const limit = new Transform({ transform(chunk, _e, cb) { n += chunk.length; cb(n > max ? Object.assign(new Error('too large'), { status: 413 }) : null, chunk); } });
    await pipeline(req, limit, fs.createWriteStream(path.join(dir, source)));
    if (!n) throw Object.assign(new Error('Empty file.'), { status: 400 });
    const title = clean(req.query.title, 100) || path.parse(name).name.slice(0, 100) || 'Untitled';
    const visibility = ['public', 'unlisted', 'private'].includes(req.query.visibility) ? req.query.visibility : 'private';
    db.prepare(`INSERT INTO videos (id, channel_id, title, description, category, visibility, is_short, status, source, created_at)
      VALUES (?,?,?,?,?,?,?, 'processing', ?, ?)`).run(id, req.channel.id, title, clean(req.query.description, 5000), 'Entertainment', visibility, -1, source, now());
    enqueue(id);
    res.status(201).json({ id, status: 'processing', title, url: `${config.publicUrl}/watch?v=${id}`, studio_url: `${config.publicUrl}/studio` });
  } catch (e) {
    fs.rm(dir, { recursive: true, force: true }, () => {});
    res.status(e.status || 500).json({ error: 'upload_failed', message: e.status ? e.message : 'Couldn’t receive the video.' });
  }
});

// ---------------------------------------------------------------- live (SoraLab's "Go live on Tsunami")
// The app asks for a one-time stream key and pushes RTMP to it, so the stream goes through the same ingest, checks,
// HLS packaging, chat and recording as one from OBS (live.js). The channel's own OBS key is never handed out.

const ownedChannels = db.prepare('SELECT * FROM channels WHERE user_id = ? ORDER BY is_primary DESC, created_at');
const streamRow = db.prepare('SELECT * FROM live_streams WHERE id = ?');
const watchUrl = (id) => `${config.publicUrl}/live/${id}`;
const streamOut = (s) => s && ({ id: s.id, title: s.title, status: s.status, started_at: s.started_at, ended_at: s.ended_at,
  visibility: s.visibility, chat: !!s.chat, viewers: viewerCount(s.id), peak_viewers: s.peak_viewers, url: watchUrl(s.id), channel_id: s.channel_id });
/** Why a channel can't go live right now (plain language), or null. */
function liveBlock(c) {
  if (!config.liveEnabled) return 'Live streaming is turned off on this Tsunami server.';
  if (c.status === 'suspended') return `This channel is suspended${c.status_reason ? `: ${c.status_reason}` : ''}.`;
  if (liveStreamOf(c.id)) return 'This channel is live already.';
  return null;
}

/** GET /internal/live — the person's channels, whether each can go live, and what's live now. */
internal.get('/live', (req, res) => {
  const channels = ownedChannels.all(req.user.id).map((c) => {
    const live = liveStreamOf(c.id);
    return { id: c.id, handle: c.handle, name: c.name, primary: !!c.is_primary, status: c.status, members_chat: !!c.members_chat,
      can_go_live: !liveBlock(c), reason: liveBlock(c), live: live ? streamOut(streamRow.get(live)) : null };
  });
  const current = channels.find((c) => c.live)?.live || null;
  res.json({ enabled: config.liveEnabled, channels, current });
});

/** POST /internal/live/start { channel_id, title, description?, visibility, members_only?, chat? } → where to push RTMP. */
internal.post('/live/start', (req, res) => {
  const b = req.body || {};
  const c = ownedChannels.all(req.user.id).find((x) => x.id === b.channel_id) || (!b.channel_id && req.channel);
  if (!c) return res.status(403).json({ error: 'no_channel', message: b.channel_id ? 'That isn’t one of your Tsunami channels.' : 'No Tsunami channel for this account.' });
  const why = liveBlock(c);
  if (why) return res.status(!config.liveEnabled ? 503 : c.status === 'suspended' ? 403 : 409).json({ error: !config.liveEnabled ? 'live_off' : c.status === 'suspended' ? 'suspended' : 'already_live', message: why });
  const title = clean(b.title, 100) || c.live_title || `${c.name} live`;
  const visibility = ['public', 'unlisted', 'private'].includes(b.visibility) ? b.visibility : 'public';
  const { key, expires_at } = prepareStream(c, {
    title, description: clean(b.description, 5000), visibility, chat: b.chat !== false,
    members_chat: b.members_only == null ? null : !!b.members_only, origin: req.caller,
  });
  res.status(201).json({ rtmp_url: config.rtmpPublicUrl, rtmp_port: config.rtmpPort, stream_key: key, expires_at,
    channel: { id: c.id, handle: c.handle, name: c.name }, channel_url: `${config.publicUrl}/@${c.handle}` });
});

/**
 * POST /internal/live/stop { channel_id?, any? } — ends the person's live stream that this app started (the recording
 * still becomes a video). any: true also ends one from OBS.
 */
internal.post('/live/stop', (req, res) => {
  const b = req.body || {};
  const ended = [];
  for (const c of ownedChannels.all(req.user.id)) {
    if (b.channel_id && c.id !== b.channel_id) continue;
    cancelPrepared(c.id);
    const live = liveStreamOf(c.id);
    if (live && (b.any === true || streamRow.get(live).origin === req.caller)) { endStream(live); ended.push(live); }
  }
  res.json({ ended });
});
