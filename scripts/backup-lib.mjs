// Shared by backup.mjs and restore.mjs: where each app keeps its data, and how to read a snapshot.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// better-sqlite3 is installed in every server package; borrow the accounts copy.
export const Database = createRequire(path.join(root, 'accounts', 'package.json'))('better-sqlite3');

/** The apps whose data is backed up. `skip` lists folders (relative to the data dir) that only hold temporary files. */
export const APPS = [
  { name: 'accounts', dir: 'accounts', port: 4000, skip: [] },
  { name: 'tsunami', dir: 'tsunami/server', port: 4100, skip: ['media/tmp', 'media/live'] },
  { name: 'mail', dir: 'mail/server', port: 4200, skip: [] },
  { name: 'cloud', dir: 'cloud/server', port: 4300, skip: ['tmp'] },
  { name: 'calendar', dir: 'calendar/server', port: 4500, skip: [] },
];
// Hikari by Mirai, when it's installed next to the suite (../hikari) or HIKARI_DIR points at it.
const hikariServer = path.resolve(root, process.env.HIKARI_DIR || path.join('..', 'hikari'), 'server');
if (fs.existsSync(path.join(hikariServer, '.env'))) APPS.push({ name: 'hikari', dir: path.relative(root, hikariServer), port: 4700, skip: ['tmp'] });
// SoraLab by Mirai Creative Suite, likewise (../soralab or SORALAB_DIR).
const soralabServer = path.resolve(root, process.env.SORALAB_DIR || path.join('..', 'soralab'), 'server');
if (fs.existsSync(path.join(soralabServer, '.env'))) APPS.push({ name: 'soralab', dir: path.relative(root, soralabServer), port: 4800, skip: ['tmp', 'jobs'] });

export function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** Absolute data dir and port of an app, from its .env (DATA_DIR is relative to the package). */
export function appInfo(app) {
  const pkg = path.join(root, app.dir);
  const env = readEnv(path.join(pkg, '.env'));
  return { ...app, pkg, envFile: path.join(pkg, '.env'), dataDir: path.resolve(pkg, env.DATA_DIR || 'data'), port: Number(env.PORT) || app.port };
}

export const isDb = (name) => /\.(db|sqlite3?)$/i.test(name);
export const isDbSidecar = (name) => /\.(db|sqlite3?)-(wal|shm|journal)$/i.test(name);

export async function sha256(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

export function listSnapshots(dest) {
  if (!fs.existsSync(dest)) return [];
  return fs.readdirSync(dest).filter((n) => /^mirai-\d{8}-\d{6}$/.test(n) && fs.existsSync(path.join(dest, n, 'manifest.json'))).sort();
}

/** Checks a snapshot: manifest present, every listed file there with the right size, databases pass integrity_check. */
export async function verifySnapshot(dir, { log = () => {} } = {}) {
  const problems = [];
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) return { ok: false, problems: ['manifest.json missing (incomplete backup?)'] };
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const app of manifest.apps) {
    for (const f of app.files) {
      const p = path.join(dir, app.name, 'data', f.path);
      let st;
      try { st = fs.statSync(p); } catch { problems.push(`${app.name}: missing ${f.path}`); continue; }
      if (st.size !== f.size) problems.push(`${app.name}: ${f.path} is ${st.size} bytes, expected ${f.size}`);
    }
    for (const d of app.databases) {
      const p = path.join(dir, app.name, 'data', d.path);
      try {
        if (d.sha256 && (await sha256(p)) !== d.sha256) { problems.push(`${app.name}: ${d.path} checksum mismatch`); continue; }
        const db = new Database(p, { readonly: true, fileMustExist: true });
        const r = db.pragma('integrity_check', { simple: true });
        db.close();
        if (r !== 'ok') problems.push(`${app.name}: ${d.path} integrity_check: ${r}`);
        else log(`  ${app.name}/${d.path}: ok`);
      } catch (e) { problems.push(`${app.name}: ${d.path}: ${e.message}`); }
    }
  }
  return { ok: !problems.length, problems, manifest };
}

export const human = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; };

/** Simple --flag value / --flag parser. */
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const [k, v] = a.slice(2).split('=');
    if (v !== undefined) out[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}
