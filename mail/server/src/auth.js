// Sign-in with Mirai Account (OpenID Connect code flow + PKCE) — same pattern as Tsunami.
import express from 'express';
import crypto from 'node:crypto';
import { SignJWT, jwtVerify, createRemoteJWKSet } from 'jose';
import { config } from './config.js';
import { db, now } from './db.js';
import { ensureMailbox } from './directory.js';

const secret = new TextEncoder().encode(config.sessionSecret);
const SESSION_COOKIE = 'hrm_session';
const FLOW_COOKIE = 'hrm_oauth';
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };
const redirectUri = `${config.publicUrl}/auth/callback`;
const jwks = createRemoteJWKSet(new URL(`${config.accountsInternalUrl}/jwks.json`));

const sign = (payload, exp) => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(exp).sign(secret);
const verify = async (t) => (await jwtVerify(t, secret)).payload;

export async function session(req, res, next) {
  const t = req.cookies[SESSION_COOKIE];
  if (t) {
    try {
      const p = await verify(t);
      const m = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(p.sub);
      if (m && m.session_ver === p.sv) {
        req.mailbox = m;
        if (now() - m.last_sync > 15 * 60e3) syncProfile(m).catch(() => {});
      }
    } catch { /* expired */ }
  }
  next();
}

export const requireUser = (req, res, next) => (req.mailbox ? next() : res.status(401).json({ error: 'login_required' }));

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

function upsert(claims, refreshToken) {
  const m = ensureMailbox({ sub: claims.sub, username: claims.preferred_username, name: claims.name, picture: claims.picture });
  db.prepare('UPDATE mailboxes SET name = ?, picture = ?, refresh_token = COALESCE(?, refresh_token), last_sync = ? WHERE sub = ?')
    .run(claims.name || m.name, claims.picture || m.picture, refreshToken || null, now(), m.sub);
  return db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(m.sub);
}

const syncing = new Set();
async function syncProfile(m) {
  if (!m.refresh_token || syncing.has(m.sub)) return;
  syncing.add(m.sub);
  try {
    const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: m.refresh_token });
    upsert(await verifyIdToken(tok.id_token), tok.refresh_token);
  } catch (e) {
    if (e.code === 'invalid_grant') db.prepare('UPDATE mailboxes SET refresh_token = NULL, session_ver = session_ver + 1 WHERE sub = ?').run(m.sub);
    else db.prepare('UPDATE mailboxes SET last_sync = ? WHERE sub = ?').run(now(), m.sub);
  } finally { syncing.delete(m.sub); }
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
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', ...(req.query.switch ? { prompt: 'select_account' } : {}),
  }).toString();
  res.redirect(u.toString());
});

authRouter.get('/auth/callback', async (req, res) => {
  let flow;
  try { flow = await verify(req.cookies[FLOW_COOKIE] || ''); } catch { return res.redirect('/'); }
  res.clearCookie(FLOW_COOKIE, cookieOpts);
  if (req.query.error || req.query.state !== flow.state || !req.query.code) return res.redirect('/');
  try {
    const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri, code_verifier: flow.verifier });
    const m = upsert(await verifyIdToken(tok.id_token, flow.nonce), tok.refresh_token);
    res.cookie(SESSION_COOKIE, await sign({ sub: m.sub, sv: m.session_ver }, '30d'), { ...cookieOpts, maxAge: 30 * 864e5 });
    res.redirect(flow.ret || '/');
  } catch (e) {
    console.error('[mail] sign-in failed:', e.message);
    res.status(502).send(`Sign-in failed: ${e.message}`);
  }
});

authRouter.get('/auth/logout', (req, res) => {
  res.clearCookie(SESSION_COOKIE, cookieOpts);
  const u = new URL(`${config.accountsUrl}/logout`);
  u.searchParams.set('client_id', config.clientId);
  u.searchParams.set('post_logout_redirect_uri', `${config.publicUrl}/`);
  res.redirect(req.query.local ? '/' : u.toString());
});
