#!/usr/bin/env node
// One-time setup: installs dependencies, writes .env files with fresh secrets,
// registers Tsunami as an app on the accounts server, and builds the web app.
//
//   npm run setup                                  (uses this computer's network IP, e.g. http://192.168.1.50:4100,
//                                                    and npm start follows it if the IP changes)
//   npm run setup -- --host 100.64.0.12            (a fixed Tailscale / LAN IP or hostname; --host localhost = this computer only)
//   npm run setup -- --domain example.com           (HTTPS on accounts./tsunami./mail./cloud./photos./calendar./contacts.example.com
//                                                    via the generated Caddyfile, with free automatic certificates)
//   npm run setup -- --domain home.lan --tls internal   (no public DNS: Caddy's own certificates; trust its root once per device)
//   npm run setup -- --tsunami-url https://tsunami.example.com --accounts-url https://accounts.example.com --mail-url https://mail.example.com
//   npm run setup -- --cloud-url https://cloud.example.com --photos-url https://photos.example.com
//   npm run setup -- --calendar-url https://calendar.example.com --contacts-url https://contacts.example.com
//   npm run setup -- --hikari-url https://hikari.example.com   (Hikari by Mirai, if it's cloned next to this folder: ../hikari)
//   npm run setup -- --soralab-url https://soralab.example.com (SoraLab by Mirai Creative Suite, if it's cloned next to this folder: ../soralab)
//   npm run setup -- --lan-https off                      (no built-in HTTPS for Hikari and SoraLab on the network; see below)
//   npm run setup -- --rtc-ip 203.0.113.7                 (Hikari's bigger calls: the public IP, if people call in from outside)
//   npm run setup -- --mail-hostname mx.example.com --email-domain example.com --outbound smtp://user:pass@smtp.relay.com:587
//   npm run setup -- --standard-ports        (mail on 25/587/465/143/993 instead of 2525/2587/1465/1143/1993)
//   npm run setup -- --tls-key /path/privkey.pem --tls-cert /path/fullchain.pem   (real certificate for IMAP/SMTP)
//
// Works the same on Linux, macOS and Windows. Safe to re-run: existing secrets and hand-edited settings are kept,
// and so is the address mode you chose last time (suite-settings.json), unless you pass --host or --domain again.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { detectLanIp } from './lan-ip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
// The address mode chosen last time is reused when this run doesn't name one (so `npm run setup` or the automatic
// refresh in npm start never quietly switches a --domain or --host install to something else).
const settingsFile = path.join(root, 'suite-settings.json');
const saved = (() => { try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { return {}; } })();
if (!args.includes('--host') && !args.includes('--domain')) {
  if (saved.domain) {
    args.push('--domain', saved.domain);
    if (saved.tls && !args.includes('--tls')) args.push('--tls', saved.tls);
    if (saved.acmeEmail && !args.includes('--acme-email')) args.push('--acme-email', saved.acmeEmail);
  } else if (saved.host && saved.autoHost === false) args.push('--host', saved.host);
}
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const skipInstall = args.includes('--skip-install');
const skipBuild = args.includes('--skip-build');
const standardPorts = args.includes('--standard-ports');

const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 20 || (maj === 20 && min < 19)) {
  console.error(`Node.js 20.19 or newer is required (you have ${process.versions.node}). Download it from https://nodejs.org`);
  process.exit(1);
}

// No --host: use this computer's network IP so phones and other computers can sign in (falls back to localhost
// when there's no network). --host auto does the same explicitly.
const autoHost = !opt('domain') && (!opt('host') || opt('host') === 'auto');
const host = autoHost ? (detectLanIp() || saved.host || 'localhost') : (opt('host') || 'localhost');
// --domain example.com puts every app on its own https:// subdomain behind Caddy (see writeCaddyfile below).
const siteDomain = opt('domain')?.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
// Hikari's calls and SoraLab's recording need the mic, camera and screen, which browsers only allow on https:// pages
// (or localhost). Without a domain, those two — and Mirai Account, which they sign in through — also serve HTTPS on
// this network themselves (Account 4043, Hikari 4743, SoraLab 4843), with a certificate from the suite's own local
// certificate authority. Trust that once per device (each of them offers it to download) and the browser stops
// warning. Their old http:// addresses send people to the secure ones. --lan-https off turns this off.
const lanHttps = !siteDomain && host !== 'localhost' && (opt('lan-https') || (saved.lanHttps === false ? 'off' : 'on')) !== 'off';
const LAN_HTTPS_PORTS = { accounts: 4043, hikari: 4743, soralab: 4843 };
const defaultUrl = (sub, port) => (siteDomain ? `https://${sub}.${siteDomain}` : `http://${host}:${port}`);
const tsunamiUrl = (opt('tsunami-url') || defaultUrl('tsunami', 4100)).replace(/\/$/, '');
const accountsUrl = (opt('accounts-url') || (lanHttps ? `https://${host}:${LAN_HTTPS_PORTS.accounts}` : defaultUrl('accounts', 4000))).replace(/\/$/, '');
const mailUrl = (opt('mail-url') || defaultUrl('mail', 4200)).replace(/\/$/, '');
const cloudUrl = (opt('cloud-url') || defaultUrl('cloud', 4300)).replace(/\/$/, '');
const photosUrl = (opt('photos-url') || defaultUrl('photos', 4400)).replace(/\/$/, '');
const calendarUrl = (opt('calendar-url') || defaultUrl('calendar', 4500)).replace(/\/$/, '');
const contactsUrl = (opt('contacts-url') || defaultUrl('contacts', 4600)).replace(/\/$/, '');


// The apps never handle TLS themselves (apart from the network HTTPS above): an https:// URL means a reverse proxy (Caddy, nginx…) in front, so the
// app keeps listening on its usual local port and the proxy forwards to it. Plain http:// URLs are served directly.
const isHttps = (u) => u.startsWith('https:');
const listenPort = (u, def) => (isHttps(u) ? def : Number(new URL(u).port) || 80);
const internalUrl = (u, def) => `http://127.0.0.1:${listenPort(u, def)}`;
const proxied = (u, env) => (isHttps(u) ? 'true' : env.TRUST_PROXY || 'false');

const WEB_PACKAGES = ['tsunami/web', 'mail/web', 'cloud/web', 'photos/web', 'calendar/web', 'contacts/web'];
const SERVER_PACKAGES = ['accounts', 'tsunami/server', 'mail/server', 'cloud/server', 'calendar/server'];

// Hikari by Mirai (chat, voice and video) has its own repo. When it's cloned next to this folder (../hikari, or
// --hikari-dir), setup registers it, writes its settings and builds it, and npm start / backups / HTTPS include it.
const hikariDir = path.resolve(root, opt('hikari-dir') || path.join('..', 'hikari'));
const hikariPresent = fs.existsSync(path.join(hikariDir, 'server', 'package.json')) && fs.existsSync(path.join(hikariDir, 'web', 'package.json'));
const hikariUrl = (opt('hikari-url') || (lanHttps ? `https://${host}:${LAN_HTTPS_PORTS.hikari}` : defaultUrl('hikari', 4700))).replace(/\/$/, '');
const HIKARI_WEB = path.relative(root, path.join(hikariDir, 'web'));
if (hikariPresent) { WEB_PACKAGES.push(HIKARI_WEB); SERVER_PACKAGES.push(path.relative(root, path.join(hikariDir, 'server'))); }
// SoraLab by Mirai Creative Suite (photo, design, layout, video, motion, audio and PDF apps) has its own repo too: ../soralab or --soralab-dir.
const soralabDir = path.resolve(root, opt('soralab-dir') || path.join('..', 'soralab'));
const soralabPresent = fs.existsSync(path.join(soralabDir, 'server', 'package.json')) && fs.existsSync(path.join(soralabDir, 'web', 'package.json'));
const soralabUrl = (opt('soralab-url') || (lanHttps ? `https://${host}:${LAN_HTTPS_PORTS.soralab}` : defaultUrl('soralab', 4800))).replace(/\/$/, '');
const SORALAB_WEB = path.relative(root, path.join(soralabDir, 'web'));
if (soralabPresent) { WEB_PACKAGES.push(SORALAB_WEB); SERVER_PACKAGES.push(path.relative(root, path.join(soralabDir, 'server'))); }
const sh = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit' });
const step = (s) => console.log(`\n\x1b[36m▸ ${s}\x1b[0m`);

function readEnv(file) {
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
}
// Merges with the existing file so settings added by hand (SMS, relay, TLS…) survive re-running setup.
function writeEnv(file, values, header) {
  const merged = { ...readEnv(file), ...values };
  const body = Object.entries(merged).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join('\n');
  fs.writeFileSync(file, `# ${header}\n${body}\n`, { mode: 0o600 });
}

try { execSync('ffmpeg -version', { stdio: 'ignore' }); execSync('ffprobe -version', { stdio: 'ignore' }); }
catch { console.warn('\x1b[33m! ffmpeg/ffprobe not found on PATH. Install it (or set FFMPEG_PATH/FFPROBE_PATH in tsunami/server/.env) before uploading videos.\x1b[0m'); }

if (!skipInstall) {
  step('Installing dependencies');
  sh('npm install --no-audit --no-fund');
  for (const d of WEB_PACKAGES.concat(SERVER_PACKAGES)) sh('npm install --no-audit --no-fund', path.join(root, d));
}

// Brand assets: each web app serves /brand/* from its own public folder. Missing files are copied from brand/,
// and copies that are an earlier unmodified suite version (brand/superseded.json) are updated. Files you've replaced
// with your own are left alone.
step('Copying brand assets');
const superseded = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'brand', 'superseded.json'), 'utf8')); } catch { return {}; } })();
const brandFiles = [
  ...fs.readdirSync(path.join(root, 'brand')).filter((f) => /\.(png|svg|jpg)$/.test(f)).map((f) => path.join(root, 'brand', f)),
  ...['svg', 'art'].flatMap((d) => fs.readdirSync(path.join(root, 'brand', d)).map((f) => path.join(root, 'brand', d, f))),
];
for (const pub of ['accounts/public', ...WEB_PACKAGES.map((d) => `${d}/public`)]) {
  const dest = path.join(root, pub, 'brand');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of brandFiles) {
    const to = path.join(dest, path.basename(f));
    const stale = fs.existsSync(to) && (superseded[path.basename(f)] || []).includes(crypto.createHash('sha256').update(fs.readFileSync(to)).digest('hex'));
    if (!fs.existsSync(to) || stale) fs.copyFileSync(f, to);
  }
}

// Shared by the suite's servers for calls to each other (Mail → Cloud, Tsunami → Cloud, Mail → Calendar).
const envOf = (d) => readEnv(path.join(root, d, '.env'));
const suiteSecret = ['mail/server', 'tsunami/server', 'cloud/server', 'calendar/server'].map((d) => envOf(d).SUITE_SECRET).find(Boolean) || crypto.randomBytes(32).toString('hex');

step('Writing accounts/.env');
const accEnvFile = path.join(root, 'accounts', '.env');
const accEnv = readEnv(accEnvFile);
// The suite was called Hy:Rain, then briefly Minami; existing installs move to Mirai automatically.
const OLD_BRANDS = ['Hy:Rain', 'Minami'];
// ---------------------------------------------------------------- network HTTPS (local certificate authority)
const lanTlsDir = path.resolve(root, 'accounts', accEnv.DATA_DIR || 'data', 'lan-tls'); // in accounts' data, so backups keep it
const lanTls = lanHttps ? await ensureLanCertificate() : null;
async function ensureLanCertificate() {
  const { default: selfsigned } = await import('selfsigned');
  const f = (n) => path.join(lanTlsDir, n);
  fs.mkdirSync(lanTlsDir, { recursive: true });
  const os = await import('node:os');
  const machine = os.hostname().toLowerCase().replace(/[^a-z0-9.-]/g, '');
  // The authority is made once (10 years) and kept, so devices that trust it keep working when the address changes.
  if (!fs.existsSync(f('ca.crt')) || !fs.existsSync(f('ca.key'))) {
    step('Creating the suite\'s local certificate authority (for HTTPS on your network)');
    const ca = await selfsigned.generate([{ name: 'commonName', value: `Mirai suite local CA (${machine || 'server'})` }, { name: 'organizationName', value: 'Mirai suite' }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(Date.now() + 3650 * 864e5),
      extensions: [{ name: 'basicConstraints', cA: true, critical: true }, { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true, critical: true }],
    });
    fs.writeFileSync(f('ca.key'), ca.private, { mode: 0o600 });
    fs.writeFileSync(f('ca.crt'), ca.cert);
    fs.rmSync(f('lan.json'), { force: true });
  }
  // The server certificate names this computer's address; remade when the address changes or it's within 30 days of
  // expiring (397 days, the longest phones accept).
  const names = [...new Set([host, 'localhost', machine, machine && !machine.includes('.') ? `${machine}.local` : null].filter(Boolean))];
  const info = (() => { try { return JSON.parse(fs.readFileSync(f('lan.json'), 'utf8')); } catch { return {}; } })();
  if (JSON.stringify(info.names) !== JSON.stringify(names) || !(info.expires > Date.now() + 30 * 864e5) || !fs.existsSync(f('lan.crt'))) {
    step(`Creating the HTTPS certificate for ${host}`);
    const expires = Date.now() + 397 * 864e5;
    const leaf = await selfsigned.generate([{ name: 'commonName', value: host }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(expires),
      ca: { key: fs.readFileSync(f('ca.key'), 'utf8'), cert: fs.readFileSync(f('ca.crt'), 'utf8') },
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [...names.map((n) => (/^[\d.]+$/.test(n) || n.includes(':') ? { type: 7, ip: n } : { type: 2, value: n })), { type: 7, ip: '127.0.0.1' }] },
      ],
    });
    fs.writeFileSync(f('lan.key'), leaf.private, { mode: 0o600 });
    fs.writeFileSync(f('lan.crt'), `${leaf.cert.trim()}\n${fs.readFileSync(f('ca.crt'), 'utf8').trim()}\n`); // full chain
    fs.writeFileSync(f('lan.json'), JSON.stringify({ names, expires }));
  }
  return { cert: f('lan.crt'), key: f('lan.key'), ca: f('ca.crt') };
}
// Every app also answers https on its own http port with the network certificate (shared/listen.js), so browsers that
// try https:// first (Firefox's HTTPS-First) still reach it. Off with --lan-https off.
const lanCertEnv = lanTls ? { LAN_TLS_CERT: lanTls.cert, LAN_TLS_KEY: lanTls.key, LAN_TLS: 'on' } : { LAN_TLS: 'off' };
const lanTlsEnv = (app) => (lanTls && new URL({ accounts: accountsUrl, hikari: hikariUrl, soralab: soralabUrl }[app]).port === String(LAN_HTTPS_PORTS[app])
  ? { HTTPS_PORT: LAN_HTTPS_PORTS[app], TLS_CERT: lanTls.cert, TLS_KEY: lanTls.key, LAN_CA_CERT: lanTls.ca, TRUST_PROXY: 'false' }
  : { HTTPS_PORT: '', TLS_CERT: '', TLS_KEY: '', LAN_CA_CERT: '' });

const brand = opt('brand') || (accEnv.BRAND_NAME && !OLD_BRANDS.includes(accEnv.BRAND_NAME) ? accEnv.BRAND_NAME : 'Mirai');
const domain = (opt('email-domain') || accEnv.EMAIL_DOMAIN || siteDomain || 'mirai.net').toLowerCase();
const mailEnvFile = path.join(root, 'mail', 'server', '.env');
const mailEnv = readEnv(mailEnvFile);
const systemPass = mailEnv.SYSTEM_SMTP_PASS || crypto.randomBytes(24).toString('base64url');
const submissionPort = standardPorts ? 587 : (mailEnv.SUBMISSION_PORT || 2587);
const localSmtp = `smtp://system:${systemPass}@127.0.0.1:${submissionPort}`;
// Keep a custom SMTP provider if one was configured; otherwise send through Mirai Mail.
// (The local submission port has a self-signed certificate, so the accounts server is told to accept it.)
const smtpUrl = accEnv.SMTP_URL && !accEnv.SMTP_URL.includes('@127.0.0.1:') ? accEnv.SMTP_URL : localSmtp;
writeEnv(accEnvFile, {
  ...lanCertEnv,
  PORT: listenPort(accountsUrl, 4000),
  ISSUER: accountsUrl,
  BRAND_NAME: brand,
  EMAIL_DOMAIN: domain,
  SMTP_URL: smtpUrl,
  SMS_PROVIDER: accEnv.SMS_PROVIDER || '',
  SMTP_FROM_ADDRESS: accEnv.SMTP_FROM_ADDRESS || `noreply@${domain}`,
  ALLOW_SIGNUP: accEnv.ALLOW_SIGNUP || 'true',
  COOKIE_SECURE: accountsUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: proxied(accountsUrl, accEnv),
  ...lanTlsEnv('accounts'),
}, `${brand} Account server — generated by npm run setup`);

// The server admin account (Tsunami admin panel, …): created once with a generated password.
const credFile = path.join(root, 'ADMIN_CREDENTIALS.txt');
let newAdmin = null;
const admins = execSync('node scripts/admin.js list-admins', { cwd: path.join(root, 'accounts') }).toString().trim();
if (!admins) {
  step('Creating the admin account');
  newAdmin = JSON.parse(execSync('node scripts/admin.js create-admin admin --json', { cwd: path.join(root, 'accounts') }).toString().trim().split('\n').pop());
  fs.writeFileSync(credFile, [
    `${brand} server admin account — created ${new Date().toISOString()}`,
    '',
    `Username: ${newAdmin.username}   (sign in as ${newAdmin.username} or ${newAdmin.username}@${domain})`,
    `Password: ${newAdmin.password}`,
    '',
    `Sign in:  ${accountsUrl}/signin`,
    `Tsunami admin panel: ${tsunamiUrl}/admin`,
    '',
    'Change this password after signing in (Account → Security), then delete this file.',
    'Lost it? Run:  node accounts/scripts/admin.js reset-password admin',
    'Make someone else an admin:  node accounts/scripts/admin.js make-admin <username>',
    '',
  ].join('\n'), { mode: 0o600 });
}

step('Registering Tsunami with the accounts server');
const redirects = [...new Set([`${tsunamiUrl}/auth/callback`, 'http://localhost:5173/auth/callback', 'http://localhost:4100/auth/callback'])];
const tsuEnvFile = path.join(root, 'tsunami', 'server', '.env');
const tsuEnv = readEnv(tsuEnvFile);
const rotate = !tsuEnv.CLIENT_SECRET ? ' --rotate-secret' : '';
const out = execSync(`node scripts/register-client.js --id tsunami --name Tsunami ${redirects.map((r) => `--redirect ${r}`).join(' ')} `
  + `--homepage ${tsunamiUrl} --icon ${tsunamiUrl}/favicon.svg --first-party --json${rotate}`, { cwd: path.join(root, 'accounts') }).toString();
const { client_secret } = JSON.parse(out.trim().split('\n').pop());

step('Writing tsunami/server/.env');
writeEnv(tsuEnvFile, {
  ...lanCertEnv,
  PORT: listenPort(tsunamiUrl, 4100),
  PUBLIC_URL: tsunamiUrl,
  ACCOUNTS_URL: accountsUrl,
  CLIENT_ID: 'tsunami',
  CLIENT_SECRET: client_secret || tsuEnv.CLIENT_SECRET,
  SESSION_SECRET: tsuEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  COOKIE_SECURE: tsunamiUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: proxied(tsunamiUrl, tsuEnv),
  ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
  RTMP_PORT: tsuEnv.RTMP_PORT || 1935,
  // auto = the fastest working GPU (NVENC, Quick Sync, AMF/VAAPI, VideoToolbox), else the CPU. libx264 was the old default.
  VIDEO_ENCODER: !tsuEnv.VIDEO_ENCODER || tsuEnv.VIDEO_ENCODER === 'libx264' ? 'auto' : tsuEnv.VIDEO_ENCODER,
  MAX_UPLOAD_MB: tsuEnv.MAX_UPLOAD_MB || 8192,
  MAX_RENDITION: tsuEnv.MAX_RENDITION || 2160,
  // Music recognition for "Music in this video" (see README): free key at acoustid.org/new-application, optional AudD token.
  ACOUSTID_KEY: tsuEnv.ACOUSTID_KEY || '',
  AUDD_API_TOKEN: tsuEnv.AUDD_API_TOKEN || '',
  SUITE_SECRET: suiteSecret,
  CLOUD_INTERNAL_URL: internalUrl(cloudUrl, 4300),
  CLOUD_URL: cloudUrl,
}, 'Tsunami server — generated by npm run setup');

step('Registering Mirai Mail with the accounts server');
const mailRedirects = [...new Set([`${mailUrl}/auth/callback`, 'http://localhost:5174/auth/callback', 'http://localhost:4200/auth/callback'])];
const mailOut = execSync(`node scripts/register-client.js --id mail --name "${brand} Mail" ${mailRedirects.map((r) => `--redirect ${r}`).join(' ')} `
  + `--homepage ${mailUrl} --icon ${mailUrl}/favicon.svg --first-party --json${mailEnv.CLIENT_SECRET ? '' : ' --rotate-secret'}`, { cwd: path.join(root, 'accounts') }).toString();
const mailSecret = JSON.parse(mailOut.trim().split('\n').pop()).client_secret;

step('Writing mail/server/.env');
fs.mkdirSync(path.join(root, 'mail', 'server', 'data'), { recursive: true });
const dkimFile = path.join(root, 'mail', 'server', 'data', 'dkim-private.pem');
if (!fs.existsSync(dkimFile)) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(dkimFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
}
const dkimPub = crypto.createPublicKey(fs.readFileSync(dkimFile)).export({ type: 'spki', format: 'der' }).toString('base64');
// A mail hostname that just followed the old address (localhost or the previous IP) follows the new one.
const followedHost = !mailEnv.MAIL_HOSTNAME || mailEnv.MAIL_HOSTNAME === 'localhost' || mailEnv.MAIL_HOSTNAME === saved.host || /^[\d.]+$/.test(mailEnv.MAIL_HOSTNAME);
const mailHost = opt('mail-hostname') || (!followedHost && mailEnv.MAIL_HOSTNAME) || (siteDomain ? `mail.${siteDomain}` : host);

// TLS for IMAP / SMTP: use the certificate you pass, keep one already configured, or make a self-signed one.
let tls = { TLS_KEY: mailEnv.TLS_KEY, TLS_CERT: mailEnv.TLS_CERT, TLS_SELF_SIGNED: mailEnv.TLS_SELF_SIGNED };
if (opt('tls-key') && opt('tls-cert')) tls = { TLS_KEY: path.resolve(opt('tls-key')), TLS_CERT: path.resolve(opt('tls-cert')), TLS_SELF_SIGNED: 'false' };
else if (!tls.TLS_KEY || (tls.TLS_SELF_SIGNED === 'true' && (!fs.existsSync(path.resolve(root, 'mail', 'server', tls.TLS_KEY)) || (mailEnv.MAIL_HOSTNAME && mailEnv.MAIL_HOSTNAME !== mailHost)))) {
  step(`Creating a self-signed TLS certificate for ${mailHost}`);
  const { default: selfsigned } = await import('selfsigned');
  const names = [...new Set([mailHost, 'localhost'])];
  const pems = await selfsigned.generate([{ name: 'commonName', value: mailHost }], {
    days: 3650, keySize: 2048, algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames: [...names.map((n) => (/^[\d.]+$/.test(n) ? { type: 7, ip: n } : { type: 2, value: n })), { type: 7, ip: '127.0.0.1' }] }],
  });
  fs.mkdirSync(path.join(root, 'mail', 'server', 'data', 'tls'), { recursive: true });
  fs.writeFileSync(path.join(root, 'mail', 'server', 'data', 'tls', 'key.pem'), pems.private, { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'mail', 'server', 'data', 'tls', 'cert.pem'), pems.cert);
  tls = { TLS_KEY: 'data/tls/key.pem', TLS_CERT: 'data/tls/cert.pem', TLS_SELF_SIGNED: 'true' };
}
const ports = standardPorts
  ? { SMTP_PORT: 25, SUBMISSION_PORT: 587, SUBMISSIONS_PORT: 465, IMAP_PORT: 143, IMAPS_PORT: 993 }
  : { SMTP_PORT: mailEnv.SMTP_PORT || 2525, SUBMISSION_PORT: submissionPort, SUBMISSIONS_PORT: mailEnv.SUBMISSIONS_PORT || 1465, IMAP_PORT: mailEnv.IMAP_PORT || 1143, IMAPS_PORT: mailEnv.IMAPS_PORT || 1993 };
writeEnv(mailEnvFile, {
  ...lanCertEnv,
  PORT: listenPort(mailUrl, 4200),
  PUBLIC_URL: mailUrl,
  ACCOUNTS_URL: accountsUrl,
  CLIENT_ID: 'mail',
  CLIENT_SECRET: mailSecret || mailEnv.CLIENT_SECRET,
  SESSION_SECRET: mailEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  COOKIE_SECURE: mailUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: proxied(mailUrl, mailEnv),
  ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
  MAIL_DOMAIN: domain,
  MAIL_HOSTNAME: mailHost,
  ...ports,
  ...tls,
  SYSTEM_SMTP_USER: 'system',
  SYSTEM_SMTP_PASS: systemPass,
  OUTBOUND: opt('outbound') || mailEnv.OUTBOUND || 'direct',
  DKIM_SELECTOR: mailEnv.DKIM_SELECTOR || 'mirai',
  POSTMASTER: mailEnv.POSTMASTER || '',
  VERIFY_INBOUND: mailEnv.VERIFY_INBOUND || 'true',
  MAX_MESSAGE_MB: mailEnv.MAX_MESSAGE_MB || 25,
  SUITE_SECRET: suiteSecret,
  CLOUD_INTERNAL_URL: internalUrl(cloudUrl, 4300),
  CLOUD_URL: cloudUrl,
  CALENDAR_INTERNAL_URL: internalUrl(calendarUrl, 4500),
  CALENDAR_URL: calendarUrl,
  CONTACTS_URL: contactsUrl,
}, `${brand} Mail server — generated by npm run setup`);

// ---------------------------------------------------------------- Minami Cloud + Mirai Photos (one server, two apps)

/** Registers a web app with the accounts server; returns its client secret (null = unchanged). */
function register(id, name, url, devPort, prodPort, hasSecret) {
  const r = [...new Set([`${url}/auth/callback`, `http://localhost:${devPort}/auth/callback`, `http://localhost:${prodPort}/auth/callback`])];
  const out = execSync(`node scripts/register-client.js --id ${id} --name "${name}" ${r.map((x) => `--redirect ${x}`).join(' ')} `
    + `--homepage ${url} --icon ${url}/favicon.svg --first-party --json${hasSecret ? '' : ' --rotate-secret'}`, { cwd: path.join(root, 'accounts') }).toString();
  return JSON.parse(out.trim().split('\n').pop()).client_secret;
}

step('Registering Minami Cloud and Mirai Photos with the accounts server');
const cloudEnvFile = path.join(root, 'cloud', 'server', '.env');
const cloudEnv = readEnv(cloudEnvFile);
const cloudSecret = register('cloud', 'Minami Cloud', cloudUrl, 5175, 4300, cloudEnv.CLIENT_SECRET);
const photosSecret = register('photos', `${brand} Photos`, photosUrl, 5176, 4400, cloudEnv.PHOTOS_CLIENT_SECRET);

step('Writing cloud/server/.env');
writeEnv(cloudEnvFile, {
  ...lanCertEnv,
  PORT: listenPort(cloudUrl, 4300),
  PUBLIC_URL: cloudUrl,
  PHOTOS_PORT: listenPort(photosUrl, 4400),
  PHOTOS_URL: photosUrl,
  ACCOUNTS_URL: accountsUrl,
  BRAND_NAME: brand,
  CLOUD_NAME: cloudEnv.CLOUD_NAME || 'Minami Cloud',
  CLIENT_ID: 'cloud',
  CLIENT_SECRET: cloudSecret || cloudEnv.CLIENT_SECRET,
  PHOTOS_CLIENT_ID: 'photos',
  PHOTOS_CLIENT_SECRET: photosSecret || cloudEnv.PHOTOS_CLIENT_SECRET,
  SESSION_SECRET: cloudEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  SUITE_SECRET: suiteSecret,
  COOKIE_SECURE: cloudUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: proxied(cloudUrl, cloudEnv),
  ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
  QUOTA_GB: cloudEnv.QUOTA_GB || 15,
  MAX_UPLOAD_MB: cloudEnv.MAX_UPLOAD_MB || 10240,
}, 'Minami Cloud + Mirai Photos server — generated by npm run setup');

// ---------------------------------------------------------------- Mirai Calendar + Mirai Contacts (one server, two apps)

step('Registering Mirai Calendar and Mirai Contacts with the accounts server');
const calEnvFile = path.join(root, 'calendar', 'server', '.env');
const calEnv = readEnv(calEnvFile);
const calSecret = register('calendar', `${brand} Calendar`, calendarUrl, 5177, 4500, calEnv.CLIENT_SECRET);
const conSecret = register('contacts', `${brand} Contacts`, contactsUrl, 5178, 4600, calEnv.CONTACTS_CLIENT_SECRET);

step('Writing calendar/server/.env');
writeEnv(calEnvFile, {
  ...lanCertEnv,
  PORT: listenPort(calendarUrl, 4500),
  PUBLIC_URL: calendarUrl,
  CONTACTS_PORT: listenPort(contactsUrl, 4600),
  CONTACTS_URL: contactsUrl,
  ACCOUNTS_URL: accountsUrl,
  BRAND_NAME: brand,
  CLIENT_ID: 'calendar',
  CLIENT_SECRET: calSecret || calEnv.CLIENT_SECRET,
  CONTACTS_CLIENT_ID: 'contacts',
  CONTACTS_CLIENT_SECRET: conSecret || calEnv.CONTACTS_CLIENT_SECRET,
  SESSION_SECRET: calEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  SUITE_SECRET: suiteSecret,
  COOKIE_SECURE: calendarUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: proxied(calendarUrl, calEnv),
  ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
  MAIL_INTERNAL_URL: internalUrl(mailUrl, 4200),
  MAIL_URL: mailUrl,
}, 'Mirai Calendar + Contacts server — generated by npm run setup');

if (hikariPresent) {
  step('Registering Hikari with the accounts server');
  const hkEnvFile = path.join(hikariDir, 'server', '.env');
  const hkEnv = readEnv(hkEnvFile);
  const hkSecret = register('hikari', 'Hikari', hikariUrl, 5179, 4700, hkEnv.CLIENT_SECRET);
  writeEnv(hkEnvFile, {
    PORT: listenPort(hikariUrl, 4700),
    PUBLIC_URL: hikariUrl,
    BRAND_NAME: brand,
    ACCOUNTS_URL: accountsUrl,
    ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
    CLIENT_ID: 'hikari',
    CLIENT_SECRET: hkSecret || hkEnv.CLIENT_SECRET,
    SESSION_SECRET: hkEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    COOKIE_SECURE: hikariUrl.startsWith('https') ? 'true' : 'false',
    TRUST_PROXY: proxied(hikariUrl, hkEnv),
    SUITE_SECRET: suiteSecret,
    CLOUD_URL: cloudUrl,
    CLOUD_INTERNAL_URL: internalUrl(cloudUrl, 4300),
    TSUNAMI_URL: tsunamiUrl,
    TSUNAMI_INTERNAL_URL: internalUrl(tsunamiUrl, 4100),
    CALENDAR_URL: calendarUrl,
    // SoraLab as browsers reach it (its https:// network address when that's on): Sora Ningyō avatars as your camera.
    SORALAB_URL: soralabPresent ? soralabUrl : '',
    ...lanTlsEnv('hikari'),
    // Bigger calls go through Hikari's SFU: media on RTC_MIN_PORT–RTC_MAX_PORT (UDP + TCP), reached at
    // RTC_ANNOUNCED_IP. That follows this computer's network IP unless you set it (--rtc-ip, or by hand).
    SFU: hkEnv.SFU || 'on',
    RTC_MIN_PORT: hkEnv.RTC_MIN_PORT || '40000',
    RTC_MAX_PORT: hkEnv.RTC_MAX_PORT || '40100',
    RTC_ANNOUNCED_IP: opt('rtc-ip') || (!hkEnv.RTC_ANNOUNCED_IP || hkEnv.RTC_ANNOUNCED_IP === saved.host || hkEnv.RTC_ANNOUNCED_IP === host
      ? (/^[\d.]+$/.test(host) ? host : detectLanIp() || undefined) : hkEnv.RTC_ANNOUNCED_IP),
  }, 'Hikari by Mirai — generated by the suite\'s npm run setup');
}

if (soralabPresent) {
  step('Registering SoraLab with the accounts server');
  const slEnvFile = path.join(soralabDir, 'server', '.env');
  const slEnv = readEnv(slEnvFile);
  const slSecret = register('soralab', 'SoraLab', soralabUrl, 5180, 4800, slEnv.CLIENT_SECRET);
  writeEnv(slEnvFile, {
    PORT: listenPort(soralabUrl, 4800),
    PUBLIC_URL: soralabUrl,
    BRAND_NAME: brand,
    ACCOUNTS_URL: accountsUrl,
    ACCOUNTS_INTERNAL_URL: internalUrl(accountsUrl, 4000),
    CLIENT_ID: 'soralab',
    CLIENT_SECRET: slSecret || slEnv.CLIENT_SECRET,
    SESSION_SECRET: slEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    COOKIE_SECURE: soralabUrl.startsWith('https') ? 'true' : 'false',
    TRUST_PROXY: proxied(soralabUrl, slEnv),
    SUITE_SECRET: suiteSecret,
    CLOUD_URL: cloudUrl,
    CLOUD_INTERNAL_URL: internalUrl(cloudUrl, 4300),
    PHOTOS_URL: photosUrl,
    TSUNAMI_URL: tsunamiUrl,
    TSUNAMI_INTERNAL_URL: internalUrl(tsunamiUrl, 4100),
    // Sora Ningyō's "Go live on Tsunami" pushes RTMP to Tsunami's ingest on this machine.
    TSUNAMI_RTMP_URL: `rtmp://127.0.0.1:${tsuEnv.RTMP_PORT || 1935}/live`,
    // Renders use the same encoder choice as Tsunami (auto = fastest GPU that works, else CPU).
    VIDEO_ENCODER: slEnv.VIDEO_ENCODER || tsuEnv.VIDEO_ENCODER || 'auto',
    ...(tsuEnv.FFMPEG_PATH ? { FFMPEG_PATH: tsuEnv.FFMPEG_PATH } : {}),
    ...(tsuEnv.FFPROBE_PATH ? { FFPROBE_PATH: tsuEnv.FFPROBE_PATH } : {}),
    // Pages allowed to use Sora Ningyō avatars from SoraLab (Hikari's avatar camera): Hikari's address, its plain http://
    // address on the network (which moves to https), and on this computer localhost and Hikari's dev port.
    SUITE_ORIGINS: hikariPresent ? [...new Set([hikariUrl, ...(lanHttps ? [`http://${host}:4700`] : []), 'http://localhost:4700', 'http://localhost:5179'].map((u) => new URL(u).origin))].join(',') : '',
    ...lanTlsEnv('soralab'),
  }, 'SoraLab by Mirai Creative Suite — generated by the suite\'s npm run setup');
}

// ---------------------------------------------------------------- installable apps (PWA)
// Each web app gets a service worker (offline shell, push notifications, share target) and a manifest,
// so it can be installed from the browser ("Install app" / "Add to Home Screen").
step('Writing app manifests and service workers');
const cloudName = cloudEnv.CLOUD_NAME || 'Minami Cloud';
const PWA = {
  'tsunami/web': { id: 'tsunami', name: 'Tsunami', short: 'Tsunami', desc: 'Watch, upload and stream videos.', theme: '#0f1124',
    share: ['video/*', 'audio/*', '.mkv', '.mov', '.mp4', '.webm', '.mp3', '.m4a', '.flac'] },
  'mail/web': { id: 'mail', name: `${brand} Mail`, short: 'Mail', desc: `Email for your ${brand} Account.` },
  'cloud/web': { id: 'cloud', name: cloudName, short: cloudName.replace(/^Minami /, ''), desc: 'Store, share and open your files anywhere.', share: ['*/*'] },
  'photos/web': { id: 'photos', name: `${brand} Photos`, short: 'Photos', desc: 'Back up and organise your photos and videos.', share: ['image/*', 'video/*'] },
  'calendar/web': { id: 'calendar', name: `${brand} Calendar`, short: 'Calendar', desc: 'Your events, reminders and invitations.' },
  'contacts/web': { id: 'contacts', name: `${brand} Contacts`, short: 'Contacts', desc: 'Your address book.' },
  [HIKARI_WEB]: { id: 'hikari', name: 'Hikari', short: 'Hikari', desc: 'Chat, voice and video with friends and communities.', theme: '#0A0F24', share: ['image/*', 'video/*', 'audio/*', '*/*'] },
  [SORALAB_WEB]: { id: 'soralab', name: 'SoraLab', short: 'SoraLab', desc: 'Photo, design, layout, video, motion, audio and PDF apps — SoraLab by Mirai Creative Suite.', theme: '#0B0E1A',
    share: ['image/*', 'video/*', 'audio/*', 'application/pdf', '.ttf', '.otf', '.woff', '.woff2'] },
};
for (const d of WEB_PACKAGES) {
  const a = PWA[d];
  const pub = path.join(root, d, 'public');
  const icons = path.join(pub, 'brand', 'app');
  fs.mkdirSync(icons, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'brand', 'png')).filter((f) => f.startsWith(`${a.id}-`))) fs.copyFileSync(path.join(root, 'brand', 'png', f), path.join(icons, f));
  fs.copyFileSync(path.join(root, 'shared', 'web', 'sw.js'), path.join(pub, 'sw.js'));
  if (a.id === 'hikari') fs.copyFileSync(path.join(root, 'brand', 'svg', 'icon-chat.svg'), path.join(pub, 'favicon.svg'));
  if (a.id === 'soralab') fs.copyFileSync(path.join(root, 'brand', 'svg', 'icon-creative.svg'), path.join(pub, 'favicon.svg'));
  const manifest = {
    id: '/', name: a.name, short_name: a.short, description: a.desc, start_url: '/', scope: '/', display: 'standalone',
    background_color: '#1A1F3D', theme_color: a.theme || '#1A1F3D',
    icons: [
      { src: `/brand/app/${a.id}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `/brand/app/${a.id}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `/brand/app/${a.id}-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    ...(a.share ? { share_target: { action: '/share-target', method: 'POST', enctype: 'multipart/form-data',
      params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: a.share }] } } } : {}),
  };
  fs.writeFileSync(path.join(pub, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));
}

if (!skipBuild) {
  for (const d of WEB_PACKAGES) {
    step(`Building ${d}`);
    sh('npm run build', path.join(root, d));
  }
}

// ---------------------------------------------------------------- HTTPS (Caddy)
// For every https:// URL, Caddy gets a free certificate (Let's Encrypt / ZeroSSL) and forwards to the app.
const caddyFile = path.join(root, 'Caddyfile');
const sites = [[accountsUrl, 4000], [tsunamiUrl, 4100], [mailUrl, 4200], [cloudUrl, 4300], [photosUrl, 4400], [calendarUrl, 4500], [contactsUrl, 4600], ...(hikariPresent ? [[hikariUrl, 4700]] : []), ...(soralabPresent ? [[soralabUrl, 4800]] : [])]
  .filter(([u]) => isHttps(u) && !(lanTls && Object.values(LAN_HTTPS_PORTS).map(String).includes(new URL(u).port)));
if (sites.length) {
  step('Writing Caddyfile (HTTPS)');
  const acmeEmail = opt('acme-email') || `postmaster@${domain}`;
  const blocks = sites.map(([u, port]) => {
    const h = new URL(u).host; // includes :port when one was given
    return `${h} {
	tls ${opt('tls') === 'internal' ? 'internal' : acmeEmail}
	# Uploads (videos, Cloud files) can be large; no body limit, no timeout. SSE (live chat, live counts) is flushed immediately.
	reverse_proxy 127.0.0.1:${port} {
		flush_interval -1
		transport http {
			read_timeout 0
			write_timeout 0
		}
	}
}`;
  });
  const fresh = `# Generated by npm run setup — HTTPS for the ${brand} suite with automatic certificates.
# DNS: point each name below at this server, and open ports 80 and 443. Then:
#   Linux:   sudo ./scripts/install-service-linux.sh   (sets up Caddy if it's installed: sudo apt install caddy)
#   Windows: the service installer runs Caddy too (winget install CaddyServer.Caddy)
#   By hand: caddy run --config Caddyfile
# Re-running setup rewrites this file; put your own sites in a separate file.

${blocks.join('\n\n')}
`;
  fs.writeFileSync(caddyFile, fresh);
} else if (fs.existsSync(caddyFile) && fs.readFileSync(caddyFile, 'utf8').startsWith('# Generated by npm run setup')) {
  fs.rmSync(caddyFile); // back to plain http: the old proxy config would point at the wrong names
}

fs.writeFileSync(settingsFile, `${JSON.stringify({
  _note: 'Written by npm run setup. npm start re-runs setup by itself when autoHost is true and this computer\'s network IP changes.',
  autoHost, host, lanHttps, domain: siteDomain || null, tls: opt('tls') || null, acmeEmail: opt('acme-email') || null, updated_at: new Date().toISOString(),
}, null, 2)}\n`);

if (newAdmin) {
  console.log(`\n\x1b[1m\x1b[35mAdmin account created\x1b[0m  (also saved to ${path.relative(process.cwd(), credFile) || credFile}, readable only by you)
  username: \x1b[1m${newAdmin.username}\x1b[0m
  password: \x1b[1m${newAdmin.password}\x1b[0m
  Change the password after signing in, then delete ADMIN_CREDENTIALS.txt.`);
}
if (!tsuEnv.ACOUSTID_KEY && !tsuEnv.AUDD_API_TOKEN) console.log('\nTip: to recognize the music in uploaded videos, put a free AcoustID key (acoustid.org/new-application) in tsunami/server/.env as ACOUSTID_KEY — see README → Music recognition.');
if (lanTls) console.log(`\n\x1b[1mHTTPS on your network:\x1b[0m Mirai Account (${accountsUrl}), Hikari (${hikariUrl}) and SoraLab (${soralabUrl}) use a certificate from this
  suite's own authority, so calls, the camera and mic work on every device. The first visit shows a browser warning; to get rid
  of it, open ${accountsUrl}/certificate on each device and follow the steps there (the plain http:// addresses send you there).`);
if (autoHost) console.log(`\nUsing this computer's network address \x1b[1m${host}\x1b[0m${host === 'localhost' ? ' (no network found — only this computer can connect; run setup again once it\'s online)' : ', so other devices on your network can sign in. If it changes, npm start updates everything by itself'}.`);
console.log(`\n\x1b[32m✔ Setup complete.\x1b[0m  Run \x1b[1mnpm start\x1b[0m, then open ${tsunamiUrl}
  Accounts:  ${accountsUrl}/myaccount
  Mail:      ${mailUrl}
  Admin:     ${tsunamiUrl}/admin   (server admins only)
  Cloud:     ${cloudUrl}   (WebDAV: ${cloudUrl}/dav/ — username = your address, password = an app password)
  Photos:    ${photosUrl}
  Calendar:  ${calendarUrl}   (CalDAV/CardDAV server for phones: ${calendarUrl} — username = your address, password = an app password)
  Contacts:  ${contactsUrl}
${hikariPresent ? `  Hikari:    ${hikariUrl}   (chat, voice and video)\n` : `  Hikari:    not installed — clone https://github.com/Subuwu97/Hikari next to this folder and run setup again\n`}${soralabPresent ? `  SoraLab:   ${soralabUrl}   (photo, design, layout, video, motion, audio and PDF)\n` : `  SoraLab:   not installed — clone https://github.com/Subuwu97/soralab next to this folder and run setup again\n`}  OBS:       rtmp://${new URL(tsunamiUrl).hostname}:1935/live  (stream key in Tsunami Studio → Go live)
  Mail apps: IMAP ${mailHost}:${ports.IMAPS_PORT} (SSL) · SMTP ${mailHost}:${ports.SUBMISSIONS_PORT} (SSL) · username = full address, password = app password

${sites.length ? `\x1b[1mHTTPS:\x1b[0m Caddyfile written for ${sites.map(([u]) => new URL(u).host).join(', ')}.
  Point those names at this server (A/AAAA records), open ports 80 and 443, then run the service installer
  (it starts Caddy) or: caddy run --config Caddyfile

` : ''}\x1b[1mTo send and receive internet email for ${domain}\x1b[0m, add these DNS records (see README → Mail):
  MX     ${domain}                      →  10 ${mailHost}
  TXT    ${domain}                      →  "v=spf1 a:${mailHost} ~all"
  TXT    ${mailEnv.DKIM_SELECTOR || 'mirai'}._domainkey.${domain}    →  "v=DKIM1; k=rsa; p=${dkimPub}"
  TXT    _dmarc.${domain}               →  "v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}"`);
