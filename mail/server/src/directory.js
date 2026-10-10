// Looks up Mirai accounts so mail for name@domain reaches the right mailbox,
// even before that person has ever opened Mirai Mail.
import { config } from './config.js';
import { db, now } from './db.js';

const cache = new Map(); // username -> { at, value }
const auth = () => 'Basic ' + Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64');

async function call(path) {
  const r = await fetch(`${config.accountsInternalUrl}${path}`, { headers: { authorization: auth() } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`accounts directory ${r.status}`);
  return r.json();
}

/** Account for a local username, or null. Throws if the accounts server is unreachable. */
export async function lookupUser(username) {
  const key = String(username).toLowerCase();
  const hit = cache.get(key);
  if (hit && now() - hit.at < 60e3) return hit.value;
  const value = await call(`/api/internal/users/${encodeURIComponent(key)}`);
  cache.set(key, { at: now(), value });
  return value;
}

/** Ensures a mailbox row exists for an account and returns it. */
export function ensureMailbox(acct) {
  let m = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(acct.sub);
  if (!m) {
    db.prepare('INSERT INTO mailboxes (sub, username, name, picture, created_at) VALUES (?,?,?,?,?)')
      .run(acct.sub, acct.username, acct.name || acct.username, acct.picture || null, now());
    m = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(acct.sub);
  }
  return m;
}

/** Resolve a local address (user@domain) to a mailbox, creating it if the account exists. */
export async function resolveLocal(address) {
  const [local, domain] = String(address).toLowerCase().split('@');
  if (domain !== config.domain) return null;
  const plain = local.split('+')[0]; // name+tag@domain delivers to name@domain
  const target = ['postmaster', 'abuse'].includes(plain) && config.postmaster ? config.postmaster : plain;
  try {
    const acct = await lookupUser(target);
    return acct ? ensureMailbox(acct) : null;
  } catch {
    // Accounts server unreachable: deliver to a mailbox we already know about.
    return db.prepare('SELECT * FROM mailboxes WHERE username = ?').get(target) || undefined;
  }
}

export async function searchDirectory(q) {
  try { return (await call(`/api/internal/directory?q=${encodeURIComponent(q)}`)) || []; } catch { return []; }
}

export const isLocal = (address) => String(address).toLowerCase().endsWith('@' + config.domain);
export const addressOf = (m) => `${m.username}@${config.domain}`;
