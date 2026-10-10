#!/usr/bin/env node
// One-time setup: installs dependencies, writes .env files with fresh secrets,
// registers Tsunami as an app on the accounts server, and builds the web app.
//
//   npm run setup
//   npm run setup -- --host 100.64.0.12            (Tailscale / LAN IP or hostname)
//   npm run setup -- --tsunami-url https://tsunami.example.com --accounts-url https://accounts.example.com --mail-url https://mail.example.com
//   npm run setup -- --cloud-url https://cloud.example.com --photos-url https://photos.example.com
//   npm run setup -- --calendar-url https://calendar.example.com --contacts-url https://contacts.example.com
//   npm run setup -- --mail-hostname mx.example.com --email-domain example.com --outbound smtp://user:pass@smtp.relay.com:587
//   npm run setup -- --standard-ports        (mail on 25/587/465/143/993 instead of 2525/2587/1465/1143/1993)
//   npm run setup -- --tls-key /path/privkey.pem --tls-cert /path/fullchain.pem   (real certificate for IMAP/SMTP)
//
// Works the same on Linux, macOS and Windows. Safe to re-run: existing secrets and hand-edited settings are kept.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const skipInstall = args.includes('--skip-install');
const skipBuild = args.includes('--skip-build');
const standardPorts = args.includes('--standard-ports');

const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 20 || (maj === 20 && min < 19)) {
  console.error(`Node.js 20.19 or newer is required (you have ${process.versions.node}). Download it from https://nodejs.org`);
  process.exit(1);
}

const host = opt('host') || 'localhost';
const tsunamiUrl = (opt('tsunami-url') || `http://${host}:4100`).replace(/\/$/, '');
const accountsUrl = (opt('accounts-url') || `http://${host}:4000`).replace(/\/$/, '');
const mailUrl = (opt('mail-url') || `http://${host}:4200`).replace(/\/$/, '');
const cloudUrl = (opt('cloud-url') || `http://${host}:4300`).replace(/\/$/, '');
const photosUrl = (opt('photos-url') || `http://${host}:4400`).replace(/\/$/, '');
const calendarUrl = (opt('calendar-url') || `http://${host}:4500`).replace(/\/$/, '');
const contactsUrl = (opt('contacts-url') || `http://${host}:4600`).replace(/\/$/, '');

const WEB_PACKAGES = ['tsunami/web', 'mail/web', 'cloud/web', 'photos/web', 'calendar/web', 'contacts/web'];
const SERVER_PACKAGES = ['accounts', 'tsunami/server', 'mail/server', 'cloud/server', 'calendar/server'];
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

// Brand assets: each web app serves /brand/* from its own public folder. Missing files are copied from brand/
// (files you've replaced there are left alone).
step('Copying brand assets');
const brandFiles = [
  ...fs.readdirSync(path.join(root, 'brand')).filter((f) => /\.(png|svg|jpg)$/.test(f)).map((f) => path.join(root, 'brand', f)),
  ...['svg', 'art'].flatMap((d) => fs.readdirSync(path.join(root, 'brand', d)).map((f) => path.join(root, 'brand', d, f))),
];
for (const pub of ['accounts/public', ...WEB_PACKAGES.map((d) => `${d}/public`)]) {
  const dest = path.join(root, pub, 'brand');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of brandFiles) if (!fs.existsSync(path.join(dest, path.basename(f)))) fs.copyFileSync(f, path.join(dest, path.basename(f)));
}

// Shared by the suite's servers for calls to each other (Mail → Cloud, Tsunami → Cloud, Mail → Calendar).
const envOf = (d) => readEnv(path.join(root, d, '.env'));
const suiteSecret = ['mail/server', 'tsunami/server', 'cloud/server', 'calendar/server'].map((d) => envOf(d).SUITE_SECRET).find(Boolean) || crypto.randomBytes(32).toString('hex');

step('Writing accounts/.env');
const accEnvFile = path.join(root, 'accounts', '.env');
const accEnv = readEnv(accEnvFile);
// The suite was called Hy:Rain, then briefly Minami; existing installs move to Mirai automatically.
const OLD_BRANDS = ['Hy:Rain', 'Minami'];
const brand = opt('brand') || (accEnv.BRAND_NAME && !OLD_BRANDS.includes(accEnv.BRAND_NAME) ? accEnv.BRAND_NAME : 'Mirai');
const domain = (opt('email-domain') || accEnv.EMAIL_DOMAIN || 'mirai.net').toLowerCase();
const mailEnvFile = path.join(root, 'mail', 'server', '.env');
const mailEnv = readEnv(mailEnvFile);
const systemPass = mailEnv.SYSTEM_SMTP_PASS || crypto.randomBytes(24).toString('base64url');
const submissionPort = standardPorts ? 587 : (mailEnv.SUBMISSION_PORT || 2587);
const localSmtp = `smtp://system:${systemPass}@127.0.0.1:${submissionPort}`;
// Keep a custom SMTP provider if one was configured; otherwise send through Mirai Mail.
// (The local submission port has a self-signed certificate, so the accounts server is told to accept it.)
const smtpUrl = accEnv.SMTP_URL && !accEnv.SMTP_URL.includes('@127.0.0.1:') ? accEnv.SMTP_URL : localSmtp;
writeEnv(accEnvFile, {
  PORT: new URL(accountsUrl).port || (accountsUrl.startsWith('https') ? 443 : 80),
  ISSUER: accountsUrl,
  BRAND_NAME: brand,
  EMAIL_DOMAIN: domain,
  SMTP_URL: smtpUrl,
  SMS_PROVIDER: accEnv.SMS_PROVIDER || '',
  SMTP_FROM_ADDRESS: accEnv.SMTP_FROM_ADDRESS || `noreply@${domain}`,
  ALLOW_SIGNUP: accEnv.ALLOW_SIGNUP || 'true',
  COOKIE_SECURE: accountsUrl.startsWith('https') ? 'true' : 'false',
  TRUST_PROXY: accEnv.TRUST_PROXY || 'false',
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
  PORT: new URL(tsunamiUrl).port || (tsunamiUrl.startsWith('https') ? 443 : 80),
  PUBLIC_URL: tsunamiUrl,
  ACCOUNTS_URL: accountsUrl,
  CLIENT_ID: 'tsunami',
  CLIENT_SECRET: client_secret || tsuEnv.CLIENT_SECRET,
  SESSION_SECRET: tsuEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  COOKIE_SECURE: tsunamiUrl.startsWith('https') ? 'true' : 'false',
  RTMP_PORT: tsuEnv.RTMP_PORT || 1935,
  VIDEO_ENCODER: tsuEnv.VIDEO_ENCODER || 'libx264',
  MAX_UPLOAD_MB: tsuEnv.MAX_UPLOAD_MB || 8192,
  MAX_RENDITION: tsuEnv.MAX_RENDITION || 2160,
  SUITE_SECRET: suiteSecret,
  CLOUD_INTERNAL_URL: tsuEnv.CLOUD_INTERNAL_URL || `http://127.0.0.1:${new URL(cloudUrl).port || 4300}`,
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
const mailHost = opt('mail-hostname') || mailEnv.MAIL_HOSTNAME || (host === 'localhost' ? 'localhost' : host);

// TLS for IMAP / SMTP: use the certificate you pass, keep one already configured, or make a self-signed one.
let tls = { TLS_KEY: mailEnv.TLS_KEY, TLS_CERT: mailEnv.TLS_CERT, TLS_SELF_SIGNED: mailEnv.TLS_SELF_SIGNED };
if (opt('tls-key') && opt('tls-cert')) tls = { TLS_KEY: path.resolve(opt('tls-key')), TLS_CERT: path.resolve(opt('tls-cert')), TLS_SELF_SIGNED: 'false' };
else if (!tls.TLS_KEY || (tls.TLS_SELF_SIGNED === 'true' && !fs.existsSync(path.resolve(root, 'mail', 'server', tls.TLS_KEY)))) {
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
  PORT: new URL(mailUrl).port || (mailUrl.startsWith('https') ? 443 : 80),
  PUBLIC_URL: mailUrl,
  ACCOUNTS_URL: accountsUrl,
  CLIENT_ID: 'mail',
  CLIENT_SECRET: mailSecret || mailEnv.CLIENT_SECRET,
  SESSION_SECRET: mailEnv.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  COOKIE_SECURE: mailUrl.startsWith('https') ? 'true' : 'false',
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
  CLOUD_INTERNAL_URL: mailEnv.CLOUD_INTERNAL_URL || `http://127.0.0.1:${new URL(cloudUrl).port || 4300}`,
  CLOUD_URL: cloudUrl,
  CALENDAR_INTERNAL_URL: mailEnv.CALENDAR_INTERNAL_URL || `http://127.0.0.1:${new URL(calendarUrl).port || 4500}`,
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
  PORT: new URL(cloudUrl).port || (cloudUrl.startsWith('https') ? 443 : 80),
  PUBLIC_URL: cloudUrl,
  PHOTOS_PORT: new URL(photosUrl).port || (photosUrl.startsWith('https') ? 443 : 80),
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
  PORT: new URL(calendarUrl).port || (calendarUrl.startsWith('https') ? 443 : 80),
  PUBLIC_URL: calendarUrl,
  CONTACTS_PORT: new URL(contactsUrl).port || (contactsUrl.startsWith('https') ? 443 : 80),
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
  MAIL_INTERNAL_URL: calEnv.MAIL_INTERNAL_URL || `http://127.0.0.1:${new URL(mailUrl).port || 4200}`,
  MAIL_URL: mailUrl,
}, 'Mirai Calendar + Contacts server — generated by npm run setup');

if (!skipBuild) {
  for (const d of WEB_PACKAGES) {
    step(`Building ${d}`);
    sh('npm run build', path.join(root, d));
  }
}

if (newAdmin) {
  console.log(`\n\x1b[1m\x1b[35mAdmin account created\x1b[0m  (also saved to ${path.relative(process.cwd(), credFile) || credFile}, readable only by you)
  username: \x1b[1m${newAdmin.username}\x1b[0m
  password: \x1b[1m${newAdmin.password}\x1b[0m
  Change the password after signing in, then delete ADMIN_CREDENTIALS.txt.`);
}
console.log(`\n\x1b[32m✔ Setup complete.\x1b[0m  Run \x1b[1mnpm start\x1b[0m, then open ${tsunamiUrl}
  Accounts:  ${accountsUrl}/myaccount
  Mail:      ${mailUrl}
  Admin:     ${tsunamiUrl}/admin   (server admins only)
  Cloud:     ${cloudUrl}   (WebDAV: ${cloudUrl}/dav/ — username = your address, password = an app password)
  Photos:    ${photosUrl}
  Calendar:  ${calendarUrl}   (CalDAV/CardDAV server for phones: ${calendarUrl} — username = your address, password = an app password)
  Contacts:  ${contactsUrl}
  OBS:       rtmp://${new URL(tsunamiUrl).hostname}:1935/live  (stream key in Tsunami Studio → Go live)
  Mail apps: IMAP ${mailHost}:${ports.IMAPS_PORT} (SSL) · SMTP ${mailHost}:${ports.SUBMISSIONS_PORT} (SSL) · username = full address, password = app password

\x1b[1mTo send and receive internet email for ${domain}\x1b[0m, add these DNS records (see README → Mail):
  MX     ${domain}                      →  10 ${mailHost}
  TXT    ${domain}                      →  "v=spf1 a:${mailHost} ~all"
  TXT    ${mailEnv.DKIM_SELECTOR || 'mirai'}._domainkey.${domain}    →  "v=DKIM1; k=rsa; p=${dkimPub}"
  TXT    _dmarc.${domain}               →  "v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}"`);
