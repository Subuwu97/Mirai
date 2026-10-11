#!/usr/bin/env node
// Register (or update) an app that signs in with your accounts server.
//
//   node scripts/register-client.js --id tsunami --name Tsunami \
//     --redirect http://localhost:4100/auth/callback --homepage http://localhost:4100 \
//     --icon http://localhost:4100/favicon.svg --first-party
//
// Flags: --public        no client secret (mobile/desktop/TV apps; PKCE required)
//        --first-party   skip the consent screen (your own apps)
//        --hidden        don't show in the apps launcher grid
//        --rotate-secret issue a new secret for an existing client
//        --json          print machine-readable output
import crypto from 'node:crypto';
import { db } from '../src/db.js';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const all = (n) => args.flatMap((a, i) => (a === `--${n}` ? [args[i + 1]] : []));

const id = opt('id') || crypto.randomBytes(8).toString('hex');
const name = opt('name');
const redirects = all('redirect');
if (!name || !redirects.length) {
  console.error('Usage: register-client --name <App> --redirect <url> [--redirect <url>...] [--id <id>] [--homepage <url>] [--icon <url>] [--first-party] [--public] [--hidden]');
  process.exit(1);
}

const existing = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
let secret = null;
let secretHash = existing?.secret_hash ?? null;
if (flag('public')) secretHash = null;
else if (!existing || !existing.secret_hash || flag('rotate-secret')) {
  secret = crypto.randomBytes(32).toString('base64url');
  secretHash = crypto.createHash('sha256').update(secret).digest('hex');
}

db.prepare(`INSERT INTO clients (id, secret_hash, name, redirect_uris, homepage, icon, first_party, show_in_launcher, created_at)
  VALUES (@id, @secretHash, @name, @redirects, @homepage, @icon, @fp, @launcher, @t)
  ON CONFLICT(id) DO UPDATE SET secret_hash=@secretHash, name=@name, redirect_uris=@redirects, homepage=@homepage, icon=@icon,
    first_party=@fp, show_in_launcher=@launcher`).run({
  id, secretHash, name, redirects: JSON.stringify(redirects), homepage: opt('homepage') || null, icon: opt('icon') || null,
  fp: flag('first-party') ? 1 : 0, launcher: flag('hidden') ? 0 : 1, t: Date.now(),
});

if (flag('json')) console.log(JSON.stringify({ client_id: id, client_secret: secret }));
else {
  console.log(`${existing ? 'Updated' : 'Registered'} client "${name}"`);
  console.log(`  client_id:     ${id}`);
  if (secret) console.log(`  client_secret: ${secret}   (shown once — store it in the app's .env)`);
  else if (!secretHash) console.log('  public client (no secret, PKCE required)');
  else console.log('  client_secret: unchanged');
}
