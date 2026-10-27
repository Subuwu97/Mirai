// One process, two web apps, one CalDAV/CardDAV server:
//   Mirai Calendar (PORT, default 4500)          — web app + /dav/ (CalDAV and CardDAV)
//   Mirai Contacts (CONTACTS_PORT, default 4600) — web app + /dav/ (same server, for phones set up from either address)
import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import './db.js';
import { makeAuth } from './auth.js';
import { api } from './api.js';
import { dav, wellKnown } from './dav.js';
import { internal } from './internal.js';
import { notifier, startReminders } from './notify.js';
import { listen } from '../../../shared/listen.js'; // http and https on the same port

function makeApp(client, label, { withInternal } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.use(cookieParser());
  // DAV clients send raw iCalendar/vCard/XML bodies, so /dav comes before any body parser.
  app.all(['/.well-known/caldav', '/.well-known/carddav'], wellKnown);
  app.use('/dav', dav);
  if (withInternal) app.use('/internal', internal);
  // Some clients PROPFIND the server root before trying /.well-known.
  app.use((req, res, next) => (req.method === 'PROPFIND' && req.path === '/' ? res.redirect(301, '/dav/') : next()));
  app.use(express.json({ limit: '2mb' }));
  const auth = makeAuth(client);
  app.use(auth.session);
  app.use(auth.router);
  app.use('/api', (req, res, next) => { req.appId = client.clientId; next(); });
  notifier.routes(app, { subOf: (req) => req.user?.sub, appOf: (req) => req.appId, prefix: '/api' });
  app.use('/api', api);
  if (fs.existsSync(path.join(client.webDist, 'index.html'))) {
    app.use(express.static(client.webDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|auth\/|dav\/|internal\/).*/, (req, res) => res.sendFile(path.join(client.webDist, 'index.html')));
  } else {
    app.get('/', (req, res) => res.type('text').send(`${label} API is running. Build the web app (npm run build).`));
  }
  listen(app, client.port, config.host, () => console.log(`[${client.clientId}] ${label} on ${client.publicUrl} (CalDAV/CardDAV ${client.publicUrl}/dav/)`));
}

makeApp(config.calendar, `${config.brand} Calendar`, { withInternal: true });
makeApp(config.contacts, `${config.brand} Contacts`);
startReminders();
