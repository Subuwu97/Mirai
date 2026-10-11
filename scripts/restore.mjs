#!/usr/bin/env node
// Restores a backup made by backup.mjs.
//   npm run restore -- latest                     newest snapshot in ./backups (or "dest" in backup.json)
//   npm run restore -- backups/mirai-20261010-030000
//   npm run restore -- latest --only cloud,mail   just some apps
//   npm run restore -- latest --env               also put back the .env files (moving to a new machine)
//
// Stop the servers first. The current data is kept beside the restored data as data.before-restore-<time>
// until you delete it, so a restore can be undone.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline/promises';
import { root, APPS, appInfo, listSnapshots, verifySnapshot, human, parseArgs } from './backup-lib.mjs';

const args = parseArgs(process.argv.slice(2));
const cfgFile = path.join(root, 'backup.json');
const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
const dest = path.resolve(root, args.dest || cfg.dest || 'backups');

const which = args._[0];
if (!which) {
  console.log('Usage: npm run restore -- <snapshot folder | latest> [--only app1,app2] [--env] [--yes]');
  const snaps = listSnapshots(dest);
  if (snaps.length) console.log(`\nSnapshots in ${dest}:\n${snaps.map((s) => `  ${s}`).join('\n')}`);
  process.exit(1);
}
const snap = which === 'latest' ? (listSnapshots(dest).at(-1) && path.join(dest, listSnapshots(dest).at(-1))) : path.resolve(which);
if (!snap || !fs.existsSync(path.join(snap, 'manifest.json'))) { console.error(`Not a backup snapshot: ${which}`); process.exit(1); }

const only = args.only ? String(args.only).split(',').map((s) => s.trim()) : null;
const apps = APPS.map(appInfo).filter((a) => (!only || only.includes(a.name)) && fs.existsSync(path.join(snap, a.name)));
if (only) for (const n of only) if (!apps.some((a) => a.name === n)) { console.error(`"${n}" isn't in this backup (apps: ${APPS.map((a) => a.name).join(', ')}).`); process.exit(1); }

// The servers must be stopped: they hold the databases open.
const inUse = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(800, () => { s.destroy(); resolve(false); });
});
const running = [];
for (const a of apps) if (await inUse(a.port)) running.push(`${a.name} (port ${a.port})`);
if (running.length && !args.force) {
  console.error(`Stop the servers first — still running: ${running.join(', ')}.`);
  console.error('  (Linux service: sudo systemctl stop mirai · Windows: Stop-ScheduledTask "Mirai Servers" · or Ctrl+C in the npm start window)');
  process.exit(1);
}

console.log(`Checking ${snap}…`);
const v = await verifySnapshot(snap);
if (!v.ok) {
  console.error('✘ This backup has problems, so nothing was changed:');
  v.problems.slice(0, 20).forEach((p) => console.error(`  ${p}`));
  process.exit(1);
}
const m = v.manifest;
console.log(`Backup from ${m.created_at} on ${m.host}: ${human(m.totals.bytes)}, ${m.totals.files} files.`);
console.log(`Will restore: ${apps.map((a) => a.name).join(', ')}${args.env ? ' (including .env files)' : ''}.`);

if (!args.yes) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ans = await rl.question('The current data is moved aside (not deleted). Continue? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(ans.trim())) { console.log('Cancelled.'); process.exit(1); }
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d);
    // Copy rather than link: restored files will be changed by the servers, the snapshot must not be.
    else if (e.isFile()) { fs.copyFileSync(s, d, fs.constants.COPYFILE_FICLONE); const st = fs.statSync(s); fs.utimesSync(d, st.atime, st.mtime); }
  }
}

for (const a of apps) {
  const from = path.join(snap, a.name, 'data');
  const aside = `${a.dataDir}.before-restore-${stamp}`;
  if (fs.existsSync(a.dataDir)) fs.renameSync(a.dataDir, aside);
  try {
    copyTree(from, a.dataDir);
  } catch (e) {
    fs.rmSync(a.dataDir, { recursive: true, force: true });
    if (fs.existsSync(aside)) fs.renameSync(aside, a.dataDir);
    console.error(`✘ ${a.name}: ${e.message} — left as it was.`);
    process.exit(1);
  }
  const envBackup = path.join(snap, a.name, 'env');
  let envNote = '';
  if (fs.existsSync(envBackup) && (args.env || !fs.existsSync(a.envFile))) {
    if (fs.existsSync(a.envFile)) fs.copyFileSync(a.envFile, `${a.envFile}.before-restore-${stamp}`);
    fs.copyFileSync(envBackup, a.envFile);
    fs.chmodSync(a.envFile, 0o600);
    envNote = ', .env restored';
  }
  console.log(`  ✔ ${a.name}${fs.existsSync(aside) ? ` (previous data: ${path.relative(root, aside)})` : ''}${envNote}`);
}
console.log('\n✔ Restore complete. Start the servers again (npm start, or the service).');
console.log('  Once everything looks right, delete the *.before-restore-* folders to free the space.');
if (!args.env) console.log('  Moving to a new machine? Add --env so sign-in secrets match the restored data, then re-run setup with your URLs.');
