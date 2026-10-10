import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const port = Number(process.env.PORT || 4200);
const accountsUrl = (process.env.ACCOUNTS_URL || 'http://localhost:4000').replace(/\/$/, '');
const dataDir = path.resolve(ROOT, process.env.DATA_DIR || 'data');

export const config = {
  port,
  host: process.env.HOST || '0.0.0.0',
  publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  accountsUrl,
  accountsInternalUrl: (process.env.ACCOUNTS_INTERNAL_URL || accountsUrl).replace(/\/$/, ''),
  clientId: process.env.CLIENT_ID || 'mail',
  clientSecret: process.env.CLIENT_SECRET || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  dataDir,
  webDist: path.resolve(ROOT, process.env.WEB_DIST || '../web/dist'),

  // The mail domain — must match EMAIL_DOMAIN on the accounts server.
  domain: (process.env.MAIL_DOMAIN || 'mirai.net').toLowerCase(),
  // Name this server uses in SMTP greetings; should match its DNS name / MX record.
  hostname: process.env.MAIL_HOSTNAME || os.hostname(),
  smtpPort: Number(process.env.SMTP_PORT || 2525),           // inbound (25 in production)
  submissionPort: Number(process.env.SUBMISSION_PORT || 2587), // authenticated sending for apps
  smtpBind: process.env.SMTP_BIND || '0.0.0.0',
  tlsKey: process.env.TLS_KEY ? path.resolve(ROOT, process.env.TLS_KEY) : '',
  tlsCert: process.env.TLS_CERT ? path.resolve(ROOT, process.env.TLS_CERT) : '',
  maxMessageMb: Number(process.env.MAX_MESSAGE_MB || 25),
  // Credentials other services (accounts server, Tsunami…) use on the submission port.
  systemUser: process.env.SYSTEM_SMTP_USER || 'system',
  systemPass: process.env.SYSTEM_SMTP_PASS || '',
  // Where postmaster@ and abuse@ go (a username).
  postmaster: process.env.POSTMASTER || '',

  // Outbound mail to other domains: "direct" (deliver to recipients' MX servers),
  // an smtp(s):// relay URL (Gmail, Resend, Mailgun, SES…), or "off".
  outbound: process.env.OUTBOUND || 'direct',
  dkimSelector: process.env.DKIM_SELECTOR || 'mirai',
  dkimKeyFile: path.resolve(dataDir, process.env.DKIM_KEY_FILE || 'dkim-private.pem'),
  verifyInbound: process.env.VERIFY_INBOUND !== 'false', // SPF/DKIM/DMARC checks on internet mail

  // Mail apps: IMAP (143/993 in production) and implicit-TLS submission (465 in production)
  imapEnabled: process.env.IMAP_ENABLED !== 'false',
  imapPort: Number(process.env.IMAP_PORT || 1143),
  imapsPort: Number(process.env.IMAPS_PORT || 1993),
  submissionsPort: Number(process.env.SUBMISSIONS_PORT || 1465),
  // Allow password logins over unencrypted connections from the internet (local/private networks are always allowed).
  imapAllowInsecure: process.env.ALLOW_INSECURE_AUTH === 'true',

  tlsSelfSigned: process.env.TLS_SELF_SIGNED === 'true',

  // The rest of the suite: Minami Cloud ("Save to Cloud", attach from Cloud) and Mirai Calendar / Contacts
  // (meeting invitations, address autocomplete). Server-to-server calls are signed with SUITE_SECRET.
  suiteSecret: process.env.SUITE_SECRET || '',
  cloudInternalUrl: (process.env.CLOUD_INTERNAL_URL || 'http://127.0.0.1:4300').replace(/\/$/, ''),
  cloudUrl: (process.env.CLOUD_URL || 'http://localhost:4300').replace(/\/$/, ''),
  calendarInternalUrl: (process.env.CALENDAR_INTERNAL_URL || 'http://127.0.0.1:4500').replace(/\/$/, ''),
  calendarUrl: (process.env.CALENDAR_URL || 'http://localhost:4500').replace(/\/$/, ''),
  contactsUrl: (process.env.CONTACTS_URL || 'http://localhost:4600').replace(/\/$/, ''),

  // Spam filtering
  spamThreshold: Number(process.env.SPAM_THRESHOLD || 5),
  dnsbl: (process.env.DNSBL ?? 'zen.spamhaus.org,bl.spamcop.net').split(',').map((s) => s.trim()).filter(Boolean),
};

if (!config.sessionSecret) {
  console.warn('[mail] SESSION_SECRET not set — using a random one. Run `npm run setup` at the repo root.');
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
}
if (!config.systemPass) {
  config.systemPass = crypto.randomBytes(18).toString('base64url');
  console.warn('[mail] SYSTEM_SMTP_PASS not set — submission port accepts only a random password this run.');
}

for (const d of ['raw', 'attachments', 'uploads', 'outbound']) fs.mkdirSync(path.join(dataDir, d), { recursive: true });

export function dkimKey() {
  try { return fs.readFileSync(config.dkimKeyFile, 'utf8'); } catch { return null; }
}
