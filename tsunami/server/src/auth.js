// Sign-in with the central accounts server (OpenID Connect authorization code flow + PKCE).
import express from 'express';
import crypto from 'node:crypto';
import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import { config } from './config.js';
import { db, now, newChannelId, newStreamKey } from './db.js';

const secret = new TextEncoder().encode(config.sessionSecret);
const SESSION_COOKIE = 'tsu_session';
const FLOW_COOKIE = 'tsu_oauth';
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };
const redirectUri = `${config.publicUrl}/auth/callback`;
const jwks = createRemoteJWKSet(new URL(`${config.accountsInternalUrl}/jwks.json`));

const sign = (payload, exp) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(exp).sign(secret);
const verify = async (t) => (await jwtVerify(t, secret)).payload;

const q = {
  user: db.prepare('SELECT * FROM users WHERE id = ?'),
  channelOf: db.prepare('SELECT * FROM channels WHERE user_id = ? AND is_primary = 1'),
  ownedChannel: db.prepare('SELECT * FROM channels WHERE id = ? AND user_id = ?'),
};

/** The channel someone is working as: a brand channel they switched to, or their own. */
export function activeChannel(u) {
  return (u.active_channel && q.ownedChannel.get(u.active_channel, u.id)) || q.channelOf.get(u.id);
}

/** Attaches req.user and req.channel when a valid session cookie is present. */
export async function session(req, res, next) {
  const t = req.cookies[SESSION_COOKIE];
  if (t) {
    try {
      const p = await verify(t);
      const u = q.user.get(p.uid);
      if (u && u.session_ver === p.sv) {
        req.user = u;
        req.channel = activeChannel(u);
        if (now() - u.last_sync > 15 * 60e3) syncProfile(u).catch(() => {});
      }
    } catch { /* expired or tampered */ }
  }
  next();
}

export const requireUser = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'login_required', message: 'Sign in to do that.' });

// Roles. Mirai Account admins (mirai_admin claim, `node accounts/scripts/admin.js make-admin`) are the server owners:
// always Tsunami admins, and can't be demoted from Tsunami. Admins give people the Tsunami roles admin or moderator.
// Moderators handle reports, the 18+ queue, takedowns, hidden comments and suspensions; admins can do everything.
const RANK = { moderator: 1, admin: 2, owner: 3 };
/** 'owner' | 'admin' | 'moderator' | null */
export const roleOf = (u) => (!u ? null : u.is_admin ? 'owner' : RANK[u.role] ? u.role : null);
export const hasRole = (u, min) => (RANK[roleOf(u)] || 0) >= RANK[min];
/** Moderators and up: see everything (removed, private, age-restricted) to review it. */
export const isStaff = (u) => hasRole(u, 'moderator');

export const requireRole = (min) => (req, res, next) => (hasRole(req.user, min) ? next()
  : res.status(req.user ? 403 : 401).json({ error: min === 'moderator' ? 'staff_only' : 'admin_only',
    message: min === 'moderator' ? 'Only moderators and admins can do that.' : 'Only server admins can do that.' }));
export const requireAdmin = requireRole('admin');
export const requireModerator = requireRole('moderator');

/** Age in whole years from a YYYY-MM-DD birthday, or null. */
export function ageOf(birthdate, at = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthdate || '');
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number);
  let age = at.getFullYear() - y;
  if (at.getMonth() + 1 < mo || (at.getMonth() + 1 === mo && at.getDate() < d)) age--;
  return age;
}
/** Why someone can't watch 18+ videos: 'signed_out' | 'no_birthday' | 'under_18', or null when they're verified 18+. */
export function ageBlock(u) {
  if (!u) return 'signed_out';
  if (isStaff(u)) return null; // reviewing restricted videos is part of the job
  const age = ageOf(u.birthdate);
  return age === null ? 'no_birthday' : age < 18 ? 'under_18' : null;
}

/** Uploading and streaming are blocked while an admin has suspended the channel. */
export const requireActiveChannel = (req, res, next) =>
  (req.channel?.status === 'suspended' ? res.status(403).json({ error: 'suspended', message: `This channel is suspended${req.channel.status_reason ? `: ${req.channel.status_reason}` : ''}.` }) : next());

async function tokenRequest(params) {
  const r = await fetch(`${config.accountsInternalUrl}/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64'),
    },
    body: new URLSearchParams(params),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || `token endpoint ${r.status}`), { code: body.error });
  return body;
}

async function verifyIdToken(idToken, nonce) {
  const { payload } = await jwtVerify(idToken, jwks, { issuer: config.accountsUrl, audience: config.clientId });
  if (nonce !== undefined && payload.nonce !== nonce) throw new Error('nonce mismatch');
  return payload;
}

export function uniqueHandle(base) {
  let h = String(base || 'user').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24) || 'user';
  if (h.length < 3) h = h.padEnd(3, '0');
  let candidate = h;
  for (let i = 1; db.prepare('SELECT 1 FROM channels WHERE handle = ?').get(candidate); i++) candidate = `${h}${i}`;
  return candidate;
}

function upsertUser(claims, refreshToken) {
  const t = now();
  let u = db.prepare('SELECT * FROM users WHERE sub = ?').get(claims.sub);
  const name = claims.name || claims.preferred_username || 'Tsunami user';
  const admin = claims.mirai_admin ? 1 : 0;
  // The birthday comes with every sign-in and sync (first-party apps, profile scope); none means they haven't added one.
  const birthdate = /^\d{4}-\d{2}-\d{2}$/.test(claims.birthdate || '') ? claims.birthdate : null;
  if (u) {
    // Suite calls (SoraLab) carry no birthday or admin flag, so those keep what the last real sign-in said.
    const full = 'mirai_admin' in claims;
    db.prepare('UPDATE users SET email = ?, name = ?, picture = ?, refresh_token = COALESCE(?, refresh_token), last_sync = ?, is_admin = ?, birthdate = ? WHERE id = ?')
      .run(claims.email || null, name, claims.picture || null, refreshToken || null, t, full ? admin : u.is_admin, full ? birthdate : u.birthdate, u.id);
  } else {
    const info = db.prepare('INSERT INTO users (sub, email, name, picture, refresh_token, last_sync, is_admin, birthdate, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(claims.sub, claims.email || null, name, claims.picture || null, refreshToken || null, t, admin, birthdate, t);
    u = { id: info.lastInsertRowid };
  }
  if (!q.channelOf.get(u.id)) {
    db.prepare('INSERT INTO channels (id, user_id, handle, name, stream_key, is_primary, created_at) VALUES (?,?,?,?,?,1,?)')
      .run(newChannelId(), u.id, uniqueHandle(claims.preferred_username || claims.email?.split('@')[0]), name, newStreamKey(), t);
  }
  return q.user.get(u.id);
}

/**
 * The Tsunami user for an account, for requests from other suite apps (SoraLab publishing a video).
 * Existing users are returned as they are; someone who never opened Tsunami gets an account and channel.
 */
export function userForSuite(claims) {
  return db.prepare('SELECT * FROM users WHERE sub = ?').get(claims.sub) || upsertUser(claims, null);
}

// Keeps name/picture in step with the accounts server. If the user removed Tsunami
// under "Connected apps", the refresh fails and every Tsunami session is signed out.
const syncing = new Map(); // user id -> the sync in progress
function syncProfile(u) {
  if (!u.refresh_token) return Promise.resolve();
  if (!syncing.has(u.id)) syncing.set(u.id, doSync(u));
  return syncing.get(u.id);
}
/** Syncs now and returns the updated user (e.g. right after they added a birthday in Mirai Account). */
export async function refreshProfile(u) {
  await syncProfile(q.user.get(u.id) || u);
  return q.user.get(u.id);
}
async function doSync(u) {
  try {
    const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: u.refresh_token });
    const claims = await verifyIdToken(tok.id_token);
    upsertUser(claims, tok.refresh_token);
  } catch (e) {
    if (e.code === 'invalid_grant') {
      db.prepare('UPDATE users SET refresh_token = NULL, session_ver = session_ver + 1 WHERE id = ?').run(u.id);
    } else {
      db.prepare('UPDATE users SET last_sync = ? WHERE id = ?').run(now(), u.id); // retry later
    }
  } finally {
    syncing.delete(u.id);
  }
}

export const authRouter = express.Router();

authRouter.get('/auth/login', async (req, res) => {
  const ret = typeof req.query.return === 'string' && req.query.return.startsWith('/') && !req.query.return.startsWith('//') ? req.query.return : '/';
  const state = crypto.randomBytes(16).toString('base64url');
  const nonce = crypto.randomBytes(16).toString('base64url');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  res.cookie(FLOW_COOKIE, await sign({ state, nonce, verifier, ret }, '10m'), { ...cookieOpts, maxAge: 10 * 60e3 });
  const u = new URL(`${config.accountsUrl}/authorize`);
  u.search = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: redirectUri, scope: 'openid profile email offline_access',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
    ...(req.query.switch ? { prompt: 'select_account' } : {}),
  }).toString();
  res.redirect(u.toString());
});

authRouter.get('/auth/callback', async (req, res) => {
  let flow;
  try { flow = await verify(req.cookies[FLOW_COOKIE] || ''); } catch { return res.redirect('/'); }
  res.clearCookie(FLOW_COOKIE, cookieOpts);
  if (req.query.error || req.query.state !== flow.state || !req.query.code) return res.redirect(flow.ret || '/');
  try {
    const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri, code_verifier: flow.verifier });
    const claims = await verifyIdToken(tok.id_token, flow.nonce);
    const user = upsertUser(claims, tok.refresh_token);
    res.cookie(SESSION_COOKIE, await sign({ uid: user.id, sv: user.session_ver }, '30d'), { ...cookieOpts, maxAge: 30 * 864e5 });
    res.redirect(flow.ret || '/');
  } catch (e) {
    console.error('[auth] sign-in failed:', e.message);
    res.status(502).send(`Sign-in failed: ${e.message}. Check CLIENT_ID / CLIENT_SECRET and that the accounts server is reachable.`);
  }
});

authRouter.get('/auth/logout', (req, res) => {
  res.clearCookie(SESSION_COOKIE, cookieOpts);
  const u = new URL(`${config.accountsUrl}/logout`);
  u.searchParams.set('client_id', config.clientId);
  u.searchParams.set('post_logout_redirect_uri', `${config.publicUrl}/`);
  // ?local=1 signs out of Tsunami only and keeps the account session (like leaving one Google app).
  res.redirect(req.query.local ? '/' : u.toString());
});
