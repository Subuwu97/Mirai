// Who may see or change a file: its owner, people it (or a folder above it) is shared with, or a share link.
import crypto from 'node:crypto';
import { db, now } from './db.js';
import { getFile } from './storage.js';

const RANK = { viewer: 1, editor: 2, owner: 3 };

/** 'owner' | 'editor' | 'viewer' | null */
export function roleFor(user, file) {
  if (!user || !file) return null;
  if (file.owner === user.sub) return 'owner';
  let best = null;
  const q = db.prepare(`SELECT role FROM shares WHERE file_id = ? AND kind = 'user' AND grantee = ?`);
  for (let f = file, i = 0; f && i < 256; f = f.parent_id ? getFile(f.parent_id) : null, i++) {
    for (const s of q.all(f.id, user.sub)) if (!best || RANK[s.role] > RANK[best]) best = s.role;
    if (best === 'editor') break;
  }
  return best;
}

export const canWrite = (role) => role === 'owner' || role === 'editor';

/** The link share for a token, if it is still valid. */
export function linkShare(token) {
  const s = db.prepare(`SELECT * FROM shares WHERE token = ? AND kind = 'link'`).get(String(token || ''));
  if (!s || (s.expires_at && s.expires_at < now())) return null;
  const root = getFile(s.file_id);
  if (!root || root.trashed_at) return null;
  return { share: s, root };
}

/** Is `file` the link's item or inside it? */
export function withinLink(link, file) {
  if (!file || file.trashed_at) return false;
  for (let f = file, i = 0; f && i < 256; f = f.parent_id ? getFile(f.parent_id) : null, i++) if (f.id === link.root.id) return true;
  return false;
}

export const hashPassword = (pw) => {
  const salt = crypto.randomBytes(12).toString('base64url');
  return `${salt}$${crypto.scryptSync(String(pw), salt, 32).toString('base64url')}`;
};
export const checkPassword = (pw, stored) => {
  if (!stored) return true;
  const [salt, h] = stored.split('$');
  const a = crypto.scryptSync(String(pw || ''), salt, 32);
  const b = Buffer.from(h, 'base64url');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
