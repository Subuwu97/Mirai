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
import { enhancedAllowed } from './api.js';
import { warmUp } from './hwaccel.js';
import { startLiveServer } from './live.js';

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', true);
app.use(cookieParser());
app.use(express.json({ limit: '256kb' }));

// Original uploads, temp files and raw recordings are never served.
app.use('/media', (req, res, next) => (/\/source\.[^/]*$|^\/(tmp|recordings)\//.test(req.path) ? res.status(404).end() : next()));
// Videos an admin took down, and everything on a suspended channel, stop playing even from a saved link.
const mediaInfo = db.prepare(`SELECT v.status, v.age_restricted, c.status AS ch_status, c.user_id FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = ?`);
// Age-restricted videos: playlists, segments, subtitles and thumbnails only for viewers verified 18+ (and the owner);
// everyone gets the blurred thumbnail. Enhanced-bitrate playlists follow the admin settings (off, or signed-in only).
app.use('/media/videos/:id', session, (req, res, next) => {
  const v = mediaInfo.get(req.params.id);
  if (!v) return next();
  if (v.status === 'removed' || v.ch_status === 'suspended') return res.status(404).end();
  if (v.age_restricted && !/^\/thumb-blur\.jpg$/.test(req.path) && ageBlock(req.user) && req.user?.id !== v.user_id) {
    res.set('Cache-Control', 'no-store');
    return res.status(403).json({ error: 'age_restricted', message: 'This video is age-restricted. Sign in with an account aged 18 or over.' });
  }
  if (v.age_restricted) res.set('Cache-Control', 'private, no-store'); // never cached by a shared proxy
  if (/^\/hls\/e\d+\//.test(req.path) && !enhancedAllowed(req.user)) return res.status(403).end();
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

app.listen(config.port, config.host, () => {
  console.log(`[tsunami] ${config.publicUrl} (listening ${config.host}:${config.port}) — accounts: ${config.accountsUrl}`);
  warmUp(); // find the GPU encoder now, so the first upload doesn't wait for the test
  resumePending();
  setTimeout(backfillScans, 20e3).unref(); // 18+ check for videos uploaded before it existed, once things settle
  startLiveServer();
});
