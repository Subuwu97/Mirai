// Verifies mail-app logins (IMAP / SMTP) against Mirai Account: app passwords, or the
// account password while 2-Step Verification is off. Successful logins are cached briefly.
import crypto from 'node:crypto';
import { config } from './config.js';

const cache = new Map(); // sha256(user|pass) -> { at, acct }
const auth = () => 'Basic ' + Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64');

export async function authenticateApp(username, password, ip) {
  if (!username || !password) return null;
  let user = String(username).trim().toLowerCase();
  if (user.includes('@') && !user.endsWith('@' + config.domain)) return null;
  const key = crypto.createHash('sha256').update(`${user}\0${password}`).digest('hex');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60e3) return hit.acct;
  try {
    const r = await fetch(`${config.accountsInternalUrl}/api/internal/authenticate`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: auth() },
      body: JSON.stringify({ username: user, password, ip }),
    });
    if (!r.ok) return null;
    const acct = await r.json();
    cache.set(key, { at: Date.now(), acct });
    if (cache.size > 1000) cache.delete(cache.keys().next().value);
    return acct;
  } catch (e) {
    console.error('[auth] accounts server unreachable:', e.message);
    return null;
  }
}
