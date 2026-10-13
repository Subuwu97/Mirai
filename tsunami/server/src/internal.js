// Server-to-server API for the rest of the suite: SoraLab publishes finished videos here.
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
