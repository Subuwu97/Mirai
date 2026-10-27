import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { session, authRouter } from './auth.js';
import { api } from './api.js';
import { internal } from './internal.js';
import { startSmtp } from './smtp.js';
import { startOutbound } from './outbound.js';
import { startImap } from './imap.js';
import { db, now } from './db.js';
import { notify } from './store.js';
import { listen } from '../../../shared/listen.js'; // http and https on the same port

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', true);
app.use(cookieParser());
app.use(express.json({ limit: '5mb' }));
app.use('/internal', internal);
app.use(session);
app.use(authRouter);
app.use('/api', api);

if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
  app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/|auth\/|internal\/).*/, (req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
} else {
  app.get('/', (req, res) => res.type('text').send('Mirai Mail API is running. Build the web app (npm run build in mail/web).'));
}

listen(app, config.port, config.host, () => {
  console.log(`[mail] ${config.publicUrl} — @${config.domain} — accounts: ${config.accountsUrl}`);
  startSmtp();
  startImap();
  startOutbound();
  // Snoozed conversations come back to the top of the inbox when their time is up.
  setInterval(() => {
    const due = db.prepare(`SELECT DISTINCT owner FROM messages WHERE folder = 'snoozed' AND snoozed_until <= ?`).all(now());
    for (const { owner } of due) {
      db.prepare(`UPDATE messages SET folder = 'inbox', snoozed_until = NULL, bumped_at = ?, unread = 1 WHERE owner = ? AND folder = 'snoozed' AND snoozed_until <= ?`).run(now(), owner, now());
      notify(owner, 'new', { from: 'Snoozed', subject: 'A snoozed conversation is back in your inbox' });
    }
  }, 30e3).unref();
});
