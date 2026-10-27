import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { config, MEDIA_DIR } from './config.js';
import { session, authRouter, ageBlock } from './auth.js';
import { api } from './api.js';
import { extras } from './extras.js';
import { admin } from './admin.js';
import { internal } from './internal.js';
import { db } from './db.js';
import { resumePending } from './media.js';
import { backfillScans } from './nsfw.js';
import { enhancedAllowed, canView, canWatchLive } from './api.js';
import { warmUp } from './hwaccel.js';
import { startLiveServer } from './live.js';
import { listen } from '../../../shared/listen.js'; // http and https on the same port

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', true);
app.use(cookieParser());
app.use(express.json({ limit: '256kb' }));

// Every /media request is checked on its canonical path, and express.static then serves exactly that path: otherwise
// "//videos/…", "/./videos/…" or "%2e" spellings would reach the files without passing the checks below.
const mediaInfo = db.prepare(`SELECT v.*, c.status AS ch_status, c.user_id FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = ?`);
const liveInfo = db.prepare('SELECT s.visibility, c.user_id AS ch_user FROM live_streams s JOIN channels c ON c.id = s.channel_id WHERE s.id = ?');
app.use('/media', session, (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
  let p;
  try { p = decodeURIComponent(req.path); } catch { return res.status(400).end(); }
  if (p.includes('\\') || p.includes('\0')) return res.status(400).end();
  p = path.posix.normalize(`/${p}`).replace(/\/{2,}/g, '/');
  if (p.split('/').includes('..')) return res.status(400).end();
  // Original uploads, temp files and raw recordings are never served.
  if (/\/source(\.[^/]*)?$/.test(p) || /^\/(tmp|recordings)(\/|$)/.test(p)) return res.status(404).end();
  req.url = encodeURI(p) + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
  // Private live streams (started from SoraLab) play only for their owner and staff.
  const lm = /^\/live\/([^/]+)\//.exec(p);
  if (lm) {
    const s = liveInfo.get(lm[1]);
    if (s && s.visibility !== 'public') res.set('Cache-Control', 'private, no-store');
    return s && !canWatchLive(req, s) ? res.status(404).end() : next();
  }
  const m = /^\/videos\/([^/]+)(\/.*)?$/.exec(p);
  if (!m) return next();
  const v = mediaInfo.get(m[1]);
  if (!v) return next();
  const rest = m[2] || '/';
  // Videos an admin took down, and everything on a suspended channel, stop playing even from a saved link.
  if (v.status === 'removed' || v.ch_status === 'suspended') return res.status(404).end();
  const owner = req.user?.id === v.user_id;
  // Private and members-only videos: the same rules as the video page (owner and staff always).
  const ok = canView(req, { ...v, ch_user: v.user_id });
  if (!owner && ok !== true) {
    res.set('Cache-Control', 'no-store');
    // Age-restricted: everyone gets the blurred thumbnail; playlists, segments, subtitles and the real thumbnail only for
    // viewers verified 18+.
    if (v.age_restricted && ok === false && rest === '/thumb-blur.jpg' && v.visibility !== 'private') return next();
    // Members-only videos are listed with their thumbnail; only the video itself is for members.
    if (ok === 'members' && !v.age_restricted && /^\/thumb(-custom)?\.jpg$/.test(rest)) return next();
    if ((v.age_restricted || v.nsfw_pending) && ageBlock(req.user)) return res.status(403).json({ error: 'age_restricted', message: 'This video is age-restricted. Sign in with an account aged 18 or over.' });
    return res.status(404).end();
  }
  // Restricted or non-public media is never kept by a shared proxy or CDN.
  if (v.age_restricted || v.nsfw_pending || v.visibility !== 'public') res.set('Cache-Control', 'private, no-store');
  if (/^\/hls\/e\d+\//.test(rest) && !enhancedAllowed(req.user)) return res.status(403).end();
  next();
});
// Media: HLS playlists/segments, thumbnails, channel art.
app.use('/media', express.static(MEDIA_DIR, {
  fallthrough: false,
  setHeaders(res, file) {
    if (file.endsWith('.m3u8')) {
      res.set('Content-Type', 'application/vnd.apple.mpegurl');
      if (!res.get('Cache-Control')) res.set('Cache-Control', file.includes(`${path.sep}live${path.sep}`) ? 'no-cache' : 'public, max-age=60');
    } else if (file.endsWith('.ts')) {
      res.set('Content-Type', 'video/mp2t');
      if (!res.get('Cache-Control')) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (file.includes(`${path.sep}live${path.sep}`)) {
      res.set('Cache-Control', 'no-cache');
    }
  },
}));

// Other suite apps (SoraLab publishing videos); request bodies are files, streamed straight to disk.
app.use('/internal', internal);
app.use(session);
app.use(authRouter);
app.use('/api/admin', admin);
app.use('/api', extras);
app.use('/api', api);
app.use('/api', (err, req, res, next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: err.code, message: 'That file is too large.' });
  console.error(err);
  res.status(500).json({ error: 'server_error', message: err.message });
});

// Built web app (npm run build in tsunami/web), with client-side routing fallback.
if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
  app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/|media\/|auth\/).*/, (req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
} else {
  app.get('/', (req, res) => res.type('text').send('Tsunami API is running. Build the web app (npm run build) or run the Vite dev server.'));
}

listen(app, config.port, config.host, () => {
  console.log(`[tsunami] ${config.publicUrl} (listening ${config.host}:${config.port}) — accounts: ${config.accountsUrl}`);
  warmUp(); // find the GPU encoder now, so the first upload doesn't wait for the test
  resumePending();
  setTimeout(backfillScans, 20e3).unref(); // 18+ check for videos uploaded before it existed, once things settle
  startLiveServer();
});
