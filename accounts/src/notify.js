// Notifications hub for the whole suite. Apps report events here (server to server, with their client
// credentials); the account keeps one list per person, shown under the bell in every app, and sends
// browser push notifications (Web Push with VAPID keys) to every device the person turned them on for.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import webpush from 'web-push';
import { config } from './config.js';
import { db } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app        TEXT NOT NULL,                 -- client id of the app that sent it
  kind       TEXT NOT NULL DEFAULT '',      -- e.g. new_video, comment_reply, file_shared, reminder
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  url        TEXT,                          -- opened on click
  icon       TEXT,                          -- small picture (sender's avatar, channel art)
  image      TEXT,                          -- large picture (video thumbnail)
  tag        TEXT,                          -- same tag replaces an earlier unread one (e.g. "3 new comments")
  created_at INTEGER NOT NULL,
  read_at    INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  app        TEXT NOT NULL,                 -- which app's page turned it on (its service worker shows them)
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_ok    INTEGER
);
CREATE INDEX IF NOT EXISTS push_user ON push_subscriptions(user_id);

-- Per app: show push notifications or not (they always go to the bell list).
CREATE TABLE IF NOT EXISTS notify_prefs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app     TEXT NOT NULL,
  push    INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, app)
);
`);

// VAPID keys identify this server to the browsers' push services. Generated once, kept with the signing key.
const vapidFile = path.join(config.dataDir, 'vapid.json');
if (!fs.existsSync(vapidFile)) fs.writeFileSync(vapidFile, JSON.stringify(webpush.generateVAPIDKeys(), null, 1), { mode: 0o600 });
const vapid = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
webpush.setVapidDetails(`mailto:postmaster@${config.emailDomain}`, vapid.publicKey, vapid.privateKey);
export const vapidPublicKey = vapid.publicKey;

const now = () => Date.now();
const clean = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const httpUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u.slice(0, 1000) : null);

const q = {
  user: db.prepare('SELECT id FROM users WHERE id = ?'),
  insert: db.prepare('INSERT INTO notifications (user_id, app, kind, title, body, url, icon, image, tag, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)'),
  replaceTagged: db.prepare('DELETE FROM notifications WHERE user_id = ? AND app = ? AND tag = ? AND read_at IS NULL'),
  subs: db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?'),
  pref: db.prepare('SELECT push FROM notify_prefs WHERE user_id = ? AND app = ?'),
  unread: db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL'),
};

const out = (n) => ({ id: n.id, app: n.app, kind: n.kind, title: n.title, body: n.body, url: n.url, icon: n.icon, image: n.image, created_at: n.created_at, read: !!n.read_at });

/** Stores a notification for a user and pushes it to their devices. Returns the new id, or null for unknown users. */
export function notifyUser(userId, app, n) {
  if (!q.user.get(userId)) return null;
  const title = clean(n.title, 200);
  if (!title) return null;
  const tag = n.tag ? clean(n.tag, 120) : null;
  if (tag) q.replaceTagged.run(userId, app, tag);
  const id = q.insert.run(userId, app, clean(n.kind, 40), title, clean(n.body, 500), httpUrl(n.url), httpUrl(n.icon), httpUrl(n.image), tag, now()).lastInsertRowid;
  if (q.pref.get(userId, app)?.push !== 0) push(userId, { id, app, title, body: clean(n.body, 500), url: httpUrl(n.url), icon: httpUrl(n.icon), image: httpUrl(n.image), tag: `${app}:${tag || id}`, unread: q.unread.get(userId).n });
  return id;
}

/** Web Push to every subscribed device. Subscriptions the push service says are gone are removed. */
async function push(userId, payload) {
  const body = JSON.stringify(payload);
  for (const s of q.subs.all(userId)) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 24 * 3600, urgency: 'normal' });
      db.prepare('UPDATE push_subscriptions SET last_ok = ? WHERE endpoint = ?').run(now(), s.endpoint);
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(s.endpoint);
      else console.warn(`[push] ${new URL(s.endpoint).host}: ${e.statusCode || ''} ${e.message}`);
    }
  }
}

// Keep 90 days.
setInterval(() => db.prepare('DELETE FROM notifications WHERE created_at < ?').run(now() - 90 * 864e5), 6 * 3600e3).unref();

/**
 * Internal API used by the app servers (HTTP Basic with their client id/secret; see shared/notify.js).
 * Users are identified by `sub` (the id in their ID tokens).
 */
export function registerNotifications(app, internalClient) {
  const guard = (req, res, next) => {
    const c = internalClient(req);
    if (!c) return res.status(401).json({ error: 'invalid_client' });
    req.client = c;
    next();
  };
  const subOf = (req) => String(req.body?.sub ?? req.query.sub ?? '');

  app.post('/api/internal/notify', guard, (req, res) => {
    const subs = Array.isArray(req.body.subs) ? req.body.subs.slice(0, 5000) : [req.body.sub];
    const n = req.body.notification || req.body;
    const appId = clean(req.body.app, 40) || req.client.id; // Cloud also reports for Photos, Calendar for Contacts
    let sent = 0;
    for (const s of subs) if (s != null && notifyUser(String(s), appId, n)) sent++;
    res.json({ ok: true, sent });
  });

  app.get('/api/internal/notifications', guard, (req, res) => {
    const sub = subOf(req);
    const limit = Math.min(100, Number(req.query.limit) || 30);
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    const rows = db.prepare('SELECT * FROM notifications WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(sub, before, limit);
    res.json({ items: rows.map(out), unread: q.unread.get(sub).n, next: rows.length === limit ? rows.at(-1).id : null });
  });

  app.get('/api/internal/notifications/count', guard, (req, res) => res.json({ unread: q.unread.get(subOf(req)).n }));

  app.post('/api/internal/notifications/read', guard, (req, res) => {
    const sub = subOf(req);
    if (req.body.all) db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), sub);
    else for (const id of (req.body.ids || []).slice(0, 500)) db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').run(now(), Number(id), sub);
    res.json({ unread: q.unread.get(sub).n });
  });

  app.post('/api/internal/notifications/delete', guard, (req, res) => {
    const sub = subOf(req);
    if (req.body.all) db.prepare('DELETE FROM notifications WHERE user_id = ?').run(sub);
    else for (const id of (req.body.ids || []).slice(0, 500)) db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(Number(id), sub);
    res.json({ unread: q.unread.get(sub).n });
  });

  app.get('/api/internal/push/key', guard, (req, res) => res.json({ key: vapidPublicKey }));

  app.post('/api/internal/push/subscribe', guard, (req, res) => {
    const sub = subOf(req);
    const s = req.body.subscription || {};
    if (!q.user.get(sub) || !httpUrl(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: 'bad_subscription' });
    db.prepare(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, app, user_agent, created_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, app = excluded.app, user_agent = excluded.user_agent`)
      .run(s.endpoint, sub, clean(s.keys.p256dh, 200), clean(s.keys.auth, 100), clean(req.body.app, 40) || req.client.id, clean(req.body.user_agent, 300), now());
    res.json({ ok: true });
  });

  app.post('/api/internal/push/unsubscribe', guard, (req, res) => {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String(req.body.endpoint || ''), subOf(req));
    res.json({ ok: true });
  });

  /** Sends a test notification to the user's devices. */
  app.post('/api/internal/push/test', guard, (req, res) => {
    const id = notifyUser(subOf(req), clean(req.body.app, 40) || req.client.id, { kind: 'test', title: 'Notifications are on', body: 'This is how notifications from this app will look.', url: httpUrl(req.body.url) });
    res.json({ ok: !!id });
  });

  app.get('/api/internal/notify-prefs', guard, (req, res) => {
    const sub = subOf(req);
    const prefs = Object.fromEntries(db.prepare('SELECT app, push FROM notify_prefs WHERE user_id = ?').all(sub).map((r) => [r.app, !!r.push]));
    res.json({ prefs, devices: q.subs.all(sub).map((s) => ({ app: s.app, user_agent: s.user_agent, created_at: s.created_at, endpoint_hash: crypto.createHash('sha256').update(s.endpoint).digest('hex').slice(0, 12) })) });
  });

  app.put('/api/internal/notify-prefs', guard, (req, res) => {
    const sub = subOf(req);
    if (!q.user.get(sub)) return res.status(404).end();
    for (const [a, v] of Object.entries(req.body.prefs || {}).slice(0, 20)) {
      db.prepare('INSERT INTO notify_prefs (user_id, app, push) VALUES (?,?,?) ON CONFLICT(user_id, app) DO UPDATE SET push = excluded.push').run(sub, clean(a, 40), v ? 1 : 0);
    }
    res.json({ ok: true });
  });
}
