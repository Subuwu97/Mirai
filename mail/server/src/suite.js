// Calls to the rest of the suite on behalf of a mailbox owner: Minami Cloud and Mirai Calendar / Contacts.
// Each request carries a short-lived JWT signed with SUITE_SECRET that names the user.
import { SignJWT, jwtVerify } from 'jose';
import { config } from './config.js';
import { addressOf } from './directory.js';

const key = new TextEncoder().encode(config.suiteSecret || 'unset');
export const suiteEnabled = () => !!config.suiteSecret;

async function token(m, aud) {
  return new SignJWT({ username: m.username, name: m.name, email: addressOf(m), picture: m.picture || undefined, iss: 'mail' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(m.sub).setAudience(aud).setIssuedAt().setExpirationTime('5m').sign(key);
}

export class SuiteError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

/** fetch() against Cloud ('cloud') or Calendar ('calendar') as this mailbox. Returns the Response. */
export async function suiteFetch(m, aud, path, init = {}) {
  if (!config.suiteSecret) throw new SuiteError('This server isn’t connected to the rest of the suite yet (re-run npm run setup).', 503);
  const base = aud === 'cloud' ? config.cloudInternalUrl : config.calendarInternalUrl;
  try {
    return await fetch(`${base}/internal${path}`, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await token(m, aud)}` } });
  } catch {
    throw new SuiteError(aud === 'cloud' ? 'Minami Cloud isn’t reachable right now.' : 'Calendar isn’t reachable right now.', 503);
  }
}

export async function suiteJson(m, aud, path, init = {}) {
  const r = await suiteFetch(m, aud, path, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new SuiteError(body.message || body.error || `Request failed (${r.status})`, r.status === 404 ? 404 : 502);
  return body;
}

/** Verifies a token sent *to* Mail by another suite server (audience "mail"). */
export async function verifySuiteToken(t) {
  if (!config.suiteSecret) throw new Error('no suite secret');
  const { payload } = await jwtVerify(t, key, { audience: 'mail', maxTokenAge: '10m' });
  return payload;
}
