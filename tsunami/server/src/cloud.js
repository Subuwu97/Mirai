// Minami Cloud from Tsunami: browse a user's Cloud and copy a video in as an upload.
// Requests carry a short-lived JWT signed with SUITE_SECRET naming the user (audience "cloud").
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { SignJWT } from 'jose';
import { config } from './config.js';

const key = new TextEncoder().encode(config.suiteSecret || 'unset');
export const cloudEnabled = () => !!config.suiteSecret;

async function token(u) {
  return new SignJWT({ username: (u.email || `user${u.id}`).split('@')[0], name: u.name, email: u.email || undefined, picture: u.picture || undefined, iss: 'tsunami' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(u.sub).setAudience('cloud').setIssuedAt().setExpirationTime('5m').sign(key);
}

export class CloudError extends Error { constructor(m, status = 502) { super(m); this.status = status; } }

async function call(u, path, init = {}) {
  if (!config.suiteSecret) throw new CloudError('Minami Cloud isn’t connected (re-run npm run setup).', 503);
  try {
    return await fetch(`${config.cloudInternalUrl}/internal${path}`, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await token(u)}` } });
  } catch { throw new CloudError('Minami Cloud isn’t reachable right now.', 503); }
}

export async function cloudJson(u, path) {
  const r = await call(u, path);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new CloudError(b.message || `Minami Cloud error ${r.status}`, r.status === 404 ? 404 : 502);
  return b;
}

/** Streams a Cloud file to `dest`. */
export async function downloadTo(u, fileId, dest, maxBytes) {
  const r = await call(u, `/files/${encodeURIComponent(fileId)}/content`);
  if (!r.ok || !r.body) throw new CloudError('Couldn’t read that file from Minami Cloud.');
  let n = 0;
  const limit = new TransformStream({ transform(chunk, c) { n += chunk.byteLength; if (n > maxBytes) c.error(new CloudError('That file is larger than the upload limit.', 413)); else c.enqueue(chunk); } });
  await pipeline(Readable.fromWeb(r.body.pipeThrough(limit)), fs.createWriteStream(dest));
}
