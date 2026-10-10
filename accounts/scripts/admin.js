#!/usr/bin/env node
// Server admin tools for when someone is locked out.
//   node scripts/admin.js list-users
//   node scripts/admin.js reset-password <username> [new-password]   (prints a random one if omitted)
//   node scripts/admin.js disable-2sv <username>
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../src/db.js';

const [cmd, name, pw] = process.argv.slice(2);
const user = name && db.prepare('SELECT * FROM users WHERE username = ?').get(name.toLowerCase().split('@')[0]);
const log = (type) => db.prepare('INSERT INTO security_events (user_id, type, detail, at) VALUES (?,?,?,?)').run(user.id, type, 'by server admin', Date.now());

if (cmd === 'list-users') {
  for (const u of db.prepare('SELECT username, first_name, last_name, two_step AS totp_enabled, recovery_email, recovery_verified, created_at FROM users ORDER BY created_at').all()) {
    console.log(`${u.username.padEnd(24)} ${`${u.first_name} ${u.last_name}`.trim().padEnd(24)} 2SV:${u.totp_enabled ? 'on ' : 'off'} recovery:${u.recovery_email ? `${u.recovery_email}${u.recovery_verified ? '' : ' (unverified)'}` : '-'}`);
  }
} else if (cmd === 'reset-password' && user) {
  const pass = pw || crypto.randomBytes(9).toString('base64url');
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(bcrypt.hashSync(pass, 11), Date.now(), user.id);
  for (const t of ['sessions', 'refresh_tokens', 'trusted_devices']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(user.id);
  log('password_reset');
  console.log(`Password for ${user.username} reset${pw ? '' : ` to: ${pass}`}. All devices signed out.`);
} else if (cmd === 'disable-2sv' && user) {
  db.prepare('UPDATE users SET two_step = 0, totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, totp_last_step = 0, totp_enabled_at = NULL WHERE id = ?').run(user.id);
  db.prepare('DELETE FROM trusted_devices WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM backup_codes WHERE user_id = ?').run(user.id);
  log('2sv_off');
  console.log(`2-Step Verification turned off for ${user.username}.`);
} else {
  console.log(name && !user ? `No user named "${name}".` : 'Usage: admin.js list-users | reset-password <username> [password] | disable-2sv <username>');
  process.exitCode = 1;
}
