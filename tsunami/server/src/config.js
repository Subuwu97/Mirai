import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });

const port = Number(process.env.PORT || 4100);
const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, '');
const accountsUrl = (process.env.ACCOUNTS_URL || 'http://localhost:4000').replace(/\/$/, '');
const rtmpPort = Number(process.env.RTMP_PORT || 1935);

export const config = {
  port,
  host: process.env.HOST || '0.0.0.0',
  publicUrl,
  // Accounts (SSO) server: public URL for browser redirects, internal URL for server-to-server calls.
  accountsUrl,
  accountsInternalUrl: (process.env.ACCOUNTS_INTERNAL_URL || accountsUrl).replace(/\/$/, ''),
  clientId: process.env.CLIENT_ID || 'tsunami',
  clientSecret: process.env.CLIENT_SECRET || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  trustProxy: process.env.TRUST_PROXY === 'true',
  dataDir: path.resolve(ROOT, process.env.DATA_DIR || 'data'),
  webDist: path.resolve(ROOT, process.env.WEB_DIST || '../web/dist'),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 8192),
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe',
  videoEncoder: process.env.VIDEO_ENCODER || 'auto', // auto = fastest working GPU (NVENC, Quick Sync, AMF/VAAPI, VideoToolbox), else CPU
  transcodeConcurrency: Number(process.env.TRANSCODE_CONCURRENCY || 1),
  maxRendition: Number(process.env.MAX_RENDITION || 2160), // up to 4K; lower it on slow CPUs
  shortsMaxSeconds: Number(process.env.SHORTS_MAX_SECONDS || 180),
  // Music recognition ("Music in this video"): AcoustID (free key at acoustid.org/new-application) and/or AudD (audd.io).
  acoustidKey: process.env.ACOUSTID_KEY || '',
  auddToken: process.env.AUDD_API_TOKEN || '',
  acoustidUrl: process.env.ACOUSTID_URL || 'https://api.acoustid.org/v2/lookup', // or your own AcoustID server
  auddUrl: process.env.AUDD_URL || 'https://api.audd.io/',
  auddMaxSamples: Number(process.env.AUDD_MAX_SAMPLES || 8), // clips checked per video (each AudD lookup is billed)
  musicRecognition: process.env.MUSIC_RECOGNITION !== 'off',
  rtmpPort,
  rtmpPublicUrl: process.env.RTMP_PUBLIC_URL || `rtmp://${new URL(publicUrl).hostname}:${rtmpPort}/live`,
  liveEnabled: process.env.LIVE_ENABLED !== 'false',
  liveRecord: process.env.LIVE_RECORD !== 'false',
  liveTranscode: process.env.LIVE_TRANSCODE === 'true', // re-encode instead of copying (for non-H.264 sources)
  // Minami Cloud: "Pick from Cloud" on the upload screen (server-to-server, signed with SUITE_SECRET).
  suiteSecret: process.env.SUITE_SECRET || '',
  cloudInternalUrl: (process.env.CLOUD_INTERNAL_URL || 'http://127.0.0.1:4300').replace(/\/$/, ''),
  cloudUrl: (process.env.CLOUD_URL || 'http://localhost:4300').replace(/\/$/, ''),
};

if (!config.sessionSecret) {
  console.warn('[tsunami] SESSION_SECRET not set — using a random one (everyone is signed out on restart). Run `npm run setup` at the repo root.');
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
}
if (!config.clientSecret) console.warn('[tsunami] CLIENT_SECRET not set — sign-in will fail until the app is registered with the accounts server.');

export const MEDIA_DIR = path.join(config.dataDir, 'media');
for (const d of ['videos', 'live', 'channels', 'tmp', 'recordings']) fs.mkdirSync(path.join(MEDIA_DIR, d), { recursive: true });

export const CATEGORIES = [
  'Anime', 'Music', 'Gaming', 'Film & Animation', 'Entertainment', 'Education', 'Science & Technology', 'Comedy',
  'Howto & Style', 'People & Blogs', 'News & Politics', 'Sports', 'Travel & Events', 'Autos & Vehicles', 'Pets & Animals',
];
