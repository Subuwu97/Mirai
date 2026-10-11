#!/usr/bin/env node
// Runs every server of the suite together (npm start), or the dev servers with hot reload (npm run dev).
// Hikari by Mirai joins in when it's cloned next to this folder (../hikari) or HIKARI_DIR points at it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import concurrently from 'concurrently';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');
const hikari = path.resolve(root, process.env.HIKARI_DIR || path.join('..', 'hikari'));
const hasHikari = fs.existsSync(path.join(hikari, 'server', 'package.json')) && fs.existsSync(path.join(hikari, 'server', '.env'));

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
if (dev) {
  for (const [name, dir] of [['web', 'tsunami/web'], ['mailweb', 'mail/web'], ['cloudweb', 'cloud/web'], ['photosweb', 'photos/web'], ['calweb', 'calendar/web'], ['contactsweb', 'contacts/web']]) {
    commands.push({ name, command: run(path.join(root, dir), 'dev'), prefixColor: 'gray' });
  }
  if (hasHikari) commands.push({ name: 'hikariweb', command: run(path.join(hikari, 'web'), 'dev'), prefixColor: 'gray' });
}

const { result } = concurrently(commands, { killOthersOn: ['failure', 'success'], prefix: 'name' });
result.then(() => process.exit(0), () => process.exit(1));
