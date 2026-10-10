// Looks people up in Mirai Account (for sharing), using Cloud's own client credentials.
import { config } from './config.js';

const auth = () => 'Basic ' + Buffer.from(`${encodeURIComponent(config.cloud.clientId)}:${encodeURIComponent(config.cloud.clientSecret)}`).toString('base64');

async function call(p) {
  const r = await fetch(`${config.accountsInternalUrl}${p}`, { headers: { authorization: auth() } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`accounts directory ${r.status}`);
  return r.json();
}

/** "name", "name@domain" → account or null. */
export function lookupUser(who) {
  const username = String(who || '').trim().toLowerCase().split('@')[0];
  if (!username) return Promise.resolve(null);
  return call(`/api/internal/users/${encodeURIComponent(username)}`);
}

export async function searchDirectory(q) {
  try { return (await call(`/api/internal/directory?q=${encodeURIComponent(q)}`)) || []; } catch { return []; }
}
