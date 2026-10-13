#!/usr/bin/env node
// Runs every server of the suite together (npm start), or the dev servers with hot reload (npm run dev).
// Hikari by Mirai and SoraLab join in when they're cloned next to this folder (../hikari, ../soralab) or
// HIKARI_DIR / SORALAB_DIR point at them.
// When setup picked this computer's network IP automatically, the IP is checked at start and every minute: if it
// changed (new router, DHCP), setup re-runs quickly (no install/build) and the apps restart on the new address.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import concurrently from 'concurrently';
import { detectLanIp } from './lan-ip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');
const hikari = path.resolve(root, process.env.HIKARI_DIR || path.join('..', 'hikari'));
const hasHikari = fs.existsSync(path.join(hikari, 'server', 'package.json')) && fs.existsSync(path.join(hikari, 'server', '.env'));
const soralab = path.resolve(root, process.env.SORALAB_DIR || path.join('..', 'soralab'));
const hasSoralab = fs.existsSync(path.join(soralab, 'server', 'package.json')) && fs.existsSync(path.join(soralab, 'server', '.env'));

const run = (dir, script = dev ? 'dev' : 'start') => `npm --prefix "${dir}" ${script === 'start' ? 'start' : `run ${script}`}`;
const apps = [
  ['accounts', 'accounts', 'magenta'],
  ['tsunami', 'tsunami/server', 'cyan'],
  ['mail', 'mail/server', 'yellow'],
  ['cloud', 'cloud/server', 'green'],
  ['calendar', 'calendar/server', 'blue'],
];
const commands = apps.map(([name, dir, prefixColor]) => ({ name, command: run(path.join(root, dir)), prefixColor }));
if (hasHikari) commands.push({ name: 'hikari', command: run(path.join(hikari, 'server')), prefixColor: 'white' });
if (hasSoralab) commands.push({ name: 'soralab', command: run(path.join(soralab, 'server')), prefixColor: 'magentaBright' });
if (dev) {
  for (const [name, dir] of [['web', 'tsunami/web'], ['mailweb', 'mail/web'], ['cloudweb', 'cloud/web'], ['photosweb', 'photos/web'], ['calweb', 'calendar/web'], ['contactsweb', 'contacts/web']]) {
    commands.push({ name, command: run(path.join(root, dir), 'dev'), prefixColor: 'gray' });
  }
  if (hasHikari) commands.push({ name: 'hikariweb', command: run(path.join(hikari, 'web'), 'dev'), prefixColor: 'gray' });
  if (hasSoralab) commands.push({ name: 'soralabweb', command: run(path.join(soralab, 'web'), 'dev'), prefixColor: 'gray' });
}

const settingsFile = path.join(root, 'suite-settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return {}; } };
/** The new IP when setup chose the address automatically and it no longer matches; otherwise null. */
function changedIp() {
  const s = readSettings();
  if (!s.autoHost || process.env.MIRAI_NO_AUTO_HOST) return null;
  const ip = detectLanIp();
  return ip && ip !== s.host ? ip : null; // no network right now: keep the old address rather than fall back to localhost
}
function refresh(ip) {
  console.log(`\n\x1b[36m▸ This computer's network address is now ${ip} (was ${readSettings().host}). Updating the apps' addresses…\x1b[0m`);
  try {
    execFileSync(process.execPath, [path.join(root, 'scripts', 'setup.mjs'), '--skip-install', '--skip-build'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    console.log(`\x1b[32m✔ Now at http://${ip}:4100 (and the other apps on their usual ports). Sign in again on each device.\x1b[0m\n`);
  } catch { console.error('Couldn’t update the addresses automatically. Run npm run setup, then restart.'); }
}

/** The network HTTPS certificate (Hikari, SoraLab) is within 30 days of expiring: setup makes a new one. */
function certExpiring() {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'accounts', 'data', 'lan-tls', 'lan.json'), 'utf8')).expires < Date.now() + 30 * 864e5; } catch { return false; }
}

const first = changedIp();
if (first) refresh(first);
else if (certExpiring()) {
  try { execFileSync(process.execPath, [path.join(root, 'scripts', 'setup.mjs'), '--skip-install', '--skip-build'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] }); } catch { /* keep the old one */ }
}

let running = null;
let restarting = false;
function launch() {
  running = concurrently(commands, { killOthersOn: ['failure', 'success'], prefix: 'name' });
  running.result.then(() => { if (!restarting) process.exit(0); }, () => { if (!restarting) process.exit(1); });
}
launch();

setInterval(() => {
  const ip = changedIp();
  if (!ip || restarting) return;
  restarting = true;
  refresh(ip);
  for (const c of running.commands) c.kill();
  // Give the servers a moment to release their ports, then start them on the new address.
  setTimeout(() => { restarting = false; launch(); }, 3000);
}, 60e3).unref?.();
