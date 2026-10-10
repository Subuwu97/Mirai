#!/usr/bin/env node
// Server admin tools for when someone is locked out.
//   node scripts/admin.js list-users
//   node scripts/admin.js reset-password <username> [new-password]   (prints a random one if omitted)
//   node scripts/admin.js disable-2sv <username>
//   node scripts/admin.js create-admin [username] [--json]   creates the server admin account with a generated password
//   node scripts/admin.js make-admin <username> | remove-admin <username>
//   node scripts/admin.js list-admins
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../src/db.js';
import { newUserId } from '../src/util.js';

const [cmd, name, pw] = process.argv.slice(2);
const user = name && db.prepare('SELECT * FROM users WHERE username = ?').get(name.toLowerCase().split('@')[0]);
const log = (type) => db.prepare('INSERT INTO security_events (user_id, type, detail, at) VALUES (?,?,?,?)').run(user.id, type, 'by server admin', Date.now());

// Readable but strong: 4 groups of 5 from an unambiguous alphabet (~100 bits).
const genPassword = () => Array.from({ length: 4 }, () => Array.from(crypto.randomBytes(5), (b) => 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 55]).join('')).join('-');

if (cmd === 'create-admin') {
  const json = process.argv.includes('--json');
  const wanted = (name && !name.startsWith('--') ? name : 'admin').toLowerCase().replace(/[^a-z0-9._-]/g, '');
  let username = wanted;
  for (let i = 2; db.prepare('SELECT 1 FROM users WHERE username = ?').get(username); i++) username = `${wanted}${i}`;
  const password = genPassword();
  const t = Date.now();
  db.prepare('INSERT INTO users (id, username, first_name, last_name, password_hash, is_admin, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?)')
    .run(newUserId(), username, 'Server', 'Admin', bcrypt.hashSync(password, 11), t, t);
  if (json) console.log(JSON.stringify({ username, password }));
  else console.log(`Created admin account\n  username: ${username}\n  password: ${password}\nSign in and change the password under Account → Security.`);
} else if (cmd === 'make-admin' && user) {
  db.prepare('UPDATE users SET is_admin = 1, updated_at = ? WHERE id = ?').run(Date.now(), user.id);
  log('admin_granted');
  console.log(`${user.username} is now a server admin (apps pick this up at their next sign-in or within 15 minutes).`);
} else if (cmd === 'remove-admin' && user) {
  db.prepare('UPDATE users SET is_admin = 0, updated_at = ? WHERE id = ?').run(Date.now(), user.id);
  log('admin_removed');
  console.log(`${user.username} is no longer a server admin.`);
} else if (cmd === 'list-admins') {
  for (const u of db.prepare('SELECT username FROM users WHERE is_admin = 1 ORDER BY created_at').all()) console.log(u.username);
} else if (cmd === 'list-users') {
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
  console.log(name && !user ? `No user named "${name}".` : 'Usage: admin.js list-users | list-admins | reset-password <username> [password] | disable-2sv <username> | create-admin [username] | make-admin <username> | remove-admin <username>');
  process.exitCode = 1;
}
