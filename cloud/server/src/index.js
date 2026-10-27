// One process, two web apps over the same storage:
//   Minami Cloud  (PORT, default 4300)        — files, sharing links, previews, WebDAV at /dav/
//   Mirai Photos  (PHOTOS_PORT, default 4400) — timeline, albums, people and places over My Drive/Photos
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import './db.js';
import { makeAuth } from './auth.js';
import { api, publicApi } from './api.js';
import { dav } from './dav.js';
import { internal } from './internal.js';
import { photosApi, sharedAlbumApi, startPhotos } from './photos.js';
import { notifier } from './notify.js';
import { listen } from '../../../shared/listen.js'; // http and https on the same port

function base() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.use(cookieParser());
  return app;
}

function serveWeb(app, dist, label) {
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|auth\/|dav\/|internal\/).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    app.get('/', (req, res) => res.type('text').send(`${label} API is running. Build the web app (npm run build).`));
  }
}

// ---------------------------------------------------------------- Minami Cloud

const cloud = base();
const cloudAuth = makeAuth(config.cloud);
// WebDAV and the internal API read raw request bodies, so they come before any body parser.
cloud.use('/dav', dav);
cloud.use('/internal', internal);
// Desktop clients that probe the server root for WebDAV are pointed at /dav/.
cloud.use((req, res, next) => (['PROPFIND', 'OPTIONS'].includes(req.method) && req.path === '/' && req.get('depth') !== undefined ? res.redirect(301, '/dav/') : next()));
// (Raw PUT uploads are streamed, never parsed — even a .json file.)
const jsonBody = (limit) => express.json({ limit, type: (req) => req.method !== 'PUT' && /json/.test(req.headers['content-type'] || '') });
cloud.use(jsonBody('1mb'));
cloud.use('/api/public', publicApi);
cloud.use(cloudAuth.session);
cloud.use(cloudAuth.router);
// The bell: notifications from every app, kept by Mirai Account.
notifier.routes(cloud, { subOf: (req) => req.user?.sub, appOf: () => 'cloud', prefix: '/api' });
cloud.use('/api', api);
serveWeb(cloud, config.cloud.webDist, config.cloudName);

listen(cloud, config.cloud.port, config.host, () => {
  console.log(`[cloud] ${config.cloudName} on ${config.cloud.publicUrl} (WebDAV ${config.cloud.publicUrl}/dav/) — accounts: ${config.accountsUrl}`);
});

// ---------------------------------------------------------------- Mirai Photos

if (config.photos.enabled) {
  const photos = base();
  const photosAuth = makeAuth(config.photos);
  photos.use(jsonBody('4mb'));
  photos.use('/api/shared', sharedAlbumApi);
  photos.use(photosAuth.session);
  photos.use(photosAuth.router);
  notifier.routes(photos, { subOf: (req) => req.user?.sub, appOf: () => 'photos', prefix: '/api' });
  photos.use('/api', photosApi);
  serveWeb(photos, config.photos.webDist, `${config.brand} Photos`);
  listen(photos, config.photos.port, config.host, () => {
    console.log(`[photos] ${config.brand} Photos on ${config.photos.publicUrl}`);
    startPhotos();
  });
}
