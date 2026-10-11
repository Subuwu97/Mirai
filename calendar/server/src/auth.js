// Sign-in with Mirai Account (OpenID Connect code flow + PKCE) — same pattern as Tsunami and Mail,
// parameterised so one process can serve both Mirai Calendar and Mirai Contacts with their own clients.
import express from 'express';
import crypto from 'node:crypto';
import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import { config } from './config.js';
import { db, now } from './db.js';
import { ensureUser } from './store.js';

const secret = new TextEncoder().encode(config.sessionSecret);
const suiteKey = new TextEncoder().encode(config.suiteSecret || crypto.randomBytes(32).toString('hex'));
const jwks = createRemoteJWKSet(new URL(`${config.accountsInternalUrl}/jwks.json`));

const sign = (payload, exp) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(exp).sign(secret);
const verify = async (t) => (await jwtVerify(t, secret)).payload;

export function makeAuth(client) {
  const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };
  const flowCookie = `${client.cookie}_oauth`;
  const redirectUri = `${client.publicUrl}/auth/callback`;
  const basic = () => 'Basic ' + Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`).toString('base64');

  async function tokenRequest(params) {
    const r = await fetch(`${config.accountsInternalUrl}/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic() }, body: new URLSearchParams(params),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error || `token endpoint ${r.status}`), { code: body.error });
    return body;
  }

  async function verifyIdToken(idToken, nonce) {
    const { payload } = await jwtVerify(idToken, jwks, { issuer: config.accountsUrl, audience: client.clientId });
    if (nonce !== undefined && payload.nonce !== nonce) throw new Error('nonce mismatch');
    return payload;
  }

  function upsert(claims, refreshToken) {
    const u = ensureUser({ sub: claims.sub, username: claims.preferred_username, name: claims.name, email: claims.email, picture: claims.picture });
    db.prepare(`INSERT INTO sessions (sub, client_id, refresh_token, last_sync) VALUES (?,?,?,?)
      ON CONFLICT(sub, client_id) DO UPDATE SET refresh_token = COALESCE(excluded.refresh_token, refresh_token), last_sync = excluded.last_sync`)
      .run(u.sub, client.clientId, refreshToken || null, now());
    return { user: u, sess: db.prepare('SELECT * FROM sessions WHERE sub = ? AND client_id = ?').get(u.sub, client.clientId) };
  }

  const syncing = new Set();
  async function syncProfile(s) {
    if (!s.refresh_token || syncing.has(s.sub)) return;
    syncing.add(s.sub);
    try {
      const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refresh_token });
      upsert(await verifyIdToken(tok.id_token), tok.refresh_token);
    } catch (e) {
      // Removed under Connected apps: every session of this app is signed out.
      if (e.code === 'invalid_grant') db.prepare('UPDATE sessions SET refresh_token = NULL, session_ver = session_ver + 1 WHERE sub = ? AND client_id = ?').run(s.sub, client.clientId);
      else db.prepare('UPDATE sessions SET last_sync = ? WHERE sub = ? AND client_id = ?').run(now(), s.sub, client.clientId);
    } finally { syncing.delete(s.sub); }
  }

  async function session(req, res, next) {
    const t = req.cookies[client.cookie];
    if (t) {
      try {
        const p = await verify(t);
        const s = p.c === client.clientId && db.prepare('SELECT * FROM sessions WHERE sub = ? AND client_id = ?').get(p.sub, client.clientId);
        if (s && s.session_ver === p.sv) {
          req.user = db.prepare('SELECT * FROM users WHERE sub = ?').get(p.sub);
          if (now() - s.last_sync > 15 * 60e3) syncProfile(s).catch(() => {});
        }
      } catch { /* expired */ }
    }
    next();
  }

  const router = express.Router();
  router.get('/auth/login', async (req, res) => {
    const ret = typeof req.query.return === 'string' && req.query.return.startsWith('/') && !req.query.return.startsWith('//') ? req.query.return : '/';
    const state = crypto.randomBytes(16).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    res.cookie(flowCookie, await sign({ state, nonce, verifier, ret }, '10m'), { ...cookieOpts, maxAge: 10 * 60e3 });
    const u = new URL(`${config.accountsUrl}/authorize`);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: client.clientId, redirect_uri: redirectUri, scope: 'openid profile email offline_access',
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256', ...(req.query.switch ? { prompt: 'select_account' } : {}),
    }).toString();
    res.redirect(u.toString());
  });

  router.get('/auth/callback', async (req, res) => {
    let flow;
    try { flow = await verify(req.cookies[flowCookie] || ''); } catch { return res.redirect('/'); }
    res.clearCookie(flowCookie, cookieOpts);
    if (req.query.error || req.query.state !== flow.state || !req.query.code) return res.redirect(flow.ret || '/');
    try {
      const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri, code_verifier: flow.verifier });
      const { user, sess } = upsert(await verifyIdToken(tok.id_token, flow.nonce), tok.refresh_token);
      res.cookie(client.cookie, await sign({ sub: user.sub, c: client.clientId, sv: sess.session_ver }, '30d'), { ...cookieOpts, maxAge: 30 * 864e5 });
      res.redirect(flow.ret || '/');
    } catch (e) {
      console.error(`[${client.clientId}] sign-in failed:`, e.message);
      res.status(502).send(`Sign-in failed: ${e.message}. Check CLIENT_ID / CLIENT_SECRET and that the accounts server is reachable.`);
    }
  });

  router.get('/auth/logout', (req, res) => {
    res.clearCookie(client.cookie, cookieOpts);
    const u = new URL(`${config.accountsUrl}/logout`);
    u.searchParams.set('client_id', client.clientId);
    u.searchParams.set('post_logout_redirect_uri', `${client.publicUrl}/`);
    res.redirect(req.query.local ? '/' : u.toString());
  });

  return { session, router };
}

export const requireUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'login_required', message: 'Sign in to do that.' }));

// ---------------------------------------------------------------- suite-internal calls (Mail, Tsunami)

/**
 * Other servers in the suite call /internal/* with a short-lived JWT signed with SUITE_SECRET:
 * { sub, username, name, aud: 'calendar' }. The user is created on first use.
 */
export async function internalAuth(req, res, next) {
  const h = req.get('authorization') || '';
  if (!config.suiteSecret || !h.startsWith('Bearer ')) return res.status(401).json({ error: 'unauthorized' });
  try {
    const { payload } = await jwtVerify(h.slice(7), suiteKey, { audience: 'calendar', maxTokenAge: '10m' });
    if (!payload.sub || !payload.username) throw new Error('missing claims');
    req.user = ensureUser({ sub: payload.sub, username: payload.username, name: payload.name, email: payload.email, picture: payload.picture });
    req.caller = String(payload.iss || 'app');
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

// ---------------------------------------------------------------- WebDAV (Basic auth with app passwords)

const davCache = new Map(); // sha256(user|pass) -> { at, user }
const PRIVATE_NET = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|fc|fd|fe80)/i;

/** Verifies "username:app-password" against Mirai Account, using any registered client's credentials. */
export async function davUser(req) {
  const h = req.get('authorization') || '';
  if (!h.startsWith('Basic ')) return null;
  const raw = Buffer.from(h.slice(6), 'base64').toString();
  const i = raw.indexOf(':');
  if (i < 0) return null;
  const username = raw.slice(0, i).trim().toLowerCase();
  const password = raw.slice(i + 1);
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  if (!secure && !config.davAllowInsecure && !PRIVATE_NET.test(ip)) return { insecure: true };
  const key = crypto.createHash('sha256').update(`${username}\0${password}`).digest('hex');
  const hit = davCache.get(key);
  if (hit && now() - hit.at < 5 * 60e3) return hit.user;
  const c = config.calendar;
  try {
    const r = await fetch(`${config.accountsInternalUrl}/api/internal/authenticate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString('base64') },
      body: JSON.stringify({ username, password, ip }),
    });
    if (!r.ok) return null;
    const a = await r.json();
    const user = ensureUser({ sub: a.sub, username: a.username, name: a.name, email: a.email, picture: a.picture });
    davCache.set(key, { at: now(), user });
    if (davCache.size > 1000) davCache.delete(davCache.keys().next().value);
    return user;
  } catch (e) {
    console.error('[caldav] accounts server unreachable:', e.message);
    return null;
  }
}
