import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const port = Number(process.env.PORT || 4500);
const contactsPort = Number(process.env.CONTACTS_PORT || 4600);
const accountsUrl = (process.env.ACCOUNTS_URL || 'http://localhost:4000').replace(/\/$/, '');
const dataDir = path.resolve(ROOT, process.env.DATA_DIR || 'data');

export const config = {
  host: process.env.HOST || '0.0.0.0',
  brand: process.env.BRAND_NAME || 'Mirai',
  accountsUrl,
  accountsInternalUrl: (process.env.ACCOUNTS_INTERNAL_URL || accountsUrl).replace(/\/$/, ''),
  sessionSecret: process.env.SESSION_SECRET || '',
  suiteSecret: process.env.SUITE_SECRET || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  dataDir,
  // Mail sends meeting invitations for Calendar (server-to-server, SUITE_SECRET).
  mailInternalUrl: (process.env.MAIL_INTERNAL_URL || 'http://127.0.0.1:4200').replace(/\/$/, ''),
  mailUrl: (process.env.MAIL_URL || 'http://localhost:4200').replace(/\/$/, ''),
  defaultTimezone: process.env.DEFAULT_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  davAllowInsecure: process.env.ALLOW_INSECURE_AUTH === 'true',

  calendar: {
    port,
    publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    clientId: process.env.CLIENT_ID || 'calendar',
    clientSecret: process.env.CLIENT_SECRET || '',
    webDist: path.resolve(ROOT, process.env.WEB_DIST || '../web/dist'),
    cookie: 'mcal_session',
  },
  contacts: {
    port: contactsPort,
    publicUrl: (process.env.CONTACTS_URL || `http://localhost:${contactsPort}`).replace(/\/$/, ''),
    clientId: process.env.CONTACTS_CLIENT_ID || 'contacts',
    clientSecret: process.env.CONTACTS_CLIENT_SECRET || '',
    webDist: path.resolve(ROOT, process.env.CONTACTS_WEB_DIST || '../../contacts/web/dist'),
    cookie: 'mcon_session',
  },
};

if (!config.sessionSecret) {
  console.warn('[calendar] SESSION_SECRET not set — using a random one. Run `npm run setup` at the repo root.');
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
}
fs.mkdirSync(dataDir, { recursive: true });
