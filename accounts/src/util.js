import crypto from 'node:crypto';
import { config } from './config.js';

export const now = () => Date.now();
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// Google-style numeric subject identifiers (21 digits), stable forever.
export function newUserId() {
  let s = String(crypto.randomInt(1, 10));
  while (s.length < 21) s += crypto.randomInt(0, 10);
  return s;
}

export const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const fullName = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ');
export const emailOf = (u) => `${u.username}@${config.emailDomain}`;
export const pictureOf = (u) => `${config.issuer}/u/${u.id}/avatar?v=${u.updated_at}`;

// Claims released to apps, filtered by granted scope. First-party apps also learn whether the person is a server admin,
// and their birthday (OIDC `birthdate`, YYYY-MM-DD) when they've added one, so apps like Tsunami can check age.
export function claimsFor(user, scope, client) {
  const scopes = new Set(String(scope || '').split(/\s+/));
  const c = { sub: user.id };
  if (scopes.has('profile')) {
    Object.assign(c, {
      name: fullName(user),
      given_name: user.first_name,
      family_name: user.last_name || undefined,
      preferred_username: user.username,
      picture: pictureOf(user),
      updated_at: Math.floor(user.updated_at / 1000),
    });
  }
  if (scopes.has('email')) {
    c.email = emailOf(user);
    c.email_verified = true;
  }
  if (client?.first_party && scopes.has('profile')) {
    c.mirai_admin = !!user.is_admin;
    if (/^\d{4}-\d{2}-\d{2}$/.test(user.birthday || '')) c.birthdate = user.birthday;
  }
  return c;
}

// Only allow same-origin relative paths as post-login destinations.
export function safeContinue(v, fallback = '/myaccount') {
  if (typeof v !== 'string' || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return fallback;
  return v;
}

const AVATAR_COLORS = ['#4b55c9', '#7a5af8', '#2b8fd6', '#d94f92', '#5b6cd9', '#9a5bd6', '#1f8fb8', '#c2457f', '#3f63c7', '#8a4fcf'];
export function letterAvatarSvg(user) {
  const n = parseInt(sha256(user.id).slice(0, 6), 16);
  const color = AVATAR_COLORS[n % AVATAR_COLORS.length];
  const letter = esc((user.first_name || user.username || '?').trim()[0]?.toUpperCase() || '?');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${color}"/><text x="48" y="50" dy=".35em" text-anchor="middle" font-family="Segoe UI,Roboto,Helvetica,Arial,sans-serif" font-size="46" fill="#fff">${letter}</text></svg>`;
}

// Simple in-memory limiter for sign-in attempts.
const attempts = new Map();
export function rateLimited(key, max = 10, windowMs = 15 * 60 * 1000) {
  const t = now();
  const rec = attempts.get(key);
  if (!rec || t - rec.start > windowMs) {
    attempts.set(key, { start: t, count: 1 });
    return false;
  }
  rec.count += 1;
  return rec.count > max;
}
export const clearAttempts = (key) => attempts.delete(key);

export function describeAgent(ua = '') {
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS'
    : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Unknown device';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /okhttp|Dalvik/i.test(ua) ? 'Android app' : /node|undici/i.test(ua) ? 'Server' : 'Browser';
  return `${br} on ${os}`;
}

export function timeAgo(ms) {
  const s = Math.max(1, Math.floor((now() - ms) / 1000));
  const units = [[31536000, 'year'], [2592000, 'month'], [604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [sec, name] of units) {
    const v = Math.floor(s / sec);
    if (v >= 1) return `${v} ${name}${v > 1 ? 's' : ''} ago`;
  }
  return 'just now';
}
