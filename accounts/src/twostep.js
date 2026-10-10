// 2-Step Verification (authenticator app, text message, passkeys, backup codes),
// passwordless passkey sign-in, and app passwords for mail apps.
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import QRCode from 'qrcode';
import {
  generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { config } from './config.js';
import { db } from './db.js';
import { esc, emailOf, fullName, now, sha256, randomToken, rateLimited, describeAgent, timeAgo } from './util.js';
import { verifyTotp, newSecret, otpauthUrl, newBackupCodes } from './totp.js';
import { smsEnabled, normalizePhone, maskPhone, sendSms } from './sms.js';
import { logEvent, alert } from './security.js';

const rpID = new URL(config.issuer).hostname;
const origin = config.issuer;
const WA_COOKIE = 'hra_wa';

export function secondSteps(u) {
  const passkeys = db.prepare('SELECT COUNT(*) n FROM passkeys WHERE user_id = ?').get(u.id).n;
  const backup = db.prepare('SELECT COUNT(*) n FROM backup_codes WHERE user_id = ? AND used_at IS NULL').get(u.id).n;
  return {
    totp: !!u.totp_enabled,
    sms: !!(u.phone_verified && u.phone && smsEnabled()),
    passkey: passkeys > 0,
    backup: backup > 0,
    passkeys, backupLeft: backup,
  };
}
const hasMethod = (s) => s.totp || s.sms || s.passkey;

function saveBackupCodes(userId) {
  const codes = newBackupCodes();
  db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT INTO backup_codes (user_id, code_hash) VALUES (?,?)');
  for (const c of codes) ins.run(userId, sha256(c.replace(/\D/g, '')));
  return codes;
}

const PHONE_ICON = 'M17 1H7c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-2-2-2zm0 18H7V5h10v14zm-4.2-5.78v1.75l3.2-2.99L12.8 9v1.7c-3.11.43-4.35 2.56-4.8 4.7 1.11-1.5 2.58-2.18 4.8-2.18z';
const SMS_ICON = 'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12zM7 9h2v2H7zm4 0h2v2h-2zm4 0h2v2h-2z';
const KEY_ICON = 'M12.65 10A6 6 0 1 0 12.65 14H17v4h4v-4h2v-4H12.65zM7 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4z';
const PASSKEY_ICON = 'M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h11.26a6.98 6.98 0 0 1-.26-1.86c0-1.6.54-3.07 1.44-4.25C13.1 14.3 11.4 14 10 14zm11.5 1.5a2.5 2.5 0 1 0-3.5 2.29V22l1 1 1.5-1.5-1-1 1-1-.8-.8a2.5 2.5 0 0 0 1.8-2.2z';
const icon = (d, size = 40) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}"><path d="${d}"/></svg>`;

const WEBAUTHN_JS = `<script src="/static/webauthn.js"></script><script>
async function hraPost(url, body) { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ _csrf: '__CSRF__', ...body }) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.message || 'Something went wrong'); return d; }
function hraErr(e) { const el = document.getElementById('wa-err'); if (el) { el.textContent = e.name === 'NotAllowedError' ? 'The passkey request was cancelled or timed out.' : e.message; el.hidden = false; } }
</script>`;

export function registerTwoStep(app, ctx) {
  const { send, page, checkCsrf, requireLogin, finishLogin, cookieOpts, PENDING_COOKIE, TRUST_COOKIE, field, cardPage, userChip, q } = ctx;
  const pwField = () => field({ name: 'password', label: 'Confirm your password', type: 'password', autocomplete: 'current-password' });
  const checkPassword = async (req) => !rateLimited(`reauth|${req.user.id}`, 10) && bcrypt.compare(String(req.body.password || ''), req.user.password_hash);

  // Serve the browser half of WebAuthn from node_modules (no CDN needed).
  app.get('/static/webauthn.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(fileURLToPath(new URL('../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js', import.meta.url)));
  });

  // ---------------------------------------------------------------- challenge storage for WebAuthn
  function storeChallenge(res, challenge, purpose, userId = null) {
    const t = randomToken(24);
    db.prepare('INSERT INTO webauthn_challenges (id, challenge, user_id, purpose, expires_at) VALUES (?,?,?,?,?)').run(sha256(t), challenge, userId, purpose, now() + 5 * 60e3);
    res.cookie(WA_COOKIE, t, { ...cookieOpts, maxAge: 5 * 60e3 });
  }
  function takeChallenge(req, res, purpose) {
    const t = req.cookies[WA_COOKIE];
    if (!t) return null;
    const row = db.prepare('SELECT * FROM webauthn_challenges WHERE id = ? AND purpose = ? AND expires_at > ?').get(sha256(t), purpose, now());
    db.prepare('DELETE FROM webauthn_challenges WHERE id = ?').run(sha256(t));
    res.clearCookie(WA_COOKIE, cookieOpts);
    return row;
  }
  const passkeyRow = (id) => db.prepare('SELECT * FROM passkeys WHERE id = ?').get(id);
  const asCredential = (p) => ({ id: p.id, publicKey: new Uint8Array(p.public_key), counter: p.counter, transports: p.transports ? JSON.parse(p.transports) : undefined });

  async function verifyPasskey(req, res, purpose, userId) {
    const ch = takeChallenge(req, res, purpose);
    if (!ch) throw new Error('This request expired. Try again.');
    const resp = req.body.response;
    const pk = resp?.id && passkeyRow(resp.id);
    if (!pk || (userId && pk.user_id !== userId)) throw new Error('This passkey isn\'t registered to a Mirai Account here.');
    const v = await verifyAuthenticationResponse({ response: resp, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, credential: asCredential(pk), requireUserVerification: false });
    if (!v.verified) throw new Error('Passkey verification failed.');
    db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').run(v.authenticationInfo.newCounter, now(), pk.id);
    return pk;
  }

  // ---------------------------------------------------------------- passwordless sign-in with a passkey
  app.post('/webauthn/login/options', checkCsrf, async (req, res) => {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: [] });
    storeChallenge(res, options.challenge, 'login');
    res.json(options);
  });

  app.post('/webauthn/login/verify', checkCsrf, async (req, res) => {
    try {
      const pk = await verifyPasskey(req, res, 'login');
      const user = q.userById.get(pk.user_id);
      logEvent(req, user.id, 'passkey_signin', pk.name);
      finishLogin(req, res, user, ctx.safeContinue(req.body.continue), { json: true });
    } catch (e) {
      res.status(400).json({ error: 'passkey_failed', message: e.message });
    }
  });

  // ---------------------------------------------------------------- second step at sign-in
  function pendingLogin(req) {
    const t = req.cookies[PENDING_COOKIE];
    if (!t) return null;
    const p = db.prepare('SELECT * FROM pending_logins WHERE id = ? AND expires_at > ?').get(sha256(t), now());
    return p ? { ...p, user: q.userById.get(p.user_id) } : null;
  }

  function completeSecondStep(req, res, p, { trust, json } = {}) {
    db.prepare('DELETE FROM pending_logins WHERE id = ?').run(p.id);
    res.clearCookie(PENDING_COOKIE, cookieOpts);
    if (trust) {
      const t = randomToken(32);
      db.prepare('INSERT INTO trusted_devices (id, user_id, user_agent, created_at, expires_at) VALUES (?,?,?,?,?)')
        .run(sha256(t), p.user.id, String(req.get('user-agent') || '').slice(0, 300), now(), now() + 30 * 864e5);
      res.cookie(TRUST_COOKIE, t, { ...cookieOpts, maxAge: 30 * 864e5 });
    }
    finishLogin(req, res, p.user, p.continue_to, { json });
  }

  const ORDER = ['totp', 'passkey', 'sms', 'backup'];
  function renderChallenge(req, res, { p, method, error = '', note = '', smsSent = false }) {
    const s = secondSteps(p.user);
    const avail = ORDER.filter((m) => s[m]);
    if (!avail.length) return completeSecondStep(req, res, p); // nothing left to ask for (e.g. methods removed by admin)
    const m = avail.includes(method) ? method : avail[0];
    const header = {
      heading: '2-Step Verification',
      sub: `To help keep your account safe, ${esc(config.brand)} wants to make sure it's really you trying to sign in<br><br>${userChip(p.user)}`,
    };
    const trustBox = `<label class="check"><input type="checkbox" name="trust" value="1" id="trust" checked> Don't ask again on this device</label>`;
    const other = avail.length > 1 ? `<a class="btn text" href="/signin/challenge/select">Try another way</a>` : '<span></span>';
    let body;
    if (m === 'passkey') {
      body = `<div class="factor">${icon(PASSKEY_ICON)}<p class="label">Use your passkey to confirm it's really you. Your device will ask for your fingerprint, face, screen lock or security key.</p></div>
        ${trustBox}<p id="wa-err" class="err" hidden></p>
        <div class="actions">${other}<button class="btn" id="wa-go" type="button">Continue</button></div>
        ${WEBAUTHN_JS}<script>
        document.getElementById('wa-go').onclick = async () => { try {
          const opts = await hraPost('/webauthn/second-step/options', {});
          const response = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: opts });
          const r = await hraPost('/webauthn/second-step/verify', { response, trust: document.getElementById('trust').checked });
          location.href = r.redirect; } catch (e) { hraErr(e); } };
        </script>`;
    } else if (m === 'sms' && !smsSent) {
      body = `<form method="post" action="/signin/challenge/sms"><input type="hidden" name="_csrf" value="__CSRF__">
        <div class="factor">${icon(SMS_ICON)}<p class="label">Get a verification code at <b>${esc(maskPhone(p.user.phone))}</b></p><p class="hint">Standard rates apply</p></div>
        ${error ? `<p class="err">${esc(error)}</p>` : ''}
        <div class="actions">${other}<button class="btn">Send</button></div></form>`;
    } else {
      const label = { totp: 'Get a verification code from your <b>authenticator app</b>', sms: `A text message with a 6-digit code was just sent to <b>${esc(maskPhone(p.user.phone))}</b>`, backup: 'Enter one of your 8-digit backup codes' }[m];
      body = `<form method="post" action="/signin/challenge"><input type="hidden" name="_csrf" value="__CSRF__"><input type="hidden" name="method" value="${m}">
        <div class="factor">${icon(m === 'backup' ? KEY_ICON : m === 'sms' ? SMS_ICON : PHONE_ICON)}<p class="label">${label}</p></div>
        ${note ? `<p class="hint">${note}</p>` : ''}
        ${field({ name: 'code', label: m === 'backup' ? 'Enter backup code' : 'Enter code', autocomplete: 'one-time-code', autofocus: true, error })}
        ${trustBox}
        <div class="actions">${other}<button class="btn">Next</button></div></form>`;
    }
    send(res, cardPage({ title: `2-Step Verification – ${config.brand} Account`, ...header, body }));
  }

  app.get('/signin/challenge', (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.redirect('/signin');
    renderChallenge(req, res, { p, method: req.query.method });
  });

  app.get('/signin/challenge/select', (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.redirect('/signin');
    const s = secondSteps(p.user);
    const rows = [
      s.totp && ['totp', PHONE_ICON, 'Get a verification code from the <b>authenticator app</b>'],
      s.passkey && ['passkey', PASSKEY_ICON, 'Use your <b>passkey</b>'],
      s.sms && ['sms', SMS_ICON, `Get a verification code at <b>${esc(maskPhone(p.user.phone))}</b>`],
      s.backup && ['backup', KEY_ICON, 'Enter one of your <b>8-digit backup codes</b>'],
    ].filter(Boolean);
    send(res, cardPage({
      title: 'Choose how to sign in', heading: 'Choose how you want to sign in:', sub: userChip(p.user),
      body: rows.map(([k, d, l]) => `<a class="account-row" href="/signin/challenge?method=${k}"><span class="plus">${icon(d, 22)}</span><span>${l}</span></a>`).join('')
        + `<p class="hint" style="margin-top:16px">Locked out? The person who runs this server can help with <code>admin.js disable-2sv</code>.</p>`,
    }));
  });

  async function sendSmsCode(user, purpose, phone) {
    const prev = db.prepare('SELECT * FROM sms_codes WHERE user_id = ? AND purpose = ?').get(user.id, purpose);
    if (prev && now() - prev.sent_at < 60e3 && prev.phone === phone) return { ok: true, note: 'A code was sent less than a minute ago.' };
    if (rateLimited(`sms|${user.id}`, 5, 3600e3)) return { ok: false, error: 'Too many text messages. Try again in an hour.' };
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    db.prepare(`INSERT INTO sms_codes (user_id, purpose, phone, code_hash, attempts, sent_at, expires_at) VALUES (?,?,?,?,0,?,?)
      ON CONFLICT(user_id, purpose) DO UPDATE SET phone = excluded.phone, code_hash = excluded.code_hash, attempts = 0, sent_at = excluded.sent_at, expires_at = excluded.expires_at`)
      .run(user.id, purpose, phone, sha256(`${user.id}:${purpose}:${code}`), now(), now() + 10 * 60e3);
    const ok = await sendSms(phone, `${code} is your ${config.brand} verification code. Don't share it with anyone.`);
    return ok ? { ok: true } : { ok: false, error: 'We couldn\'t send a text message right now. Try another way.' };
  }

  function checkSmsCode(user, purpose, code) {
    const row = db.prepare('SELECT * FROM sms_codes WHERE user_id = ? AND purpose = ? AND expires_at > ?').get(user.id, purpose, now());
    if (!row || row.attempts >= 5) return null;
    if (sha256(`${user.id}:${purpose}:${String(code || '').replace(/\D/g, '')}`) !== row.code_hash) {
      db.prepare('UPDATE sms_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?').run(user.id, purpose);
      return null;
    }
    db.prepare('DELETE FROM sms_codes WHERE user_id = ? AND purpose = ?').run(user.id, purpose);
    return row;
  }
  ctx.sendSmsCode = sendSmsCode;
  ctx.checkSmsCode = checkSmsCode;

  app.post('/signin/challenge/sms', checkCsrf, async (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.redirect('/signin');
    if (!secondSteps(p.user).sms) return res.redirect('/signin/challenge');
    const r = await sendSmsCode(p.user, 'signin', p.user.phone);
    renderChallenge(req, res, { p, method: 'sms', smsSent: r.ok, error: r.error || '', note: r.note || '' });
  });

  app.post('/signin/challenge', checkCsrf, (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.redirect('/signin');
    const method = ['totp', 'sms', 'backup'].includes(req.body.method) ? req.body.method : 'totp';
    if (p.attempts >= 6) {
      db.prepare('DELETE FROM pending_logins WHERE id = ?').run(p.id);
      res.clearCookie(PENDING_COOKIE, cookieOpts);
      return res.redirect('/signin?continue=' + encodeURIComponent(p.continue_to));
    }
    db.prepare('UPDATE pending_logins SET attempts = attempts + 1 WHERE id = ?').run(p.id);
    const u = p.user;
    let ok = false;
    if (method === 'totp' && u.totp_enabled) {
      const step = verifyTotp(u.totp_secret, req.body.code, u.totp_last_step);
      if (step) { ok = true; db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, u.id); }
    } else if (method === 'sms') {
      ok = !!checkSmsCode(u, 'signin', req.body.code);
    } else if (method === 'backup') {
      const code = String(req.body.code || '').replace(/\D/g, '');
      const info = code.length === 8 && db.prepare('UPDATE backup_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL').run(now(), u.id, sha256(code));
      if (info && info.changes) {
        ok = true;
        const left = db.prepare('SELECT COUNT(*) n FROM backup_codes WHERE user_id = ? AND used_at IS NULL').get(u.id).n;
        logEvent(req, u.id, 'backup_code_used', `${left} left`);
        alert(req, u, { subject: 'A backup code was used to sign in', what: `A backup code was used to sign in to your ${config.brand} Account. You have ${left} backup code${left === 1 ? '' : 's'} left.`, critical: true });
      }
    }
    if (!ok) return renderChallenge(req, res, { p, method, smsSent: true, error: 'Wrong code. Try again.' });
    completeSecondStep(req, res, p, { trust: !!req.body.trust });
  });

  app.post('/webauthn/second-step/options', checkCsrf, async (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.status(400).json({ message: 'Sign-in expired. Start again.' });
    const creds = db.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').all(p.user.id);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })) });
    storeChallenge(res, options.challenge, 'second_step', p.user.id);
    res.json(options);
  });

  app.post('/webauthn/second-step/verify', checkCsrf, async (req, res) => {
    const p = pendingLogin(req);
    if (!p) return res.status(400).json({ message: 'Sign-in expired. Start again.' });
    try {
      await verifyPasskey(req, res, 'second_step', p.user.id);
      completeSecondStep(req, res, p, { trust: !!req.body.trust, json: true });
    } catch (e) { res.status(400).json({ message: e.message }); }
  });

  // ---------------------------------------------------------------- settings page
  function backupCodesPage(req, res, codes, intro) {
    page(req, res, {
      active: '/myaccount/security', title: 'Backup codes',
      body: `<h1 class="page-h">Backup codes</h1>
      <section class="panel"><p>${intro}</p><p class="muted">Each code can be used once. Keep them somewhere safe — they're your way back in if you lose your phone.</p>
        <ol class="codes">${codes.map((c) => `<li>${c}</li>`).join('')}</ol>
        <div class="actions end">
          <a class="btn text" download="${esc(config.brand)}-backup-codes.txt" href="data:text/plain;charset=utf-8,${encodeURIComponent(`${config.brand} backup codes for ${emailOf(req.user)}\n\n${codes.join('\n')}\n`)}">Download</a>
          <button class="btn text" onclick="window.print()">Print</button>
          <a class="btn" href="/myaccount/two-step">Done</a></div></section>`,
    });
  }

  function turnOn(req, u) {
    db.prepare('UPDATE users SET two_step = 1, totp_enabled_at = COALESCE(totp_enabled_at, ?) WHERE id = ?').run(now(), u.id);
    logEvent(req, u.id, '2sv_on');
    alert(req, u, { subject: '2-Step Verification turned on', what: `2-Step Verification was turned on for your ${config.brand} Account. You'll need a second step when you sign in on a new device.`, critical: true });
    const codes = saveBackupCodes(u.id);
    // This browser just proved it has the second step, so trust it.
    return codes;
  }
  function trustThisDevice(req, res, u) {
    const t = randomToken(32);
    db.prepare('INSERT INTO trusted_devices (id, user_id, user_agent, created_at, expires_at) VALUES (?,?,?,?,?)').run(sha256(t), u.id, String(req.get('user-agent') || '').slice(0, 300), now(), now() + 30 * 864e5);
    res.cookie(TRUST_COOKIE, t, { ...cookieOpts, maxAge: 30 * 864e5 });
  }

  app.get('/myaccount/two-step', requireLogin, (req, res) => {
    const u = req.user;
    const s = secondSteps(u);
    const flash = { badpw: 'Wrong password. Try again.', on: '2-Step Verification is on.', off: '2-Step Verification is off.', phone: 'Phone number verified.', phoneoff: 'Phone number removed.', totpoff: 'Authenticator removed.', needmethod: 'Add a second step first: a passkey, an authenticator app or a phone number.', nosms: 'Text messages aren\'t set up on this server.' }[req.query.m] || '';
    const row = (d, title, desc, action) => `<div class="method"><span class="micon">${icon(d, 28)}</span><div class="mtext"><b>${title}</b><small>${desc}</small></div><div class="maction">${action}</div></div>`;
    page(req, res, {
      active: '/myaccount/security', title: '2-Step Verification', flash,
      body: `<h1 class="page-h">2-Step Verification</h1>
      <section class="panel ${u.two_step ? 'checkup good' : 'hero2'}">
        <h2>${u.two_step ? '<span class="dot ok"></span> 2-Step Verification is on' : 'Protect your account with 2-Step Verification'}</h2>
        <p class="muted">${u.two_step ? `On since ${new Date(u.totp_enabled_at || u.updated_at).toLocaleDateString()}. When you sign in on a new device, you'll confirm with one of the second steps below. Trusted devices won't ask again for 30 days.`
          : 'Prevent hackers from accessing your account with an additional layer of security. After your password, you\'ll confirm it\'s you with a passkey, an authenticator app or a text message.'}</p>
        ${!u.two_step && hasMethod(s) ? `<form method="post" action="/myaccount/two-step/on"><input type="hidden" name="_csrf" value="__CSRF__">${pwField()}<div class="actions end"><button class="btn">Turn on 2-Step Verification</button></div></form>`
          : !u.two_step ? '<p class="hint">Add a second step below to get started.</p>' : ''}
      </section>
      <section class="panel"><h2>Second steps</h2><p class="muted">Make sure you can access your account by keeping this information up to date.</p>
        ${row(PASSKEY_ICON, 'Passkeys and security keys', s.passkeys ? `${s.passkeys} passkey${s.passkeys > 1 ? 's' : ''}` : 'Use your fingerprint, face, screen lock or a security key', `<a class="btn outline" href="/myaccount/passkeys">${s.passkeys ? 'Manage' : 'Add passkey'}</a>`)}
        ${row(PHONE_ICON, 'Authenticator', u.totp_enabled ? 'Codes from your authenticator app' : 'Google Authenticator, Microsoft Authenticator, Authy, 1Password, Aegis…',
          u.totp_enabled ? `<form method="post" action="/myaccount/two-step/totp-remove" class="inline"><input type="hidden" name="_csrf" value="__CSRF__"><input type="password" name="password" placeholder="Password" required class="mini"><button class="btn text danger">Remove</button></form>`
            : `<form method="post" action="/myaccount/two-step/start" class="inline"><input type="hidden" name="_csrf" value="__CSRF__"><input type="password" name="password" placeholder="Password" required class="mini"><button class="btn outline">Set up</button></form>`)}
        ${row(SMS_ICON, '2-Step Verification phone', u.phone_verified ? esc(maskPhone(u.phone)) : smsEnabled() ? 'Get codes by text message' : 'Text messages aren\'t set up on this server (SMS_PROVIDER)',
          u.phone_verified ? `<form method="post" action="/myaccount/phone/remove" class="inline"><input type="hidden" name="_csrf" value="__CSRF__"><input type="password" name="password" placeholder="Password" required class="mini"><button class="btn text danger">Remove</button></form>`
            : smsEnabled() ? '<a class="btn outline" href="/myaccount/phone">Add phone</a>' : '')}
        ${row(KEY_ICON, 'Backup codes', s.backupLeft ? `${s.backupLeft} of 10 codes left` : 'One-time codes for when you don\'t have your phone',
          `<form method="post" action="/myaccount/two-step/backup-codes" class="inline"><input type="hidden" name="_csrf" value="__CSRF__"><input type="password" name="password" placeholder="Password" required class="mini"><button class="btn outline">${s.backupLeft ? 'New codes' : 'Get codes'}</button></form>`)}
      </section>
      ${u.two_step ? `<section class="panel"><h2>Turn off 2-Step Verification</h2><p class="muted">Your account will only be protected by your password. Your second steps stay saved.</p>
        <form method="post" action="/myaccount/two-step/disable"><input type="hidden" name="_csrf" value="__CSRF__">${pwField()}<div class="actions end"><button class="btn danger-fill">Turn off</button></div></form></section>` : ''}`,
    });
  });

  app.post('/myaccount/two-step/on', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    if (!hasMethod(secondSteps(req.user))) return res.redirect('/myaccount/two-step?m=needmethod');
    const codes = turnOn(req, req.user);
    trustThisDevice(req, res, req.user);
    backupCodesPage(req, res, codes, '<b>2-Step Verification is on.</b> Save these backup codes now — this is the only time they\'re shown.');
  });

  app.post('/myaccount/two-step/disable', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    const u = req.user;
    db.prepare('UPDATE users SET two_step = 0 WHERE id = ?').run(u.id);
    db.prepare('DELETE FROM trusted_devices WHERE user_id = ?').run(u.id);
    logEvent(req, u.id, '2sv_off');
    alert(req, u, { subject: '2-Step Verification turned off', what: `2-Step Verification was turned off for your ${config.brand} Account. It's now protected only by your password.`, critical: true });
    res.redirect('/myaccount/two-step?m=off');
  });

  app.post('/myaccount/two-step/backup-codes', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    const codes = saveBackupCodes(req.user.id);
    logEvent(req, req.user.id, 'backup_codes');
    backupCodesPage(req, res, codes, 'Your new backup codes. Previous codes no longer work.');
  });

  // ---- authenticator app
  async function renderSetup(req, res, secret, error = '') {
    const url = otpauthUrl({ secret, account: emailOf(req.user), issuer: config.brand });
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 200, color: { dark: '#000', light: '#fff' } });
    page(req, res, {
      active: '/myaccount/security', title: 'Set up authenticator', flash: error,
      body: `<h1 class="page-h">Set up authenticator app</h1>
      <section class="panel setup">
        <ol class="steps"><li>Open your authenticator app and tap <b>+</b></li><li>Scan this QR code, or enter the setup key</li><li>Enter the 6-digit code the app shows</li></ol>
        <div class="qr-row"><div class="qr">${svg}</div>
          <div><p class="muted">Can't scan it? Enter this key:</p><code class="key">${secret.match(/.{1,4}/g).join(' ')}</code><p class="hint">Time-based · ${esc(emailOf(req.user))}</p></div></div>
        <form method="post" action="/myaccount/two-step/enable"><input type="hidden" name="_csrf" value="__CSRF__">
          ${field({ name: 'code', label: 'Enter 6-digit code', autocomplete: 'one-time-code', autofocus: true })}
          <div class="actions end"><a class="btn text" href="/myaccount/two-step">Cancel</a><button class="btn">Verify</button></div></form>
      </section>`,
    });
  }

  app.post('/myaccount/two-step/start', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    const secret = newSecret();
    db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(secret, req.user.id);
    renderSetup(req, res, secret);
  });

  app.post('/myaccount/two-step/enable', requireLogin, checkCsrf, async (req, res) => {
    const u = req.user;
    if (!u.totp_pending) return res.redirect('/myaccount/two-step');
    const step = verifyTotp(u.totp_pending, req.body.code, 0);
    if (!step) return renderSetup(req, res, u.totp_pending, 'Wrong code. Check the time on your phone and try again.');
    db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled = 1, totp_last_step = ? WHERE id = ?').run(step, u.id);
    if (!u.two_step) {
      const codes = turnOn(req, u);
      trustThisDevice(req, res, u);
      return backupCodesPage(req, res, codes, '<b>2-Step Verification is on.</b> Save these backup codes now — this is the only time they\'re shown.');
    }
    logEvent(req, u.id, 'authenticator_added');
    res.redirect('/myaccount/two-step?m=on');
  });

  function dropTwoStepIfEmpty(req, userId) {
    const u = q.userById.get(userId);
    if (u.two_step && !hasMethod(secondSteps(u))) {
      db.prepare('UPDATE users SET two_step = 0 WHERE id = ?').run(u.id);
      logEvent(req, u.id, '2sv_off', 'no second steps left');
    }
  }

  app.post('/myaccount/two-step/totp-remove', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    db.prepare('UPDATE users SET totp_secret = NULL, totp_enabled = 0, totp_last_step = 0 WHERE id = ?').run(req.user.id);
    logEvent(req, req.user.id, 'authenticator_removed');
    dropTwoStepIfEmpty(req, req.user.id);
    res.redirect('/myaccount/two-step?m=totpoff');
  });

  // ---- phone number
  function phonePage(req, res, { error = '', sent = null, value = '' } = {}) {
    page(req, res, {
      active: '/myaccount/security', title: '2-Step Verification phone',
      body: `<h1 class="page-h">2-Step Verification phone</h1>
      <section class="panel">${sent ? `
        <p>We sent a 6-digit code to <b>${esc(maskPhone(sent))}</b>.</p>
        <form method="post" action="/myaccount/phone/verify"><input type="hidden" name="_csrf" value="__CSRF__">
          ${field({ name: 'code', label: 'Enter code', autocomplete: 'one-time-code', autofocus: true, error })}
          <div class="actions end"><a class="btn text" href="/myaccount/phone">Use a different number</a><button class="btn">Verify</button></div></form>`
        : `
        <p class="muted">${esc(config.brand)} will send a code to this number when you sign in on a new device or need to reset your password.</p>
        <form method="post" action="/myaccount/phone"><input type="hidden" name="_csrf" value="__CSRF__">
          ${field({ name: 'phone', label: `Phone number (e.g. ${config.smsDefaultCountry} 555 123 4567)`, type: 'tel', value, autocomplete: 'tel', autofocus: true, error })}
          ${pwField()}
          <div class="actions end"><a class="btn text" href="/myaccount/two-step">Cancel</a><button class="btn">Send code</button></div></form>`}
      </section>`,
    });
  }

  app.get('/myaccount/phone', requireLogin, (req, res) => (smsEnabled() ? phonePage(req, res) : res.redirect('/myaccount/two-step?m=nosms')));

  app.post('/myaccount/phone', requireLogin, checkCsrf, async (req, res) => {
    if (!smsEnabled()) return res.redirect('/myaccount/two-step?m=nosms');
    if (!(await checkPassword(req))) return phonePage(req, res, { value: req.body.phone, error: 'Wrong password' });
    const phone = normalizePhone(req.body.phone);
    if (!phone) return phonePage(req, res, { value: req.body.phone, error: 'That phone number doesn\'t look right' });
    const r = await sendSmsCode(req.user, 'verify_phone', phone);
    if (!r.ok) return phonePage(req, res, { value: req.body.phone, error: r.error });
    phonePage(req, res, { sent: phone });
  });

  app.post('/myaccount/phone/verify', requireLogin, checkCsrf, (req, res) => {
    const row = checkSmsCode(req.user, 'verify_phone', req.body.code);
    if (!row) {
      const pending = db.prepare(`SELECT phone FROM sms_codes WHERE user_id = ? AND purpose = 'verify_phone'`).get(req.user.id);
      return pending ? phonePage(req, res, { sent: pending.phone, error: 'Wrong code. Try again.' }) : res.redirect('/myaccount/phone');
    }
    db.prepare('UPDATE users SET phone = ?, phone_verified = 1 WHERE id = ?').run(row.phone, req.user.id);
    logEvent(req, req.user.id, 'phone_added', maskPhone(row.phone));
    alert(req, req.user, { subject: '2-Step Verification phone added', what: `The phone number ${maskPhone(row.phone)} was added to your ${config.brand} Account for verification codes.`, critical: true });
    res.redirect('/myaccount/two-step?m=phone');
  });

  app.post('/myaccount/phone/remove', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/two-step?m=badpw');
    db.prepare('UPDATE users SET phone = NULL, phone_verified = 0 WHERE id = ?').run(req.user.id);
    logEvent(req, req.user.id, 'phone_removed');
    dropTwoStepIfEmpty(req, req.user.id);
    res.redirect('/myaccount/two-step?m=phoneoff');
  });

  // ---- passkeys
  app.get('/myaccount/passkeys', requireLogin, (req, res) => {
    const list = db.prepare('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    const flash = { removed: 'Passkey removed.', added: 'Passkey created. You can now sign in with it.' }[req.query.m] || '';
    page(req, res, {
      active: '/myaccount/security', title: 'Passkeys', flash,
      body: `<h1 class="page-h">Passkeys and security keys</h1>
      <section class="panel hero2">
        <h2>Sign in without a password</h2>
        <p class="muted">With passkeys you sign in with your fingerprint, face, screen lock or a hardware security key. They can't be phished, and they also work as your second step.</p>
        <p id="wa-unsupported" class="hint" hidden>Passkeys need a secure connection: open this page over <b>https</b> (or on <b>localhost</b>) in a current browser.</p>
        <p id="wa-err" class="err" hidden></p>
        <div class="actions end"><button class="btn" id="wa-create" type="button">+ Create a passkey</button></div>
      </section>
      <section class="panel"><h2>Your passkeys</h2>
        <ul class="list">${list.map((p) => `<li><div><b>${esc(p.name)}</b>${p.backed_up ? ' <span class="pill">Synced</span>' : ''}
          <small>Created ${timeAgo(p.created_at)} · ${p.last_used ? `last used ${timeAgo(p.last_used)}` : 'never used'}</small></div>
          <form method="post" action="/myaccount/passkeys/${encodeURIComponent(p.id)}/delete" onsubmit="return confirm('Remove this passkey?')"><input type="hidden" name="_csrf" value="__CSRF__"><button class="btn text danger">Remove</button></form></li>`).join('') || '<li class="muted">You haven\'t created any passkeys yet.</li>'}</ul>
      </section>
      ${WEBAUTHN_JS}<script>
      if (!window.PublicKeyCredential || !window.isSecureContext) { document.getElementById('wa-unsupported').hidden = false; document.getElementById('wa-create').disabled = true; }
      document.getElementById('wa-create').onclick = async () => { try {
        const opts = await hraPost('/webauthn/register/options', {});
        const response = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: opts });
        await hraPost('/webauthn/register/verify', { response });
        location.href = '/myaccount/passkeys?m=added'; } catch (e) { hraErr(e); } };
      </script>`,
    });
  });

  app.post('/webauthn/register/options', requireLogin, checkCsrf, async (req, res) => {
    const u = req.user;
    const existing = db.prepare('SELECT id, transports FROM passkeys WHERE user_id = ?').all(u.id);
    const options = await generateRegistrationOptions({
      rpName: `${config.brand} Account`, rpID, userName: emailOf(u), userDisplayName: fullName(u),
      userID: new TextEncoder().encode(u.id), attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
    storeChallenge(res, options.challenge, 'register', u.id);
    res.json(options);
  });

  app.post('/webauthn/register/verify', requireLogin, checkCsrf, async (req, res) => {
    const ch = takeChallenge(req, res, 'register');
    if (!ch || ch.user_id !== req.user.id) return res.status(400).json({ message: 'This request expired. Try again.' });
    try {
      const v = await verifyRegistrationResponse({ response: req.body.response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
      if (!v.verified) throw new Error('Passkey could not be verified.');
      const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
      const name = String(req.body.name || '').trim().slice(0, 60) || describeAgent(req.get('user-agent'));
      db.prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, device_type, backed_up, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(credential.id, req.user.id, Buffer.from(credential.publicKey), credential.counter, JSON.stringify(credential.transports || req.body.response?.response?.transports || []), name, credentialDeviceType, credentialBackedUp ? 1 : 0, now());
      logEvent(req, req.user.id, 'passkey_added', name);
      alert(req, req.user, { subject: 'A passkey was added to your account', what: `A passkey (${name}) was added to your ${config.brand} Account. It can be used to sign in.`, critical: true });
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ message: e.message }); }
  });

  app.post('/myaccount/passkeys/:id/delete', requireLogin, checkCsrf, (req, res) => {
    const pk = db.prepare('SELECT * FROM passkeys WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (pk) {
      db.prepare('DELETE FROM passkeys WHERE id = ?').run(pk.id);
      logEvent(req, req.user.id, 'passkey_removed', pk.name);
      dropTwoStepIfEmpty(req, req.user.id);
    }
    res.redirect('/myaccount/passkeys?m=removed');
  });

  // ---------------------------------------------------------------- app passwords (IMAP / SMTP mail apps)
  app.get('/myaccount/apppasswords', requireLogin, (req, res) => {
    const list = db.prepare('SELECT * FROM app_passwords WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    page(req, res, {
      active: '/myaccount/security', title: 'App passwords', flash: { revoked: 'App password revoked.', badpw: 'Wrong password.' }[req.query.m] || '',
      body: `<h1 class="page-h">App passwords</h1>
      <section class="panel">
        <p class="muted">App passwords let mail apps (Outlook, Thunderbird, Apple Mail, phone mail apps) sign in to your ${esc(config.brand)} Mail over IMAP and SMTP. Each one is a 16-letter code you enter instead of your password.
        ${req.user.two_step ? '' : `<br><br><b>Tip:</b> while 2-Step Verification is off, mail apps can also use your account password${config.allowAccountPasswordForApps ? '' : ' (disabled on this server)'}. Once it's on, only app passwords work.`}</p>
        <form method="post" action="/myaccount/apppasswords"><input type="hidden" name="_csrf" value="__CSRF__">
          <div class="row2">${field({ name: 'name', label: 'App name (e.g. "Thunderbird on desktop")' })}${pwField()}</div>
          <div class="actions end"><button class="btn">Create</button></div></form>
      </section>
      <section class="panel"><h2>Your app passwords</h2>
        <ul class="list">${list.map((a) => `<li><div><b>${esc(a.name)}</b><small>Created ${timeAgo(a.created_at)} · ${a.last_used ? `last used ${timeAgo(a.last_used)}${a.last_ip ? ` from ${esc(a.last_ip)}` : ''}` : 'never used'}</small></div>
          <form method="post" action="/myaccount/apppasswords/${a.id}/delete"><input type="hidden" name="_csrf" value="__CSRF__"><button class="btn text danger">Revoke</button></form></li>`).join('') || '<li class="muted">No app passwords yet.</li>'}</ul>
      </section>`,
    });
  });

  app.post('/myaccount/apppasswords', requireLogin, checkCsrf, async (req, res) => {
    if (!(await checkPassword(req))) return res.redirect('/myaccount/apppasswords?m=badpw');
    const name = String(req.body.name || '').trim().slice(0, 60) || 'Mail app';
    const letters = Array.from(crypto.randomBytes(16), (b) => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join('');
    db.prepare('INSERT INTO app_passwords (id, user_id, name, hash, created_at) VALUES (?,?,?,?,?)').run(randomToken(9), req.user.id, name, sha256(letters), now());
    logEvent(req, req.user.id, 'app_password_created', name);
    alert(req, req.user, { subject: 'App password created', what: `An app password named "${name}" was created for your ${config.brand} Account. It can read and send your mail.`, critical: true });
    page(req, res, {
      active: '/myaccount/security', title: 'App password',
      body: `<h1 class="page-h">Your app password for "${esc(name)}"</h1>
      <section class="panel" style="text-align:center">
        <code class="key" style="font-size:24px;letter-spacing:3px">${letters.match(/.{4}/g).join(' ')}</code>
        <p class="muted" style="margin-top:20px">Use it with your full address <b>${esc(emailOf(req.user))}</b> as the username. Spaces don't matter.<br>
        This password is shown only once. For server names and ports, open ${esc(config.brand)} Mail → Settings → Forwarding and POP/IMAP.</p>
        <div class="actions end"><a class="btn" href="/myaccount/apppasswords">Done</a></div>
      </section>`,
    });
  });

  app.post('/myaccount/apppasswords/:id/delete', requireLogin, checkCsrf, (req, res) => {
    const a = db.prepare('SELECT * FROM app_passwords WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (a) { db.prepare('DELETE FROM app_passwords WHERE id = ?').run(a.id); logEvent(req, req.user.id, 'app_password_revoked', a.name); }
    res.redirect('/myaccount/apppasswords?m=revoked');
  });

  /** Used by the mail server for IMAP/SMTP logins. Returns the user or null. */
  ctx.authenticateMailApp = async (username, password, ip) => {
    const user = q.userByName.get(ctx.parseIdentifier(username));
    if (!user) return null;
    if (rateLimited(`mailapp|${user.id}|${ip}`, 10, 15 * 60e3)) return null;
    const norm = String(password || '').replace(/\s+/g, '').toLowerCase();
    const ap = /^[a-z]{16}$/.test(norm) && db.prepare('SELECT * FROM app_passwords WHERE user_id = ? AND hash = ?').get(user.id, sha256(norm));
    if (ap) {
      db.prepare('UPDATE app_passwords SET last_used = ?, last_ip = ? WHERE id = ?').run(now(), ip || null, ap.id);
      return { user, via: 'app_password', name: ap.name };
    }
    if (!user.two_step && config.allowAccountPasswordForApps && await bcrypt.compare(String(password || ''), user.password_hash)) return { user, via: 'password' };
    return null;
  };
}
