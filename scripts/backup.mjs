#!/usr/bin/env node
// Backs up every app's data while the servers keep running:
//   npm run backup                      snapshot into ./backups (or "dest" in backup.json)
//   npm run backup -- --dest /mnt/usb   another disk or a mounted NAS share
//   npm run backup -- --list            list snapshots
//   npm run backup -- --verify [name]   check a snapshot (default: the newest)
//
// Each snapshot is a plain folder: backups/mirai-YYYYMMDD-HHMMSS/<app>/data/… plus each app's .env.
// Databases are copied with SQLite's online backup, so they're consistent even mid-write.
// Files that haven't changed since the previous snapshot are hard-linked to it, so daily snapshots of
// a large video or photo library only take the space of what's new.
// Old snapshots are thinned to the 3 newest plus 7 daily, 4 weekly and 6 monthly (configurable).
// Optional off-machine copy with rclone (S3, Backblaze B2, Google Drive, SFTP, another server…):
//   "rclone": "b2:my-bucket/mirai" in backup.json, or --rclone remote:path
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execSync } from 'node:child_process';
import { root, APPS, appInfo, Database, isDb, isDbSidecar, sha256, listSnapshots, verifySnapshot, human, parseArgs } from './backup-lib.mjs';

const args = parseArgs(process.argv.slice(2));
const cfgFile = path.join(root, 'backup.json');
const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
const dest = path.resolve(root, args.dest || cfg.dest || 'backups');
const keep = { recent: 3, daily: 7, weekly: 4, monthly: 6, ...(cfg.keep || {}) };
for (const k of ['recent', 'daily', 'weekly', 'monthly']) if (args[`keep-${k}`] !== undefined) keep[k] = Number(args[`keep-${k}`]);
const rcloneTarget = args.rclone || cfg.rclone || '';
const quiet = !!args.quiet;
const log = (...a) => { if (!quiet) console.log(...a); };

// ---------------------------------------------------------------- --list / --verify
if (args.list) {
  const snaps = listSnapshots(dest);
  if (!snaps.length) console.log(`No backups in ${dest}`);
  for (const s of snaps) {
    const m = JSON.parse(fs.readFileSync(path.join(dest, s, 'manifest.json'), 'utf8'));
    console.log(`${s}   ${human(m.totals.bytes).padStart(9)}   (${human(m.totals.copied_bytes)} new)`);
  }
  process.exit(0);
}
if (args.verify) {
  const snaps = listSnapshots(dest);
  const name = typeof args.verify === 'string' ? args.verify : snaps.at(-1);
  if (!name) { console.error(`No backups in ${dest}`); process.exit(1); }
  const dir = path.isAbsolute(name) ? name : path.join(dest, name);
  console.log(`Verifying ${dir}`);
  const r = await verifySnapshot(dir, { log: console.log });
  if (r.ok) console.log('✔ Backup is complete and every database passes its integrity check.');
  else { console.error('✘ Problems found:'); r.problems.forEach((p) => console.error(`  ${p}`)); }
  process.exit(r.ok ? 0 : 1);
}

// ---------------------------------------------------------------- backup
fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
const lock = path.join(dest, '.lock');
try {
  const fd = fs.openSync(lock, 'wx');
  fs.writeSync(fd, String(process.pid)); fs.closeSync(fd);
} catch {
  const pid = Number(fs.readFileSync(lock, 'utf8'));
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
  if (alive) { console.error(`Another backup (pid ${pid}) is running.`); process.exit(1); }
  fs.writeFileSync(lock, String(process.pid));
}
const unlock = () => fs.rmSync(lock, { force: true });
process.on('exit', unlock);

const t0 = Date.now();
const d = new Date();
const p2 = (n) => String(n).padStart(2, '0');
const name = `mirai-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
const prevName = listSnapshots(dest).at(-1);
const prev = prevName && path.join(dest, prevName);
const work = path.join(dest, `${name}.partial`);
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true, mode: 0o700 });
log(`Backing up to ${path.join(dest, name)}${prev ? ` (unchanged files linked to ${prevName})` : ''}`);

const totals = { bytes: 0, copied_bytes: 0, files: 0, linked: 0 };
const sec = (ms) => Math.floor(ms / 1000);

/** Copy one file into the snapshot, or hard-link it to the previous snapshot's copy if it hasn't changed. */
function storeFile(src, dst, prevPath, st) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (prevPath) {
    try {
      const ps = fs.statSync(prevPath);
      if (ps.size === st.size && sec(ps.mtimeMs) === sec(st.mtimeMs)) {
        fs.linkSync(prevPath, dst);
        totals.linked++;
        return;
      }
    } catch { /* not in the previous snapshot, or links unsupported here: copy */ }
  }
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE);
  fs.utimesSync(dst, st.atime, st.mtime);
  totals.copied_bytes += st.size;
}

const manifest = { name, created_at: d.toISOString(), host: os.hostname(), node: process.version, apps: [], totals };
try { manifest.commit = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* not a git checkout */ }

try {
  for (const a of APPS) {
    const app = appInfo(a);
    if (!fs.existsSync(app.dataDir)) { log(`  ${app.name}: no data yet, skipped`); continue; }
    const out = path.join(work, app.name);
    const entry = { name: app.name, dir: app.dir, files: [], databases: [] };
    const files = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(app.dataDir, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!app.skip.includes(r)) walk(r); } else if (e.isFile()) files.push(r);
      }
    };
    walk('');

    // 1) Databases first (online backup API: a consistent copy while the server is writing).
    for (const r of files.filter((f) => isDb(f))) {
      const dst = path.join(out, 'data', r);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const db = new Database(path.join(app.dataDir, r), { readonly: true, fileMustExist: true });
      try { await db.backup(dst); } finally { db.close(); }
      const size = fs.statSync(dst).size;
      entry.databases.push({ path: r, size, sha256: await sha256(dst) });
      totals.bytes += size; totals.copied_bytes += size; totals.files++;
    }
    // 2) Everything else. Files created after the database copy are harmless extras on restore.
    for (const r of files.filter((f) => !isDb(f) && !isDbSidecar(f))) {
      const src = path.join(app.dataDir, r);
      let st;
      try { st = fs.statSync(src); } catch { continue; } // deleted while we were walking
      try { storeFile(src, path.join(out, 'data', r), prev && path.join(prev, app.name, 'data', r), st); } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
      entry.files.push({ path: r, size: st.size });
      totals.bytes += st.size; totals.files++;
    }
    // 3) Settings and secrets (client secrets, session keys) — needed to restore onto a new machine.
    if (fs.existsSync(app.envFile)) fs.copyFileSync(app.envFile, path.join(out, 'env'));
    manifest.apps.push(entry);
    log(`  ${app.name.padEnd(9)} ${String(entry.databases.length).padStart(2)} database(s), ${String(entry.files.length).padStart(6)} files, ${human(entry.files.reduce((n, f) => n + f.size, 0) + entry.databases.reduce((n, f) => n + f.size, 0))}`);
  }
  fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(manifest, null, 1));
  fs.writeFileSync(path.join(work, 'README.txt'), [
    `Mirai suite backup ${name} (${manifest.created_at}) from ${manifest.host}.`,
    'Contains every app\'s data and its .env file (secrets) — keep it private.',
    'Restore with:  npm run restore -- <this folder>',
    '',
  ].join('\n'));
  fs.renameSync(work, path.join(dest, name));
} catch (e) {
  fs.rmSync(work, { recursive: true, force: true });
  console.error(`✘ Backup failed: ${e.message}`);
  writeStatus({ ok: false, error: e.message });
  process.exit(1);
}

// ---------------------------------------------------------------- retention (grandfather-father-son)
const snaps = listSnapshots(dest);
const keepSet = new Set([name, ...snaps.slice(-keep.recent)]); // the newest few always stay, even several on one day
const byKey = (fmt, n) => {
  const seen = new Set();
  for (const s of [...snaps].reverse()) {
    const k = fmt(s);
    if (seen.has(k)) continue;
    seen.add(k);
    if (seen.size > n) break;
    keepSet.add(s);
  }
};
const dateOf = (s) => new Date(+s.slice(6, 10), +s.slice(10, 12) - 1, +s.slice(12, 14));
byKey((s) => s.slice(6, 14), keep.daily);
byKey((s) => { const t = dateOf(s); t.setDate(t.getDate() - ((t.getDay() + 6) % 7)); return t.toDateString(); }, keep.weekly);
byKey((s) => s.slice(6, 12), keep.monthly);
const removed = snaps.filter((s) => !keepSet.has(s));
for (const s of removed) fs.rmSync(path.join(dest, s), { recursive: true, force: true });
for (const n of fs.readdirSync(dest)) if (n.endsWith('.partial')) fs.rmSync(path.join(dest, n), { recursive: true, force: true });

// ---------------------------------------------------------------- off-machine copy
let offsite = null;
if (rcloneTarget) {
  const base = rcloneTarget.replace(/\/$/, '');
  log(`Copying to ${base} with rclone…`);
  // "current" mirrors the newest snapshot; files it replaces or deletes move into archive/<name>.
  const r = spawnSync('rclone', ['sync', path.join(dest, name), `${base}/current`, '--backup-dir', `${base}/archive/${name}`, '--transfers', '4'],
    { stdio: quiet ? 'ignore' : 'inherit' });
  offsite = r.error ? { ok: false, error: r.error.code === 'ENOENT' ? 'rclone is not installed (https://rclone.org/install/)' : r.error.message } : { ok: r.status === 0, target: base };
  if (!offsite.ok) console.error(`✘ Off-machine copy failed: ${offsite.error || `rclone exited with ${r.status}`}`);
}

function writeStatus(s) {
  try { fs.writeFileSync(path.join(dest, 'last-backup.json'), JSON.stringify({ at: new Date().toISOString(), name, ...s }, null, 1)); } catch { /* best effort */ }
}
writeStatus({ ok: !offsite || offsite.ok, totals, offsite, removed, seconds: Math.round((Date.now() - t0) / 1000) });

log(`✔ ${name}: ${human(totals.bytes)} in ${totals.files} files (${human(totals.copied_bytes)} new, ${totals.linked} unchanged files linked) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (removed.length) log(`  Removed old snapshots: ${removed.join(', ')}`);
log(`  Kept: ${listSnapshots(dest).length} snapshot(s) in ${dest}`);
process.exit(offsite && !offsite.ok ? 2 : 0);
