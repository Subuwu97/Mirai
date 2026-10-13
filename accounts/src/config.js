import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const port = Number(process.env.PORT || 4000);

export const config = {
  port,
  host: process.env.HOST || '0.0.0.0',
  // Public URL of this server. Must match what browsers and apps use to reach it.
  issuer: (process.env.ISSUER || `http://localhost:${port}`).replace(/\/$/, ''),
  brand: process.env.BRAND_NAME || 'Mirai',
  // Japanese name shown beside the wordmark (未来 = "future"). Set BRAND_KANJI= to hide it.
  brandKanji: process.env.BRAND_KANJI ?? ((process.env.BRAND_NAME || 'Mirai') === 'Mirai' ? '未来' : ''),
  // Accounts get an address like "name@<domain>", the way Google accounts get a Gmail address.
  emailDomain: process.env.EMAIL_DOMAIN || 'mirai.net',
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || 'data'),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  // HTTPS on the home network (set by setup): see lan-https.js.
  httpsPort: Number(process.env.HTTPS_PORT || 0),
  tlsCert: process.env.TLS_CERT || '',
  tlsKey: process.env.TLS_KEY || '',
  lanCaCert: process.env.LAN_CA_CERT || '',
  trustProxy: process.env.TRUST_PROXY === 'true',
  sessionDays: Number(process.env.SESSION_DAYS || 30),
  allowSignup: process.env.ALLOW_SIGNUP !== 'false',
  // Outgoing mail for recovery codes and security alerts, e.g. smtp://user:pass@localhost:2587
  smtpUrl: process.env.SMTP_URL || '',
  // Sender address; the display name is BRAND_NAME (kept separate because names like "Mirai" need quoting).
  // Text messages for 2-Step Verification and recovery: "twilio", "webhook", "log" (prints codes), or "" (off)
  smsProvider: process.env.SMS_PROVIDER || '',
  smsDefaultCountry: process.env.SMS_DEFAULT_COUNTRY_CODE || '+1',
  twilio: { sid: process.env.TWILIO_ACCOUNT_SID || '', token: process.env.TWILIO_AUTH_TOKEN || '', from: process.env.TWILIO_FROM || '' },
  smsWebhookUrl: process.env.SMS_WEBHOOK_URL || '',
  smsWebhookToken: process.env.SMS_WEBHOOK_TOKEN || '',
  // Mail apps (IMAP/SMTP) may use the account password only while 2-Step Verification is off.
  allowAccountPasswordForApps: process.env.ALLOW_ACCOUNT_PASSWORD_FOR_APPS !== 'false',
  smtpFrom: process.env.SMTP_FROM_ADDRESS || `noreply@${process.env.EMAIL_DOMAIN || 'mirai.net'}`,
};

fs.mkdirSync(path.join(config.dataDir, 'avatars'), { recursive: true });
