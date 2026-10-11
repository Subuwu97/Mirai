// Security activity log and the alert emails Google-style accounts send after sensitive changes.
import { db } from './db.js';
import { config } from './config.js';
import { sendMail } from './mailer.js';
import { emailOf, describeAgent, esc, now } from './util.js';

export const EVENT_LABELS = {
  signin: 'New sign-in',
  password_changed: 'Password changed',
  password_reset: 'Password reset with recovery email',
  '2sv_on': '2-Step Verification turned on',
  '2sv_off': '2-Step Verification turned off',
  backup_codes: 'New backup codes created',
  backup_code_used: 'Signed in with a backup code',
  recovery_set: 'Recovery email changed',
  recovery_verified: 'Recovery email verified',
  devices_untrusted: 'Trusted devices removed',
  app_removed: 'App access removed',
  passkey_signin: 'Signed in with a passkey',
  passkey_added: 'Passkey added',
  passkey_removed: 'Passkey removed',
  phone_added: '2-Step Verification phone added',
  phone_removed: '2-Step Verification phone removed',
  authenticator_added: 'Authenticator app added',
  authenticator_removed: 'Authenticator app removed',
  app_password_created: 'App password created',
  app_password_revoked: 'App password revoked',
};

export function logEvent(req, userId, type, detail = null) {
  db.prepare('INSERT INTO security_events (user_id, type, detail, ip, user_agent, at) VALUES (?,?,?,?,?,?)')
    .run(userId, type, detail, req?.ip || null, String(req?.get?.('user-agent') || '').slice(0, 300), now());
}

export function recentEvents(userId, limit = 12) {
  return db.prepare('SELECT * FROM security_events WHERE user_id = ? ORDER BY at DESC LIMIT ?').all(userId, limit);
}

/** Is this the first time we've seen this browser/OS combination sign in to the account? */
export function isNewDevice(userId, ua) {
  const label = describeAgent(ua);
  const rows = db.prepare(`SELECT user_agent FROM security_events WHERE user_id = ? AND type = 'signin' ORDER BY at DESC LIMIT 200`).all(userId);
  return !rows.some((r) => describeAgent(r.user_agent) === label);
}

/**
 * Sends a security alert to the account's own mailbox (Mirai Mail) and, for critical
 * changes, to the verified recovery address too. Fire-and-forget.
 */
export function alert(req, user, { subject, what, critical = false }) {
  const to = [emailOf(user)];
  if (critical && user.recovery_email && user.recovery_verified) to.push(user.recovery_email);
  const device = describeAgent(req?.get?.('user-agent'));
  sendMail({
    to,
    subject,
    text: `${what}\n\nAccount: ${emailOf(user)}\nDevice: ${device}\n\nIf this was you, you don't need to do anything. If not, secure your account: ${config.issuer}/myaccount/security`,
    intro: `${esc(what)}`,
    body: `<p style="background:#f0f4f9;border-radius:8px;padding:10px 14px;font-size:13px"><b>${esc(emailOf(user))}</b><br>${esc(device)}${req?.ip ? ` · ${esc(req.ip)}` : ''}<br>${new Date().toUTCString()}</p>
      <p>If this was you, you don't need to do anything. If not, we'll help you secure your account.</p>`,
    button: { href: `${config.issuer}/myaccount/security`, label: 'Check activity' },
  });
}
