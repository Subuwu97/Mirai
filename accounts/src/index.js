import express from 'express';
import { lanHttps } from './lan-https.js';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { config, ROOT } from './config.js';
import { db } from './db.js';
import { keys, signJwt, verifyJwt } from './keys.js';
import {
  now, sha256, randomToken, newUserId, esc, fullName, emailOf, pictureOf, claimsFor, safeContinue,
  letterAvatarSvg, rateLimited, clearAttempts, describeAgent, timeAgo,
} from './util.js';
import { cardPage, field, userChip, continueTo, accountPage, greeting } from './views.js';
import { logEvent, alert, isNewDevice, recentEvents, EVENT_LABELS } from './security.js';
import { sendMail, mailConfigured } from './mailer.js';
import { registerTwoStep, secondSteps } from './twostep.js';
import { smsEnabled, maskPhone, sendSms } from './sms.js';
import { registerNotifications } from './notify.js';
import { listen } from '../../shared/listen.js'; // http and https on the same port

await keys();

const app = express();
app.disable('x-powered-by');
if (config.trustProxy) app.set('trust proxy', true);
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());
const secure = lanHttps({ appName: `${config.brand} Account`, httpsPort: config.httpsPort, cert: config.tlsCert, key: config.tlsKey, ca: config.lanCaCert, publicUrl: config.issuer, host: config.host,
  skip: /^\/(api|static|jwks\.json|token|userinfo|\.well-known|certificate|u\/)(\/|$)/ });
secure.routes(app);
app.use('/static', express.static(path.join(ROOT, 'public'), { maxAge: '1h' }));
app.get('/favicon.svg', (req, res) => res.sendFile(path.join(ROOT, 'public', 'favicon.svg')));

const SESSION_COOKIE = 'hra_sid';
const PENDING_COOKIE = 'hra_pending';
const TRUST_COOKIE = 'hra_td';
const CSRF_COOKIE = 'hra_csrf';
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };

// ---------------------------------------------------------------- helpers

const q = {
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  client: db.prepare('SELECT * FROM clients WHERE id = ?'),
  session: db.prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > ?'),
  touchSession: db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?'),
};

function send(res, html) {
  res.set('Cache-Control', 'no-store');
  res.set('X-Frame-Options', 'DENY');
  res.type('html').send(html.replaceAll('__CSRF__', res.locals.csrf));
}

function parseIdentifier(raw) {
  let v = String(raw || '').trim().toLowerCase();
  const suffix = '@' + config.emailDomain.toLowerCase();
  if (v.endsWith(suffix)) v = v.slice(0, -suffix.length);
  return v;
}

function createSession(req, res, userId) {
  const token = randomToken(32);
  const t = now();
  db.prepare('INSERT INTO sessions (id, user_id, user_agent, ip, created_at, last_seen, expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sha256(token), userId, String(req.get('user-agent') || '').slice(0, 300), req.ip, t, t, t + config.sessionDays * 864e5);
  res.cookie(SESSION_COOKIE, token, { ...cookieOpts, maxAge: config.sessionDays * 864e5 });
}

function isTrustedDevice(req, userId) {
  const t = req.cookies[TRUST_COOKIE];
  return !!(t && db.prepare('SELECT 1 FROM trusted_devices WHERE id = ? AND user_id = ? AND expires_at > ?').get(sha256(t), userId, now()));
}

function clientRedirectUris(client) {
  try { return JSON.parse(client.redirect_uris); } catch { return []; }
}

function clientFromContinue(cont) {
  try {
    const u = new URL(cont, config.issuer);
    if (u.pathname !== '/authorize') return null;
    const c = q.client.get(u.searchParams.get('client_id') || '');
    return c || null;
  } catch { return null; }
}

function launcherApps() {
  return db.prepare('SELECT name, homepage, icon FROM clients WHERE show_in_launcher = 1 AND homepage IS NOT NULL ORDER BY name').all();
}

// CSRF token (double-submit cookie) + session loading for every request.
app.use((req, res, next) => {
  let csrf = req.cookies[CSRF_COOKIE];
  if (!csrf || csrf.length < 20) {
    csrf = randomToken(18);
    res.cookie(CSRF_COOKIE, csrf, { ...cookieOpts, sameSite: 'strict' });
  }
  res.locals.csrf = csrf;

  const tok = req.cookies[SESSION_COOKIE];
  if (tok) {
    const s = q.session.get(sha256(tok), now());
    if (s) {
      req.session = s;
      req.user = q.userById.get(s.user_id);
      if (now() - s.last_seen > 60_000) q.touchSession.run(now(), s.id);
    }
  }
  next();
});

function checkCsrf(req, res, next) {
  const sent = req.body?._csrf;
  const ok = sent && req.cookies[CSRF_COOKIE] && crypto.timingSafeEqual(
    Buffer.from(sha256(sent)), Buffer.from(sha256(req.cookies[CSRF_COOKIE])));
  if (!ok) return res.status(403).send('Your session expired. Go back, refresh the page and try again.');
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/signin?continue=' + encodeURIComponent(req.originalUrl));
  next();
}

// ---------------------------------------------------------------- sign in

app.get('/', (req, res) => res.redirect(req.user ? '/myaccount' : '/signin'));

function renderIdentifier(res, { cont, error = '', value = '' }) {
  const client = clientFromContinue(cont);
  send(res, cardPage({
    title: `Sign in – ${config.brand} Account`,
    heading: 'Sign in',
    sub: continueTo(client?.name),
    body: `<form method="post" action="/signin/identifier" novalidate>
      <input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="continue" value="${esc(cont)}">
      ${field({ name: 'identifier', label: `Email or username`, value, autocomplete: 'username', autofocus: true, error })}
      <p class="hint">Your address looks like <b>name@${esc(config.emailDomain)}</b>.</p>
      <div class="actions">${config.allowSignup ? `<a class="btn text" href="/signup?continue=${encodeURIComponent(cont)}">Create account</a>` : '<span></span>'}
      <button class="btn">Next</button></div></form>
      <div id="pk-box" hidden><div class="or"><span>or</span></div>
        <button type="button" class="btn outline wide" id="pk-btn"><svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h11.26a6.98 6.98 0 0 1-.26-1.86c0-1.6.54-3.07 1.44-4.25C13.1 14.3 11.4 14 10 14zm11.5 1.5a2.5 2.5 0 1 0-3.5 2.29V22l1 1 1.5-1.5-1-1 1-1-.8-.8a2.5 2.5 0 0 0 1.8-2.2z"/></svg>Sign in with a passkey</button>
        <p id="wa-err" class="err" hidden></p></div>
      <script src="/static/webauthn.js"></script><script>
      if (window.PublicKeyCredential && window.isSecureContext) {
        document.getElementById('pk-box').hidden = false;
        const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ _csrf: '__CSRF__', ...b }) }); const d = await r.json(); if (!r.ok) throw new Error(d.message); return d; };
        document.getElementById('pk-btn').onclick = async () => { const err = document.getElementById('wa-err'); err.hidden = true; try {
          const opts = await post('/webauthn/login/options', {});
          const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: opts });
          const r = await post('/webauthn/login/verify', { response, continue: ${JSON.stringify(cont)} });
          location.href = r.redirect; } catch (e) { err.textContent = e.name === 'NotAllowedError' ? 'The passkey request was cancelled.' : e.message; err.hidden = false; } };
      }
      </script>`,
  }));
}

app.get('/signin', (req, res) => {
  const cont = safeContinue(req.query.continue);
  renderIdentifier(res, { cont });
});

app.post('/signin/identifier', checkCsrf, (req, res) => {
  const cont = safeContinue(req.body.continue);
  const username = parseIdentifier(req.body.identifier);
  const user = username && q.userByName.get(username);
  if (!user) return renderIdentifier(res, { cont, value: req.body.identifier, error: `Couldn't find your ${config.brand} Account` });
  renderPassword(res, { cont, user });
});

function renderPassword(res, { cont, user, error = '' }) {
  send(res, cardPage({
    title: `Sign in – ${config.brand} Account`,
    heading: `Hi ${user.first_name}`,
    sub: userChip(user),
    body: `<form method="post" action="/signin/password">
      <input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="continue" value="${esc(cont)}">
      <input type="hidden" name="username" value="${esc(user.username)}" autocomplete="username">
      <p class="label">To continue, first verify it's you</p>
      ${field({ name: 'password', label: 'Enter your password', type: 'password', autocomplete: 'current-password', autofocus: true, error })}
      <label class="check"><input type="checkbox" onclick="document.getElementById('f-password').type=this.checked?'text':'password'"> Show password</label>
      <div class="actions"><a class="btn text" href="/signin/recovery?u=${encodeURIComponent(user.username)}&continue=${encodeURIComponent(cont)}">Forgot password?</a>
      <button class="btn">Next</button></div></form>
      <p class="hint" style="margin-top:20px"><a href="/signin?continue=${encodeURIComponent(cont)}">Use another account</a></p>`,
  }));
}

app.post('/signin/password', checkCsrf, async (req, res) => {
  const cont = safeContinue(req.body.continue);
  const user = q.userByName.get(parseIdentifier(req.body.username));
  if (!user) return res.redirect('/signin?continue=' + encodeURIComponent(cont));
  const key = `${req.ip}|${user.id}`;
  if (rateLimited(key)) return renderPassword(res, { cont, user, error: 'Too many failed attempts. Try again in 15 minutes.' });
  const ok = await bcrypt.compare(String(req.body.password || ''), user.password_hash);
  if (!ok) return renderPassword(res, { cont, user, error: 'Wrong password. Try again.' });
  clearAttempts(key);
  afterPassword(req, res, user, cont);
});

/** Password (or reset) done: ask for the second step if 2-Step Verification is on, otherwise sign in. */
function afterPassword(req, res, user, cont) {
  if (user.two_step && !isTrustedDevice(req, user.id)) {
    const token = randomToken(24);
    db.prepare('INSERT INTO pending_logins (id, user_id, continue_to, expires_at) VALUES (?,?,?,?)').run(sha256(token), user.id, cont, now() + 10 * 60e3);
    res.cookie(PENDING_COOKIE, token, { ...cookieOpts, maxAge: 10 * 60e3 });
    return res.redirect('/signin/challenge');
  }
  finishLogin(req, res, user, cont);
}

function finishLogin(req, res, user, cont, { json = false } = {}) {
  if (req.session) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  createSession(req, res, user.id);
  const ua = req.get('user-agent');
  const hadSignins = db.prepare(`SELECT 1 FROM security_events WHERE user_id = ? AND type = 'signin' LIMIT 1`).get(user.id);
  const fresh = isNewDevice(user.id, ua);
  logEvent(req, user.id, 'signin');
  if (hadSignins && fresh) alert(req, user, { subject: `Security alert: new sign-in on ${describeAgent(ua)}`, what: `We noticed a new sign-in to your ${config.brand} Account on a ${describeAgent(ua)} device.` });
  if (json) return res.json({ redirect: cont });
  res.redirect(cont);
}

app.post('/signout', checkCsrf, (req, res) => {
  if (req.session) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  res.clearCookie(SESSION_COOKIE, cookieOpts);
  res.redirect('/signin');
});

// ---------------------------------------------------------------- sign up

const RESERVED = new Set(['admin', 'root', 'support', 'help', 'security', 'system', 'noreply', 'no-reply', 'postmaster', 'abuse', 'webmaster', 'tsunami', 'official']);
const USERNAME_RE = /^[a-z0-9](?:[a-z0-9.]{1,28})[a-z0-9]$/;

function renderSignup(res, { cont, v = {}, errors = {} }) {
  send(res, cardPage({
    title: `Create your ${config.brand} Account`,
    heading: `Create a ${config.brand} Account`,
    sub: `One account for Tsunami and every ${esc(config.brand)} app.`,
    wide: true,
    body: `<form method="post" action="/signup" novalidate>
      <input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="continue" value="${esc(cont)}">
      <div class="row2">${field({ name: 'first_name', label: 'First name', value: v.first_name, autocomplete: 'given-name', autofocus: true, error: errors.first_name })}
      ${field({ name: 'last_name', label: 'Last name (optional)', value: v.last_name, autocomplete: 'family-name', required: false })}</div>
      <div class="suffix-field">${field({ name: 'username', label: 'Username', value: v.username, autocomplete: 'username', error: errors.username })}<span class="suffix">@${esc(config.emailDomain)}</span></div>
      <p class="hint">You can use letters, numbers and periods.</p>
      <div class="row2">${field({ name: 'password', label: 'Password', type: 'password', autocomplete: 'new-password', error: errors.password })}
      ${field({ name: 'confirm', label: 'Confirm', type: 'password', autocomplete: 'new-password', error: errors.confirm })}</div>
      <p class="hint">Use 8 or more characters with a mix of letters, numbers and symbols.</p>
      <div class="actions"><a class="btn text" href="/signin?continue=${encodeURIComponent(cont)}">Sign in instead</a><button class="btn">Create account</button></div>
    </form>`,
  }));
}

app.get('/signup', (req, res) => {
  if (!config.allowSignup) return res.redirect('/signin');
  renderSignup(res, { cont: safeContinue(req.query.continue) });
});

app.post('/signup', checkCsrf, async (req, res) => {
  if (!config.allowSignup) return res.redirect('/signin');
  const cont = safeContinue(req.body.continue);
  const v = {
    first_name: String(req.body.first_name || '').trim().slice(0, 60),
    last_name: String(req.body.last_name || '').trim().slice(0, 60),
    username: parseIdentifier(req.body.username),
  };
  const pw = String(req.body.password || '');
  const errors = {};
  if (!v.first_name) errors.first_name = 'Enter first name';
  if (!USERNAME_RE.test(v.username) || v.username.includes('..')) errors.username = 'Use 3–30 letters, numbers or periods';
  else if (RESERVED.has(v.username) || q.userByName.get(v.username)) errors.username = 'That username is taken. Try another.';
  if (pw.length < 8) errors.password = 'Use 8 characters or more for your password';
  else if (pw !== req.body.confirm) errors.confirm = "Those passwords didn't match. Try again.";
  if (Object.keys(errors).length) return renderSignup(res, { cont, v, errors });

  const t = now();
  const id = newUserId();
  db.prepare('INSERT INTO users (id, username, first_name, last_name, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, v.username, v.first_name, v.last_name, await bcrypt.hash(pw, 11), t, t);
  if (req.session) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  createSession(req, res, id);
  res.redirect(cont === '/myaccount' ? '/myaccount?welcome=1' : cont);
});

// ---------------------------------------------------------------- avatars

app.get('/u/:id/avatar', (req, res) => {
  const u = q.userById.get(req.params.id);
  if (!u) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=300');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  if (u.avatar) {
    const f = path.join(config.dataDir, 'avatars', path.basename(u.avatar));
    if (fs.existsSync(f)) return res.sendFile(f);
  }
  res.type('image/svg+xml').send(letterAvatarSvg(u));
});

// ---------------------------------------------------------------- OpenID Connect provider

const SUPPORTED_SCOPES = ['openid', 'profile', 'email', 'offline_access'];

app.get('/.well-known/openid-configuration', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.json({
    issuer: config.issuer,
    authorization_endpoint: `${config.issuer}/authorize`,
    token_endpoint: `${config.issuer}/token`,
    userinfo_endpoint: `${config.issuer}/userinfo`,
    jwks_uri: `${config.issuer}/jwks.json`,
    end_session_endpoint: `${config.issuer}/logout`,
    revocation_endpoint: `${config.issuer}/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    scopes_supported: SUPPORTED_SCOPES,
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
    code_challenge_methods_supported: ['S256'],
    claims_supported: ['sub', 'name', 'given_name', 'family_name', 'preferred_username', 'picture', 'email', 'email_verified', 'birthdate'],
  });
});

app.get('/jwks.json', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.json({ keys: [(await keys()).publicJwk] });
});

function authorizeError(res, redirectUri, state, error, description) {
  const u = new URL(redirectUri);
  u.searchParams.set('error', error);
  if (description) u.searchParams.set('error_description', description);
  if (state) u.searchParams.set('state', state);
  res.redirect(u.toString());
}

function validateAuthorize(p) {
  const client = q.client.get(String(p.client_id || ''));
  if (!client) return { fatal: 'Unknown application (client_id).' };
  if (!clientRedirectUris(client).includes(p.redirect_uri)) return { fatal: 'The redirect_uri is not registered for this application.' };
  if (p.response_type !== 'code') return { client, error: 'unsupported_response_type' };
  const scope = String(p.scope || '').split(/\s+/).filter((s) => SUPPORTED_SCOPES.includes(s));
  if (!scope.includes('openid')) return { client, error: 'invalid_scope', desc: 'openid scope is required' };
  if (!client.secret_hash && !p.code_challenge) return { client, error: 'invalid_request', desc: 'PKCE is required for public clients' };
  if (p.code_challenge && p.code_challenge_method !== 'S256') return { client, error: 'invalid_request', desc: 'Only S256 PKCE is supported' };
  return { client, scope: scope.join(' ') };
}

function issueCode(res, p, client, user, scope) {
  const code = randomToken(32);
  const t = now();
  db.prepare(`INSERT INTO auth_codes (code, client_id, user_id, redirect_uri, scope, nonce, code_challenge, auth_time, expires_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(sha256(code), client.id, user.id, p.redirect_uri, scope, p.nonce || null,
    p.code_challenge || null, Math.floor(t / 1000), t + 5 * 60_000);
  db.prepare(`INSERT INTO grants (user_id, client_id, scope, created_at, last_used) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id, client_id) DO UPDATE SET scope = excluded.scope, last_used = excluded.last_used`).run(user.id, client.id, scope, t, t);
  const u = new URL(p.redirect_uri);
  u.searchParams.set('code', code);
  if (p.state) u.searchParams.set('state', p.state);
  u.searchParams.set('iss', config.issuer);
  res.redirect(u.toString());
}

const hidden = (p) => ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method']
  .map((k) => (p[k] ? `<input type="hidden" name="${k}" value="${esc(p[k])}">` : '')).join('');

app.get('/authorize', (req, res) => {
  const p = req.query;
  const v = validateAuthorize(p);
  if (v.fatal) return res.status(400).send(cardPage({ title: 'Error', heading: 'Something went wrong', sub: esc(v.fatal), body: '' }));
  if (v.error) return authorizeError(res, p.redirect_uri, p.state, v.error, v.desc);
  const prompt = String(p.prompt || '').split(' ');

  if (!req.user || prompt.includes('login')) {
    if (prompt.includes('none')) return authorizeError(res, p.redirect_uri, p.state, 'login_required');
    const back = new URL(req.originalUrl, config.issuer);
    back.searchParams.delete('prompt');
    return res.redirect('/signin?continue=' + encodeURIComponent(back.pathname + back.search));
  }

  if (prompt.includes('select_account')) {
    const back = new URL(req.originalUrl, config.issuer);
    back.searchParams.delete('prompt');
    const cont = back.pathname + back.search;
    return send(res, cardPage({
      title: `Choose an account`,
      heading: 'Choose an account',
      sub: continueTo(v.client.name),
      body: `<a class="account-row" href="${esc(cont)}"><img src="${esc(pictureOf(req.user))}" alt="">
          <span><b>${esc(fullName(req.user))}</b><small>${esc(emailOf(req.user))}</small></span></a>
        <form method="post" action="/switch"><input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="continue" value="${esc(cont)}">
          <button class="account-row other"><span class="plus">+</span><span><b>Use another account</b></span></button></form>`,
    }));
  }

  const grant = db.prepare('SELECT * FROM grants WHERE user_id = ? AND client_id = ?').get(req.user.id, v.client.id);
  const covered = grant && v.scope.split(' ').every((s) => grant.scope.split(' ').includes(s));
  if (!v.client.first_party && !covered) {
    if (prompt.includes('none')) return authorizeError(res, p.redirect_uri, p.state, 'consent_required');
    const items = [];
    const sc = v.scope.split(' ');
    if (sc.includes('profile')) items.push('See your name and profile picture');
    if (sc.includes('email')) items.push(`See your ${esc(config.brand)} address`);
    if (sc.includes('offline_access')) items.push('Stay connected when you are not using the app');
    return send(res, cardPage({
      title: `${v.client.name} wants access`,
      heading: `${v.client.name} wants to access your ${config.brand} Account`,
      sub: userChip(req.user),
      body: `<form method="post" action="/authorize/consent"><input type="hidden" name="_csrf" value="__CSRF__">${hidden(p)}
        <p class="label">This will allow ${esc(v.client.name)} to:</p>
        <ul class="perms">${items.map((i) => `<li>${i}</li>`).join('') || '<li>Confirm your identity</li>'}</ul>
        <p class="hint">Make sure you trust ${esc(v.client.name)}. You can remove access any time in Connected apps.</p>
        <div class="actions"><button class="btn text" name="decision" value="deny">Cancel</button><button class="btn" name="decision" value="allow">Allow</button></div>
      </form>`,
    }));
  }
  issueCode(res, p, v.client, req.user, v.scope);
});

app.post('/authorize/consent', checkCsrf, (req, res) => {
  const p = req.body;
  const v = validateAuthorize(p);
  if (v.fatal) return res.status(400).send(esc(v.fatal));
  if (v.error) return authorizeError(res, p.redirect_uri, p.state, v.error, v.desc);
  if (!req.user) return res.redirect('/signin');
  if (p.decision !== 'allow') return authorizeError(res, p.redirect_uri, p.state, 'access_denied');
  issueCode(res, p, v.client, req.user, v.scope);
});

app.post('/switch', checkCsrf, (req, res) => {
  if (req.session) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  res.clearCookie(SESSION_COOKIE, cookieOpts);
  res.redirect('/signin?continue=' + encodeURIComponent(safeContinue(req.body.continue)));
});

function authenticateClient(req) {
  let id = req.body.client_id;
  let secret = req.body.client_secret;
  const h = req.get('authorization');
  if (h?.startsWith('Basic ')) {
    const [a, b] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    id = decodeURIComponent(a || '');
    secret = decodeURIComponent(b || '');
  }
  const client = q.client.get(String(id || ''));
  if (!client) return null;
  if (client.secret_hash) {
    if (!secret) return null;
    const a = Buffer.from(sha256(secret));
    const b = Buffer.from(client.secret_hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  }
  return client;
}

async function tokenResponse(user, client, scope, nonce, authTime) {
  const access_token = await signJwt({ scope, client_id: client.id, token_use: 'access' },
    { audience: [client.id, `${config.issuer}/userinfo`], subject: user.id, expiresIn: '1h' });
  const id_token = await signJwt({ ...claimsFor(user, scope, client), nonce: nonce || undefined, auth_time: authTime, azp: client.id },
    { audience: client.id, subject: user.id, expiresIn: '1h' });
  const out = { token_type: 'Bearer', access_token, id_token, expires_in: 3600, scope };
  if (scope.split(' ').includes('offline_access') || client.first_party) {
    const rt = randomToken(40);
    const t = now();
    db.prepare('INSERT INTO refresh_tokens (id, user_id, client_id, scope, created_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(sha256(rt), user.id, client.id, scope, t, t + 90 * 864e5);
    out.refresh_token = rt;
  }
  return out;
}

app.post('/token', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const client = authenticateClient(req);
  if (!client) return res.status(401).json({ error: 'invalid_client' });
  const gt = req.body.grant_type;

  if (gt === 'authorization_code') {
    const row = db.prepare('SELECT * FROM auth_codes WHERE code = ?').get(sha256(req.body.code || ''));
    if (row) db.prepare('DELETE FROM auth_codes WHERE code = ?').run(row.code); // single use
    if (!row || row.expires_at < now() || row.client_id !== client.id || row.redirect_uri !== req.body.redirect_uri)
      return res.status(400).json({ error: 'invalid_grant' });
    if (row.code_challenge) {
      const verifier = String(req.body.code_verifier || '');
      const calc = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (calc !== row.code_challenge) return res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed' });
    }
    const user = q.userById.get(row.user_id);
    if (!user) return res.status(400).json({ error: 'invalid_grant' });
    return res.json(await tokenResponse(user, client, row.scope, row.nonce, row.auth_time));
  }

  if (gt === 'refresh_token') {
    const id = sha256(req.body.refresh_token || '');
    const row = db.prepare('SELECT * FROM refresh_tokens WHERE id = ?').get(id);
    if (!row || row.client_id !== client.id || row.expires_at < now()) return res.status(400).json({ error: 'invalid_grant' });
    const grant = db.prepare('SELECT 1 FROM grants WHERE user_id = ? AND client_id = ?').get(row.user_id, client.id);
    db.prepare('DELETE FROM refresh_tokens WHERE id = ?').run(id); // rotation
    if (!grant) return res.status(400).json({ error: 'invalid_grant', error_description: 'Access was removed' });
    const user = q.userById.get(row.user_id);
    db.prepare('UPDATE grants SET last_used = ? WHERE user_id = ? AND client_id = ?').run(now(), user.id, client.id);
    return res.json(await tokenResponse(user, client, row.scope, null, undefined));
  }

  res.status(400).json({ error: 'unsupported_grant_type' });
});

app.post('/revoke', (req, res) => {
  const client = authenticateClient(req);
  if (!client) return res.status(401).json({ error: 'invalid_client' });
  db.prepare('DELETE FROM refresh_tokens WHERE id = ? AND client_id = ?').run(sha256(req.body.token || ''), client.id);
  res.status(200).end();
});

app.all('/userinfo', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization');
  if (req.method === 'OPTIONS') return res.end();
  const h = req.get('authorization') || '';
  try {
    const p = await verifyJwt(h.replace(/^Bearer\s+/i, ''));
    if (p.token_use !== 'access') throw new Error('not an access token');
    const user = q.userById.get(p.sub);
    if (!user) throw new Error('no user');
    res.json(claimsFor(user, p.scope, q.client.get(String(p.client_id || ''))));
  } catch {
    res.set('WWW-Authenticate', 'Bearer error="invalid_token"').status(401).json({ error: 'invalid_token' });
  }
});

// RP-initiated logout: signs out of the account server too, then returns to the app.
app.get('/logout', (req, res) => {
  if (req.session) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  res.clearCookie(SESSION_COOKIE, cookieOpts);
  const target = String(req.query.post_logout_redirect_uri || '');
  const client = q.client.get(String(req.query.client_id || ''));
  if (target && client) {
    const origins = new Set(clientRedirectUris(client).map((u) => new URL(u).origin));
    if (client.homepage) origins.add(new URL(client.homepage).origin);
    try { if (origins.has(new URL(target).origin)) return res.redirect(target); } catch { /* fall through */ }
  }
  res.redirect('/signin');
});

// Public list of apps for the "apps" launcher grid shown inside each app.
app.get('/api/apps', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.json([{ name: `${config.brand} Account`, homepage: `${config.issuer}/myaccount`, icon: `${config.issuer}/favicon.svg` }, ...launcherApps()]);
});

// ---------------------------------------------------------------- My Account

const page = (req, res, opts) => send(res, accountPage({ user: req.user, apps: launcherApps(), ...opts }));

app.get('/myaccount', requireLogin, (req, res) => {
  const u = req.user;
  const sessions = db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ? AND expires_at > ?').get(u.id, now()).n;
  const apps = db.prepare('SELECT COUNT(*) n FROM grants WHERE user_id = ?').get(u.id).n;
  page(req, res, {
    active: '/myaccount', title: 'Home',
    flash: req.query.welcome ? `Your new address is ${emailOf(u)}. Use it to sign in to Tsunami and every ${config.brand} app.` : '',
    body: `${greeting(u)}
    <div class="grid">
      <a class="tile" href="/myaccount/personal-info"><h3>Personal info</h3><p>Your name, photo and ${esc(config.brand)} address <b>${esc(emailOf(u))}</b>.</p><span class="go">Manage your info</span></a>
      <a class="tile" href="/myaccount/security"><h3>Security</h3><p>Your password and the ${sessions} device${sessions === 1 ? '' : 's'} currently signed in.</p><span class="go">Review security</span></a>
      <a class="tile" href="/myaccount/connections"><h3>Connected apps</h3><p>${apps} app${apps === 1 ? '' : 's'} can sign you in with this account.</p><span class="go">See apps</span></a>
    </div>`,
  });
});

app.get('/myaccount/personal-info', requireLogin, (req, res) => {
  const u = req.user;
  page(req, res, {
    active: '/myaccount/personal-info', title: 'Personal info',
    flash: { verify: 'We sent a verification link to your recovery email. Open it to finish setting it up.', bademail: 'That email address doesn\'t look right.', samedomain: `Use an address outside ${config.emailDomain}, so you can still reach it if you're locked out.`, saved: 'Saved' }[req.query.m] || (req.query.saved ? 'Saved' : ''),
    body: `<h1 class="page-h">Personal info</h1><p class="muted center">Info about you and your preferences across ${esc(config.brand)} apps</p>
    <section class="panel">
      <h2>Profile picture</h2>
      <form class="avatar-form" method="post" action="/myaccount/avatar?_csrf=__CSRF__" enctype="multipart/form-data">
        <img class="avatar huge" src="${esc(pictureOf(u))}" alt="">
        <div><p class="muted">A picture helps people recognize you across Tsunami and other apps.</p>
        <label class="btn outline file">Choose photo<input type="file" name="avatar" accept="image/png,image/jpeg,image/webp,image/gif" onchange="this.form.submit()"></label>
        ${u.avatar ? `<button class="btn text" name="remove" value="1" formaction="/myaccount/avatar?_csrf=__CSRF__&remove=1">Remove</button>` : ''}</div>
      </form>
    </section>
    <section class="panel">
      <h2>Basic info</h2>
      <form method="post" action="/myaccount/personal-info"><input type="hidden" name="_csrf" value="__CSRF__">
        <div class="row2">${field({ name: 'first_name', label: 'First name', value: u.first_name })}${field({ name: 'last_name', label: 'Last name', value: u.last_name, required: false })}</div>
        ${field({ name: 'birthday', label: 'Birthday', type: 'date', value: u.birthday || '', required: false })}
        <div class="actions end"><button class="btn">Save</button></div>
      </form>
    </section>
    <section class="panel">
      <h2>Contact info</h2>
      <div class="kv"><span>${esc(config.brand)} address</span><b>${esc(emailOf(u))}</b></div>
      <form method="post" action="/myaccount/recovery"><input type="hidden" name="_csrf" value="__CSRF__">
        ${field({ name: 'recovery_email', label: 'Recovery email', type: 'email', value: u.recovery_email || '', required: false })}
        <p class="hint">Used to reset your password if you're ever locked out. Use an address outside ${esc(config.emailDomain)}.
          ${u.recovery_email ? (u.recovery_verified ? '<span class="pill ok">Verified</span>' : '<span class="pill warn">Not verified</span>') : ''}</p>
        <div class="actions end">${u.recovery_email && !u.recovery_verified ? `<button class="btn text" formaction="/myaccount/recovery/resend">Resend verification</button>` : ''}<button class="btn">Save</button></div>
      </form>
    </section>`,
  });
});

app.post('/myaccount/personal-info', requireLogin, checkCsrf, (req, res) => {
  const first = String(req.body.first_name || '').trim().slice(0, 60);
  if (!first) return res.redirect('/myaccount/personal-info');
  const bd = /^\d{4}-\d{2}-\d{2}$/.test(req.body.birthday || '') ? req.body.birthday : null;
  db.prepare('UPDATE users SET first_name = ?, last_name = ?, birthday = ?, updated_at = ? WHERE id = ?')
    .run(first, String(req.body.last_name || '').trim().slice(0, 60), bd, now(), req.user.id);
  res.redirect('/myaccount/personal-info?saved=1');
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
app.post('/myaccount/recovery', requireLogin, checkCsrf, async (req, res) => {
  const em = String(req.body.recovery_email || '').trim().toLowerCase().slice(0, 200);
  const u = req.user;
  if (em && !EMAIL_RE.test(em)) return res.redirect('/myaccount/personal-info?m=bademail');
  if (em && em.endsWith('@' + config.emailDomain.toLowerCase())) return res.redirect('/myaccount/personal-info?m=samedomain');
  if (em === (u.recovery_email || '')) return res.redirect('/myaccount/personal-info');
  if (u.recovery_email && u.recovery_verified) {
    alert(req, u, { subject: 'Recovery email changed', what: `The recovery email for your ${config.brand} Account was ${em ? `changed to ${em}` : 'removed'}.`, critical: true });
  }
  db.prepare('UPDATE users SET recovery_email = ?, recovery_verified = 0, updated_at = ? WHERE id = ?').run(em || null, now(), u.id);
  logEvent(req, u.id, 'recovery_set', em || 'removed');
  if (em) await sendRecoveryVerification(u, em);
  res.redirect(`/myaccount/personal-info?m=${em ? 'verify' : 'saved'}`);
});

app.post('/myaccount/recovery/resend', requireLogin, checkCsrf, async (req, res) => {
  if (req.user.recovery_email && !req.user.recovery_verified) await sendRecoveryVerification(req.user, req.user.recovery_email);
  res.redirect('/myaccount/personal-info?m=verify');
});

const upload = multer({
  storage: multer.diskStorage({
    destination: path.join(config.dataDir, 'avatars'),
    filename: (req, file, cb) => cb(null, `${req.user.id}-${Date.now()}${{ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[file.mimetype] || ''}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.mimetype)),
});

app.post('/myaccount/avatar', requireLogin, (req, res, next) => {
  // multipart forms carry the CSRF token in the query string
  req.body = { _csrf: req.query._csrf };
  checkCsrf(req, res, next);
}, upload.single('avatar'), (req, res) => {
  const old = req.user.avatar;
  if (req.query.remove || req.file) {
    db.prepare('UPDATE users SET avatar = ?, updated_at = ? WHERE id = ?').run(req.file ? req.file.filename : null, now(), req.user.id);
    if (old) fs.rm(path.join(config.dataDir, 'avatars', path.basename(old)), { force: true }, () => {});
  }
  res.redirect('/myaccount/personal-info?saved=1');
});

app.get('/myaccount/security', requireLogin, (req, res) => {
  const u = req.user;
  const sessions = db.prepare('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen DESC').all(u.id, now());
  const trusted = db.prepare('SELECT COUNT(*) n FROM trusted_devices WHERE user_id = ? AND expires_at > ?').get(u.id, now()).n;
  const events = recentEvents(u.id);
  const msg = {
    pw: 'Password changed. Other devices were signed out.', badpw: 'Current password is wrong.',
    short: 'New password must be 8+ characters and match the confirmation.', out: 'Signed out.',
    untrusted: 'Devices will ask for a verification code at the next sign-in.', '2sv_off': '2-Step Verification is off.',
  }[req.query.m] || '';
  const row = (href, icon, title, value, status) => `<a class="srow" href="${href}"><span class="sicon">${icon}</span><span class="stitle">${title}</span>
    <span class="sval">${status ? `<span class="dot ${status}"></span>` : ''}${value}</span><svg viewBox="0 0 24 24" width="20" height="20"><path d="m9.4 18.4-.7-.7 5.6-5.6-5.7-5.7.7-.7 6.4 6.4z"/></svg></a>`;
  const shield = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5l-9-4z"/></svg>';
  const keyI = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M12.65 10A6 6 0 1 0 12.65 14H17v4h4v-4h2v-4H12.65zM7 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>';
  const mailI = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z"/></svg>';
  const st = secondSteps(u);
  const apps = db.prepare('SELECT COUNT(*) n FROM app_passwords WHERE user_id = ?').get(u.id).n;
  const personI = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h11.26a6.98 6.98 0 0 1-.26-1.86c0-1.6.54-3.07 1.44-4.25C13.1 14.3 11.4 14 10 14zm11.5 1.5a2.5 2.5 0 1 0-3.5 2.29V22l1 1 1.5-1.5-1-1 1-1-.8-.8a2.5 2.5 0 0 0 1.8-2.2z"/></svg>';
  const phoneI = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M17 1H7c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-2-2-2zm0 18H7V5h10v14z"/></svg>';
  const appI = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z"/></svg>';
  const allGood = u.two_step && u.recovery_email && u.recovery_verified;
  page(req, res, {
    active: '/myaccount/security', title: 'Security', flash: msg,
    body: `<h1 class="page-h">Security</h1><p class="muted center">Settings and recommendations to help you keep your account secure</p>
    <section class="panel checkup ${allGood ? 'good' : 'warn'}">
      <h2>${allGood ? 'Your account is protected' : 'You have security recommendations'}</h2>
      <p class="muted">${allGood ? 'The Security Checkup checked your account and found no recommended actions.'
        : [!u.two_step && 'Turn on 2-Step Verification so a stolen password isn\'t enough to get in.', !(u.recovery_email && u.recovery_verified) && 'Add and verify a recovery email so you can reset your password if you forget it.'].filter(Boolean).join(' ')}</p>
    </section>
    <section class="panel">
      <h2>How you sign in to ${esc(config.brand)}</h2><p class="muted">Make sure you can always access your ${esc(config.brand)} Account by keeping this information up to date</p>
      <div class="srows">
        ${row('/myaccount/two-step', shield, '2-Step Verification', u.two_step ? `On since ${new Date(u.totp_enabled_at || u.updated_at).toLocaleDateString()}` : 'Off', u.two_step ? 'ok' : 'warn')}
        ${row('/myaccount/passkeys', personI, 'Passkeys and security keys', st.passkeys ? `${st.passkeys} passkey${st.passkeys > 1 ? 's' : ''}` : 'Start using passkeys')}
        ${row('/myaccount/two-step', phoneI, '2-Step Verification phone', u.phone_verified ? esc(maskPhone(u.phone)) : smsEnabled() ? 'Add a phone number' : 'Not available on this server')}
        ${row('/myaccount/apppasswords', appI, 'App passwords', apps ? `${apps} app password${apps > 1 ? 's' : ''}` : 'For mail apps (IMAP / SMTP)')}
        ${row('#password', keyI, 'Password', `Last changed ${timeAgo(u.updated_at)}`)}
        ${row('/myaccount/personal-info', mailI, 'Recovery email', u.recovery_email ? `${esc(u.recovery_email)}${u.recovery_verified ? '' : ' (unverified)'}` : 'Add an email address', u.recovery_email && u.recovery_verified ? 'ok' : 'warn')}
      </div>
    </section>
    <section class="panel" id="password">
      <h2>Password</h2>
      <form method="post" action="/myaccount/password"><input type="hidden" name="_csrf" value="__CSRF__">
        ${field({ name: 'current', label: 'Current password', type: 'password', autocomplete: 'current-password' })}
        <div class="row2">${field({ name: 'password', label: 'New password', type: 'password', autocomplete: 'new-password' })}
        ${field({ name: 'confirm', label: 'Confirm new password', type: 'password', autocomplete: 'new-password' })}</div>
        <div class="actions end"><button class="btn">Change password</button></div>
      </form>
    </section>
    <section class="panel">
      <h2>Recent security activity</h2>
      <ul class="list">${events.map((e) => `<li><div><b>${esc(EVENT_LABELS[e.type] || e.type)}</b>${e.detail ? ` <span class="muted">· ${esc(e.detail)}</span>` : ''}
        <small>${esc(describeAgent(e.user_agent))}${e.ip ? ` · ${esc(e.ip)}` : ''}</small></div><small>${timeAgo(e.at)}</small></li>`).join('') || '<li class="muted">No security activity yet.</li>'}</ul>
    </section>
    <section class="panel">
      <h2>Your devices</h2><p class="muted">Where you're signed in to your ${esc(config.brand)} Account.</p>
      <ul class="list">${sessions.map((s) => `<li><div><b>${esc(describeAgent(s.user_agent))}</b>${s.id === req.session.id ? ' <span class="pill">This device</span>' : ''}
        <small>${esc(s.ip || '')} · active ${timeAgo(s.last_seen)} · signed in ${timeAgo(s.created_at)}</small></div>
        ${s.id === req.session.id ? '' : `<form method="post" action="/myaccount/sessions/revoke"><input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="id" value="${esc(s.id)}"><button class="btn text">Sign out</button></form>`}</li>`).join('')}</ul>
      <div class="actions end" style="margin-top:0">
      ${trusted ? `<form method="post" action="/myaccount/trusted/revoke"><input type="hidden" name="_csrf" value="__CSRF__"><button class="btn text">Forget ${trusted} trusted device${trusted === 1 ? '' : 's'}</button></form>` : ''}
      ${sessions.length > 1 ? `<form method="post" action="/myaccount/sessions/revoke"><input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="id" value="others"><button class="btn outline">Sign out of all other devices</button></form>` : ''}
      </div>
    </section>`,
  });
});

app.post('/myaccount/trusted/revoke', requireLogin, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM trusted_devices WHERE user_id = ?').run(req.user.id);
  res.clearCookie(TRUST_COOKIE, cookieOpts);
  logEvent(req, req.user.id, 'devices_untrusted');
  res.redirect('/myaccount/security?m=untrusted');
});

app.post('/myaccount/password', requireLogin, checkCsrf, async (req, res) => {
  if (!(await bcrypt.compare(String(req.body.current || ''), req.user.password_hash))) return res.redirect('/myaccount/security?m=badpw');
  const pw = String(req.body.password || '');
  if (pw.length < 8 || pw !== req.body.confirm) return res.redirect('/myaccount/security?m=short');
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(await bcrypt.hash(pw, 11), now(), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.session.id);
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(req.user.id);
  db.prepare('DELETE FROM trusted_devices WHERE user_id = ?').run(req.user.id);
  logEvent(req, req.user.id, 'password_changed');
  alert(req, req.user, { subject: 'Your password was changed', what: `The password for your ${config.brand} Account was changed.`, critical: true });
  res.redirect('/myaccount/security?m=pw');
});

app.post('/myaccount/sessions/revoke', requireLogin, checkCsrf, (req, res) => {
  if (req.body.id === 'others') db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.session.id);
  else db.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ? AND id != ?').run(req.user.id, String(req.body.id), req.session.id);
  res.redirect('/myaccount/security?m=out');
});

app.get('/myaccount/connections', requireLogin, (req, res) => {
  const rows = db.prepare(`SELECT g.*, c.name, c.homepage, c.icon, c.first_party FROM grants g JOIN clients c ON c.id = g.client_id
    WHERE g.user_id = ? ORDER BY g.last_used DESC`).all(req.user.id);
  page(req, res, {
    active: '/myaccount/connections', title: 'Connected apps', flash: req.query.removed ? 'Access removed. That app will ask you to sign in again.' : '',
    body: `<h1 class="page-h">Connected apps</h1><p class="muted center">Apps that use your ${esc(config.brand)} Account to sign you in</p>
    <section class="panel">${rows.length ? `<ul class="list">${rows.map((r) => `<li>
        <div class="app-line">${r.icon ? `<img src="${esc(r.icon)}" alt="">` : `<span class="app-ph">${esc(r.name[0])}</span>`}
          <div><b>${esc(r.name)}</b>${r.first_party ? ' <span class="pill">' + esc(config.brand) + ' app</span>' : ''}<small>Access to: ${esc(r.scope.replace('openid', 'identity').split(' ').join(', '))} · last used ${timeAgo(r.last_used)}</small></div></div>
        <form method="post" action="/myaccount/connections/remove"><input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="client_id" value="${esc(r.client_id)}"><button class="btn text danger">Remove access</button></form>
      </li>`).join('')}</ul>` : `<p class="muted">You haven't signed in to any apps with this account yet.</p>`}</section>`,
  });
});

app.post('/myaccount/connections/remove', requireLogin, checkCsrf, (req, res) => {
  db.prepare('DELETE FROM grants WHERE user_id = ? AND client_id = ?').run(req.user.id, String(req.body.client_id));
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ? AND client_id = ?').run(req.user.id, String(req.body.client_id));
  logEvent(req, req.user.id, 'app_removed', q.client.get(String(req.body.client_id))?.name || null);
  res.redirect('/myaccount/connections?removed=1');
});

// ---------------------------------------------------------------- 2-Step Verification, passkeys, app passwords (src/twostep.js)

const ctx = {
  app, q, send, page: (req, res, opts) => page(req, res, opts), checkCsrf, requireLogin, finishLogin, cookieOpts, PENDING_COOKIE, TRUST_COOKIE,
  field, cardPage, userChip, safeContinue, parseIdentifier,
};
registerTwoStep(app, ctx);

// ---------------------------------------------------------------- password reset by email

function maskEmail(e) {
  const [local, domain = ''] = String(e).split('@');
  const [host, ...tld] = domain.split('.');
  return `${local[0]}${'•'.repeat(Math.max(2, Math.min(6, local.length - 1)))}@${host[0] || ''}${'•'.repeat(Math.max(2, Math.min(5, host.length - 1)))}.${tld.join('.')}`;
}

function recoveryCard(res, { user, cont, body, heading = 'Account recovery' }) {
  send(res, cardPage({ title: `Account recovery – ${config.brand} Account`, heading, sub: `This helps show that this account really belongs to you<br><br>${userChip(user)}`, body }));
}

app.get('/signin/recovery', (req, res) => {
  const cont = safeContinue(req.query.continue);
  const user = q.userByName.get(parseIdentifier(req.query.u));
  if (!user) return res.redirect('/signin?continue=' + encodeURIComponent(cont));
  const canSms = !!(user.phone_verified && user.phone && smsEnabled());
  if ((!user.recovery_email || !user.recovery_verified) && !canSms) {
    return recoveryCard(res, { user, cont, body: `<p>This account doesn't have a verified recovery email, so ${esc(config.brand)} can't send a reset code.</p>
      <p class="hint">Ask the person who runs this server to reset it:<br><code>node scripts/admin.js reset-password ${esc(user.username)}</code></p>
      <div class="actions"><a class="btn text" href="/signin?continue=${encodeURIComponent(cont)}">Back to sign in</a><span></span></div>` });
  }
  const hasEmail = user.recovery_email && user.recovery_verified;
  const via = req.query.via === 'sms' && canSms ? 'sms' : hasEmail ? 'email' : 'sms';
  const other = via === 'email' && canSms ? `<a class="btn text" href="/signin/recovery?u=${encodeURIComponent(user.username)}&via=sms&continue=${encodeURIComponent(cont)}">Text me instead</a>`
    : via === 'sms' && hasEmail ? `<a class="btn text" href="/signin/recovery?u=${encodeURIComponent(user.username)}&via=email&continue=${encodeURIComponent(cont)}">Email me instead</a>`
      : `<a class="btn text" href="/signin?continue=${encodeURIComponent(cont)}">Cancel</a>`;
  recoveryCard(res, { user, cont, body: `<form method="post" action="/signin/recovery/send"><input type="hidden" name="_csrf" value="__CSRF__">
    <input type="hidden" name="continue" value="${esc(cont)}"><input type="hidden" name="u" value="${esc(user.username)}"><input type="hidden" name="via" value="${via}">
    <div class="factor"><svg viewBox="0 0 24 24" width="40" height="40"><path d="${via === 'sms' ? 'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12z' : 'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z'}"/></svg>
    <p class="label">${via === 'sms' ? `Get a verification code by text at <b>${esc(maskPhone(user.phone))}</b>` : `Get a verification code sent to <b>${esc(maskEmail(user.recovery_email))}</b>`}</p></div>
    <div class="actions">${other}<button class="btn">Send</button></div></form>` });
});

function renderCodeEntry(res, { user, cont, error = '', note = '', via = 'email' }) {
  recoveryCard(res, { user, cont, body: `<form method="post" action="/signin/recovery/verify"><input type="hidden" name="_csrf" value="__CSRF__">
    <input type="hidden" name="continue" value="${esc(cont)}"><input type="hidden" name="u" value="${esc(user.username)}"><input type="hidden" name="via" value="${via}">
    <p class="label">${via === 'sms' ? `A text message with a verification code was just sent to <b>${esc(maskPhone(user.phone))}</b>` : `An email with a verification code was just sent to <b>${esc(maskEmail(user.recovery_email))}</b>`}</p>
    ${note ? `<p class="hint">${note}</p>` : ''}
    ${field({ name: 'code', label: 'Enter code', autocomplete: 'one-time-code', autofocus: true, error })}
    <div class="actions"><button class="btn text" formaction="/signin/recovery/send" formnovalidate>Resend code</button><button class="btn">Next</button></div></form>` });
}

app.post('/signin/recovery/send', checkCsrf, async (req, res) => {
  const cont = safeContinue(req.body.continue);
  const user = q.userByName.get(parseIdentifier(req.body.u));
  const via = req.body.via === 'sms' ? 'sms' : 'email';
  const ok = user && (via === 'sms' ? user.phone_verified && user.phone && smsEnabled() : user.recovery_email && user.recovery_verified);
  if (!ok) return res.redirect('/signin?continue=' + encodeURIComponent(cont));
  const prev = db.prepare('SELECT * FROM recovery_codes WHERE user_id = ?').get(user.id);
  if (prev && now() - prev.sent_at < 60e3) return renderCodeEntry(res, { user, cont, via, note: via === 'sms' ? 'A code was sent less than a minute ago.' : 'A code was sent less than a minute ago — check your inbox and spam folder.' });
  if (rateLimited(`recovery|${user.id}`, 5, 60 * 60e3)) return renderCodeEntry(res, { user, cont, via, error: 'Too many codes requested. Try again in an hour.' });
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  db.prepare(`INSERT INTO recovery_codes (user_id, code_hash, attempts, sent_at, expires_at) VALUES (?,?,0,?,?)
    ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, attempts = 0, sent_at = excluded.sent_at, expires_at = excluded.expires_at`)
    .run(user.id, sha256(`${user.id}:${code}`), now(), now() + 15 * 60e3);
  if (via === 'sms') {
    const sentSms = await sendSms(user.phone, `${code} is your ${config.brand} Account recovery code. It expires in 15 minutes.`);
    return renderCodeEntry(res, { user, cont, via, error: sentSms ? '' : 'We couldn\'t send a text message right now.' });
  }
  const sent = await sendMail({
    to: user.recovery_email, subject: `${code} is your ${config.brand} Account recovery code`,
    text: `Use this code to reset the password for ${emailOf(user)}: ${code}\n\nIt expires in 15 minutes. If you didn't ask for this, you can ignore this email — someone may have typed your address by mistake.`,
    intro: `Use this code to reset the password for <b>${esc(emailOf(user))}</b>:`, code,
    footer: `This code expires in 15 minutes. If you didn't request it, you can safely ignore this email.`,
  });
  renderCodeEntry(res, { user, cont, note: sent || mailConfigured() ? '' : 'Email isn\'t configured on this server yet, so the code was written to the accounts server log.' });
});

app.post('/signin/recovery/verify', checkCsrf, (req, res) => {
  const cont = safeContinue(req.body.continue);
  const user = q.userByName.get(parseIdentifier(req.body.u));
  if (!user) return res.redirect('/signin');
  const row = db.prepare('SELECT * FROM recovery_codes WHERE user_id = ? AND expires_at > ?').get(user.id, now());
  const via = req.body.via === 'sms' ? 'sms' : 'email';
  if (!row || row.attempts >= 5) {
    db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
    return renderCodeEntry(res, { user, cont, via, error: 'That code expired. Send a new one.' });
  }
  const code = String(req.body.code || '').replace(/\D/g, '');
  if (sha256(`${user.id}:${code}`) !== row.code_hash) {
    db.prepare('UPDATE recovery_codes SET attempts = attempts + 1 WHERE user_id = ?').run(user.id);
    return renderCodeEntry(res, { user, cont, via, error: 'Wrong code. Try again.' });
  }
  db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
  const token = randomToken(32);
  db.prepare('INSERT INTO reset_tokens (id, user_id, continue_to, expires_at) VALUES (?,?,?,?)').run(sha256(token), user.id, cont, now() + 15 * 60e3);
  renderNewPassword(res, { user, token });
});

function renderNewPassword(res, { user, token, error = '' }) {
  recoveryCard(res, { user, heading: 'Change password', body: `<form method="post" action="/signin/recovery/reset"><input type="hidden" name="_csrf" value="__CSRF__">
    <input type="hidden" name="token" value="${esc(token)}">
    <input type="hidden" name="username" value="${esc(user.username)}" autocomplete="username">
    <p class="label">Create a strong password with a mix of letters, numbers and symbols</p>
    ${field({ name: 'password', label: 'New password', type: 'password', autocomplete: 'new-password', autofocus: true, error })}
    ${field({ name: 'confirm', label: 'Confirm', type: 'password', autocomplete: 'new-password' })}
    <div class="actions"><span></span><button class="btn">Save password</button></div></form>` });
}

app.post('/signin/recovery/reset', checkCsrf, async (req, res) => {
  const row = db.prepare('SELECT * FROM reset_tokens WHERE id = ? AND expires_at > ?').get(sha256(req.body.token || ''), now());
  if (!row) return res.redirect('/signin');
  const user = q.userById.get(row.user_id);
  const pw = String(req.body.password || '');
  if (pw.length < 8) return renderNewPassword(res, { user, token: req.body.token, error: 'Use 8 characters or more for your password' });
  if (pw !== req.body.confirm) return renderNewPassword(res, { user, token: req.body.token, error: "Those passwords didn't match. Try again." });
  db.prepare('DELETE FROM reset_tokens WHERE id = ?').run(row.id);
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(await bcrypt.hash(pw, 11), now(), user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM trusted_devices WHERE user_id = ?').run(user.id);
  logEvent(req, user.id, 'password_reset');
  alert(req, user, { subject: 'Your password was reset', what: `The password for your ${config.brand} Account was reset using your recovery email. All devices were signed out.`, critical: true });
  // 2-Step Verification still applies after a reset.
  afterPassword(req, res, q.userById.get(user.id), row.continue_to);
});

async function sendRecoveryVerification(user, email) {
  const token = randomToken(32);
  db.prepare('INSERT INTO email_verifications (id, user_id, email, expires_at) VALUES (?,?,?,?)').run(sha256(token), user.id, email, now() + 3 * 864e5);
  const link = `${config.issuer}/verify-recovery?token=${token}`;
  return sendMail({
    to: email, subject: `Verify your recovery email for ${config.brand}`,
    text: `${emailOf(user)} added this address as its recovery email. Verify it: ${link}\n\nIf you don't know this account, ignore this email.`,
    intro: `<b>${esc(emailOf(user))}</b> wants to use this address as its recovery email. Recovery emails are used to reset the password if the account owner gets locked out.`,
    button: { href: link, label: 'Verify email' },
    footer: `If you don't recognize ${esc(emailOf(user))}, you can ignore this email and the address won't be added.`,
  });
}

app.get('/verify-recovery', (req, res) => {
  const row = db.prepare('SELECT * FROM email_verifications WHERE id = ? AND expires_at > ?').get(sha256(req.query.token || ''), now());
  const user = row && q.userById.get(row.user_id);
  if (!row || !user || (user.recovery_email || '').toLowerCase() !== row.email.toLowerCase()) {
    return send(res, cardPage({ title: 'Link expired', heading: 'This link has expired', sub: 'Sign in and resend the verification email from Personal info.', body: `<div class="actions"><span></span><a class="btn" href="/myaccount/personal-info">Go to account</a></div>` }));
  }
  db.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(user.id);
  db.prepare('UPDATE users SET recovery_verified = 1 WHERE id = ?').run(user.id);
  logEvent(req, user.id, 'recovery_verified', row.email);
  send(res, cardPage({ title: 'Recovery email verified', heading: 'Recovery email verified', sub: `${esc(row.email)} can now be used to recover <b>${esc(emailOf(user))}</b>.`, body: `<div class="actions"><span></span><a class="btn" href="/myaccount/security">Done</a></div>` }));
});

// ---------------------------------------------------------------- internal directory API (first-party server apps only)

function internalClient(req) {
  const h = req.get('authorization') || '';
  if (!h.startsWith('Basic ')) return null;
  const [a, b] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  const client = q.client.get(decodeURIComponent(a || ''));
  if (!client || !client.secret_hash || !client.first_party) return null;
  const x = Buffer.from(sha256(decodeURIComponent(b || '')));
  const y = Buffer.from(client.secret_hash);
  return x.length === y.length && crypto.timingSafeEqual(x, y) ? client : null;
}

const directoryEntry = (u) => ({ sub: u.id, username: u.username, email: emailOf(u), name: fullName(u), picture: pictureOf(u) });

app.get('/api/internal/users/:username', (req, res) => {
  if (!internalClient(req)) return res.status(401).json({ error: 'invalid_client' });
  const u = q.userByName.get(parseIdentifier(req.params.username));
  if (!u) return res.status(404).json({ error: 'not_found' });
  res.json(directoryEntry(u));
});

app.get('/api/internal/directory', (req, res) => {
  if (!internalClient(req)) return res.status(401).json({ error: 'invalid_client' });
  const term = `%${String(req.query.q || '').toLowerCase().replace(/[%_]/g, '').slice(0, 50)}%`;
  const rows = db.prepare(`SELECT * FROM users WHERE lower(username) LIKE ? OR lower(first_name || ' ' || last_name) LIKE ? ORDER BY username LIMIT 10`).all(term, term);
  res.json(rows.map(directoryEntry));
});

app.post('/api/internal/authenticate', async (req, res) => {
  if (!internalClient(req)) return res.status(401).json({ error: 'invalid_client' });
  const r = await ctx.authenticateMailApp(req.body.username, req.body.password, req.body.ip);
  if (!r) return res.status(401).json({ error: 'invalid_credentials' });
  res.json({ ...directoryEntry(r.user), via: r.via });
});

registerNotifications(app, internalClient);

// ---------------------------------------------------------------- sign-in from an app's own login screen
// Suite apps with their own sign-in page (SoraLab) post the username and password here from the browser, then
// continue with the normal /authorize redirect, which finds the new session and returns straight to the app.
// Only the suite's registered apps may call it (CORS by their redirect URIs' origins), and it's JSON-only, so a
// third-party page can't silently sign someone in.
function appOrigins() {
  const out = new Set();
  for (const c of db.prepare('SELECT redirect_uris FROM clients').all()) {
    for (const u of clientRedirectUris(c)) { try { out.add(new URL(u).origin); } catch { /* skip */ } }
  }
  return out;
}
function signinCors(req, res) {
  const origin = req.get('origin');
  if (!origin || !appOrigins().has(origin)) return false;
  res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Credentials', 'true');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST');
  res.set('Vary', 'Origin');
  return true;
}
app.options('/api/signin', (req, res) => (signinCors(req, res) ? res.status(204).end() : res.status(403).end()));
app.post('/api/signin', async (req, res) => {
  if (!signinCors(req, res) || !req.is('application/json')) return res.status(403).json({ error: 'forbidden' });
  const user = q.userByName.get(parseIdentifier(req.body?.username));
  if (!user) return res.status(401).json({ error: 'unknown_user', message: `Couldn't find your ${config.brand} Account.` });
  const key = `${req.ip}|${user.id}`;
  if (rateLimited(key)) return res.status(429).json({ error: 'rate_limited', message: 'Too many failed attempts. Try again in 15 minutes.' });
  const ok = await bcrypt.compare(String(req.body?.password || ''), user.password_hash);
  if (!ok) return res.status(401).json({ error: 'wrong_password', message: 'Wrong password. Try again.' });
  clearAttempts(key);
  // 2-Step Verification happens on the account pages: the app sends the person through the usual sign-in.
  if (user.two_step && !isTrustedDevice(req, user.id)) return res.json({ two_step: true });
  finishLogin(req, res, user, '/', { json: true });
});

app.use((req, res) => res.status(404).send(cardPage({ title: 'Not found', heading: 'Page not found', sub: `<a href="/myaccount">Go to your account</a>`, body: '' })));

secure.listen(app);
listen(app, config.port, config.host, () => {
  console.log(`[accounts] ${config.brand} Account server on ${config.issuer} (listening ${config.host}:${config.port})`);
});
