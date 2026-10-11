import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const port = Number(process.env.PORT || 4300);
const photosPort = Number(process.env.PHOTOS_PORT || 4400);
const accountsUrl = (process.env.ACCOUNTS_URL || 'http://localhost:4000').replace(/\/$/, '');
const dataDir = path.resolve(ROOT, process.env.DATA_DIR || 'data');

export const config = {
  host: process.env.HOST || '0.0.0.0',
  brand: process.env.BRAND_NAME || 'Mirai',
  // The file store keeps the Minami name; everything else in the suite is branded Mirai.
  cloudName: process.env.CLOUD_NAME || 'Minami Cloud',
  accountsUrl,
  accountsInternalUrl: (process.env.ACCOUNTS_INTERNAL_URL || accountsUrl).replace(/\/$/, ''),
  sessionSecret: process.env.SESSION_SECRET || '',
  // Shared by the suite's servers for server-to-server calls (Mail "Save to Cloud", Tsunami "Pick from Cloud").
  suiteSecret: process.env.SUITE_SECRET || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  dataDir,

  // Two web apps from one process: Minami Cloud and Mirai Photos (same storage, separate sign-in clients).
  cloud: {
    port,
    publicUrl: (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    clientId: process.env.CLIENT_ID || 'cloud',
    clientSecret: process.env.CLIENT_SECRET || '',
    webDist: path.resolve(ROOT, process.env.WEB_DIST || '../web/dist'),
    cookie: 'mc_session',
  },
  photos: {
    port: photosPort,
    publicUrl: (process.env.PHOTOS_URL || `http://localhost:${photosPort}`).replace(/\/$/, ''),
    clientId: process.env.PHOTOS_CLIENT_ID || 'photos',
    clientSecret: process.env.PHOTOS_CLIENT_SECRET || '',
    webDist: path.resolve(ROOT, process.env.PHOTOS_WEB_DIST || '../../photos/web/dist'),
    cookie: 'mp_session',
    enabled: process.env.PHOTOS_ENABLED !== 'false',
  },

  quotaBytes: Number(process.env.QUOTA_GB || 15) * 1024 ** 3,
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB || 10240) * 1024 ** 2,
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe',
  thumbConcurrency: Number(process.env.THUMB_CONCURRENCY || 2),
  // WebDAV password logins over plain HTTP are only accepted from local/private/Tailscale networks unless this is true.
  davAllowInsecure: process.env.ALLOW_INSECURE_AUTH === 'true',
  trashDays: Number(process.env.TRASH_DAYS || 30),
  // Photos: offline reverse geocoding of GPS tags into city / country.
  geocode: process.env.GEOCODE !== 'false',
};

if (!config.sessionSecret) {
  console.warn('[cloud] SESSION_SECRET not set — using a random one. Run `npm run setup` at the repo root.');
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
}
if (!config.suiteSecret) console.warn('[cloud] SUITE_SECRET not set — Mail and Tsunami cannot reach Cloud until setup is re-run.');

for (const d of ['blobs', 'thumbs', 'tmp', 'faces']) fs.mkdirSync(path.join(dataDir, d), { recursive: true });
