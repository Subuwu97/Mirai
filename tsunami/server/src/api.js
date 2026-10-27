import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, MEDIA_DIR, CATEGORIES } from './config.js';
import { db, now, newId, newStreamKey } from './db.js';
import { requireUser, requireActiveChannel, isStaff, roleOf, ageBlock, refreshProfile } from './auth.js';
import { enqueue, videoDir, saveCustomThumb, saveImage, queueState, subtitlePath, hasOriginal, probe, extractSubtitles } from './media.js';
import { makeBlurThumb } from './nsfw.js';
import { setting } from './settings.js';
import { chaptersFromDescription, validChapters } from '../../../shared/chapters.js';
import { queueRecognition, recognitionEnabled } from './music.js';
import { videoChanged, channelChanged, watchStats } from './stats.js';
import { announceVideo, commentPosted, commentHearted } from './notify.js';
import { addWatcher, broadcast, viewerCount, liveDir } from './live.js';
import { cloudEnabled, cloudJson, downloadTo, CloudError } from './cloud.js';

export const api = express.Router();

// ---------------------------------------------------------------- helpers

const VIDEO_SELECT = `SELECT v.*, c.handle AS ch_handle, c.name AS ch_name, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS ch_avatar, c.user_id AS ch_user
  FROM videos v JOIN channels c ON c.id = v.channel_id JOIN users u ON u.id = c.user_id`;
// Listed everywhere: ready, public, and not on a channel an admin has suspended.
export const PUBLIC = `v.status = 'ready' AND v.visibility = 'public' AND v.channel_id NOT IN (SELECT id FROM channels WHERE status = 'suspended')`;

// Age-restricted (18+) videos are left out of every list for viewers who aren't verified 18+ (signed out, no birthday
// in Mirai Account, or under 18): Home, Shorts, search, related, subscriptions and channel pages.
export const listable = (req) => (ageBlock(req.user) ? `${PUBLIC} AND v.age_restricted = 0 AND v.nsfw_pending = 0` : PUBLIC);
/** Can this viewer watch this age-restricted video? Its owner and staff always can. */
// A new upload still waiting for its 18+ check (nsfw_pending) counts as restricted until the check has run.
const ageOk = (req, v) => !(v?.age_restricted || v?.nsfw_pending) || !ageBlock(req.user) || isOwner(req, v);

const channelBrief = (r) => ({ id: r.channel_id, handle: r.ch_handle, name: r.ch_name, avatar: r.ch_avatar });
export const blurThumb = (v) => `/media/videos/${v.id}/thumb-blur.jpg?v=${v.age_at || 0}`;

/** A video in a list. ok = false: the viewer can't watch it if it's age-restricted, so the thumbnail is blurred. */
export function card(v, ok = true) {
  return {
    id: v.id, title: v.title, thumb: v.age_restricted && !ok ? blurThumb(v) : v.thumb, duration: v.duration, views: v.views, age_restricted: !!v.age_restricted,
    published_at: v.published_at || v.created_at, is_short: !!v.is_short, was_live: !!v.live_stream_id,
    status: v.status, visibility: v.visibility, members_only: v.visibility === 'members', channel: channelBrief(v),
  };
}

const LIVE_SELECT = `SELECT s.*, c.handle AS ch_handle, c.name AS ch_name, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS ch_avatar, c.user_id AS ch_user
  FROM live_streams s JOIN channels c ON c.id = s.channel_id JOIN users u ON u.id = c.user_id`;

// Unlisted and private streams (set when SoraLab starts one) stay out of every list; private ones only play for the owner and staff.
const LISTED = `s.visibility = 'public'`;
/** Can this viewer open the live stream? */
export const canWatchLive = (req, s) => s.visibility !== 'private' || (req.user && (s.ch_user === req.user.id || isStaff(req.user)));
/** Members-only chat: the stream's own setting, else the channel's. */
const membersChat = (s, ch) => (s.members_chat == null ? !!ch.members_chat : !!s.members_chat);

function liveCard(s) {
  const thumbFile = path.join(liveDir(s.id), 'thumb.jpg');
  return {
    id: s.id, title: s.title, description: s.description, category: s.category, status: s.status, started_at: s.started_at,
    ended_at: s.ended_at, viewers: viewerCount(s.id), peak_viewers: s.peak_viewers, vod_video_id: s.vod_video_id,
    thumb: s.status === 'live' && fs.existsSync(thumbFile) ? `/media/live/${s.id}/thumb.jpg?t=${Math.floor(now() / 20000)}` : null,
    hls: s.status === 'live' ? `/media/live/${s.id}/index.m3u8` : null,
    channel: channelBrief(s),
  };
}

function paging(req, def = 24) {
  const limit = Math.min(60, Math.max(1, Number(req.query.limit) || def));
  const page = Math.max(0, Number(req.query.page) || 0);
  return { limit, offset: page * limit, page };
}
const pageOut = (items, p) => ({ items, next: items.length === p.limit ? p.page + 1 : null });

export const getVideo = (id) => db.prepare(`${VIDEO_SELECT} WHERE v.id = ?`).get(id);
// Owners manage a video from any of their channels (their own or a brand channel they were given).
const isOwner = (req, v) => !!(req.user && v && v.ch_user === req.user.id);
// Every list shows how far a signed-in viewer got (the red bar on thumbnails); signed-out viewers' progress is kept
// in their browser instead.
const historyOf = db.prepare('SELECT progress FROM history WHERE user_id = ? AND video_id = ?');
const cardOf = (req) => (v) => {
  const c = card(v, !ageBlock(req.user) || isOwner(req, v));
  const h = req.user && historyOf.get(req.user.id, v.id);
  if (h?.progress > 5) c.resume_at = h.progress;
  return c;
};

/** Membership level (tier position) the user has on a channel, or 0. */
export function memberLevel(userId, channelId) {
  if (!userId) return 0;
  return db.prepare('SELECT t.position FROM memberships m JOIN membership_tiers t ON t.id = m.tier_id WHERE m.user_id = ? AND m.channel_id = ?').get(userId, channelId)?.position || 0;
}
function channelSuspended(channelId) { return db.prepare(`SELECT 1 FROM channels WHERE id = ? AND status = 'suspended'`).get(channelId); }

/** true, false, or 'members' (a members-only video the viewer hasn't joined for). Age-restricted videos: false unless verified 18+. */
export function canView(req, v) {
  if (!v) return false;
  if (isOwner(req, v) || isStaff(req.user)) return true;
  if (v.status !== 'ready' || v.visibility === 'private' || channelSuspended(v.channel_id)) return false;
  if (!ageOk(req, v)) return false;
  if (v.visibility === 'members') return memberLevel(req.user?.id, v.channel_id) >= (v.members_tier || 1) ? true : 'members';
  return true;
}

function subscriberCount(channelId) {
  return db.prepare('SELECT COUNT(*) n FROM subscriptions WHERE channel_id = ?').get(channelId).n;
}

const clean = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);

function score(v) {
  const hours = (now() - (v.published_at || v.created_at)) / 3600e3;
  return (v.views + v.likes * 8 + v.comment_count * 4 + 3) / Math.pow(hours + 2, 1.35);
}

// ---------------------------------------------------------------- session / config

api.get('/config', (req, res) => {
  res.json({ accountsUrl: config.accountsUrl, categories: CATEGORIES, liveEnabled: config.liveEnabled, shortsMaxSeconds: config.shortsMaxSeconds, cloud: cloudEnabled() ? { url: config.cloudUrl, name: 'Minami Cloud' } : null, musicRecognition: recognitionEnabled() });
});

api.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  const c = req.channel;
  const mine = db.prepare('SELECT * FROM channels WHERE user_id = ? ORDER BY is_primary DESC, created_at').all(req.user.id);
  res.json({
    user: { id: req.user.id, name: req.user.name, email: req.user.email, picture: req.user.picture, is_admin: !!req.user.is_admin,
      role: roleOf(req.user), is_staff: isStaff(req.user), age_block: ageBlock(req.user), has_birthday: !!req.user.birthdate },
    channel: c && { id: c.id, handle: c.handle, name: c.name, avatar: c.avatar || (c.is_primary ? req.user.picture : null), status: c.status, status_reason: c.status_reason, is_primary: !!c.is_primary },
    channels: mine.map((x) => ({ id: x.id, handle: x.handle, name: x.name, avatar: x.avatar || (x.is_primary ? req.user.picture : null), is_primary: !!x.is_primary, status: x.status })),
  });
});

/** After adding a birthday in Mirai Account: sync it now instead of waiting for the next 15-minute sync. */
api.post('/me/age-check', requireUser, async (req, res) => {
  const u = await refreshProfile(req.user).catch(() => req.user);
  res.json({ age_block: ageBlock(u), has_birthday: !!u.birthdate });
});

// ---------------------------------------------------------------- feeds

api.get('/feed', (req, res) => {
  const p = paging(req);
  const cat = typeof req.query.category === 'string' && CATEGORIES.includes(req.query.category) ? req.query.category : null;
  const sort = req.query.sort === 'new' ? 'new' : 'trending';
  const rows = db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND v.is_short = 0 ${cat ? 'AND v.category = @cat' : ''}
    ORDER BY v.published_at DESC LIMIT 600`).all({ cat });
  if (sort === 'trending') rows.sort((a, b) => score(b) - score(a));
  const items = rows.slice(p.offset, p.offset + p.limit).map(cardOf(req));
  const live = p.page === 0 && !cat ? db.prepare(`${LIVE_SELECT} WHERE s.status = 'live' AND ${LISTED} ORDER BY s.started_at DESC LIMIT 8`).all().map(liveCard) : [];
  const shorts = p.page === 0 && !cat
    ? db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND v.is_short = 1 ORDER BY v.published_at DESC LIMIT 60`).all().sort((a, b) => score(b) - score(a)).slice(0, 12).map(cardOf(req))
    : [];
  res.json({ ...pageOut(items, p), live, shorts });
});

api.get('/feed/chips', (req, res) => {
  const cats = db.prepare(`SELECT v.category, COUNT(*) n FROM videos v WHERE ${PUBLIC} AND v.is_short = 0 GROUP BY v.category ORDER BY n DESC`).all();
  res.json(cats.map((c) => c.category));
});

api.get('/feed/subscriptions', requireUser, (req, res) => {
  const p = paging(req);
  const items = db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND v.channel_id IN (SELECT channel_id FROM subscriptions WHERE user_id = ?)
    ORDER BY v.published_at DESC LIMIT ? OFFSET ?`).all(req.user.id, p.limit, p.offset).map(cardOf(req));
  const live = p.page === 0 ? db.prepare(`${LIVE_SELECT} WHERE s.status = 'live' AND ${LISTED} AND s.channel_id IN (SELECT channel_id FROM subscriptions WHERE user_id = ?)`).all(req.user.id).map(liveCard) : [];
  res.json({ ...pageOut(items, p), live });
});

api.get('/shorts', (req, res) => {
  const p = paging(req, 10);
  const seed = Number(req.query.seed) || 1;
  const rows = db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND v.is_short = 1 ORDER BY v.published_at DESC LIMIT 500`).all();
  // stable shuffle weighted by score, so paging doesn't repeat
  const ranked = rows.map((v) => ({ v, k: score(v) * (0.5 + (parseInt(crypto.createHash('md5').update(v.id + seed).digest('hex').slice(0, 6), 16) / 0xffffff)) }))
    .sort((a, b) => b.k - a.k).map((x) => x.v);
  let list = ranked;
  if (req.query.first && p.page === 0) {
    const first = getVideo(String(req.query.first));
    if (first && canView(req, first) && first.is_short) list = [first, ...ranked.filter((v) => v.id !== first.id)];
  }
  const items = list.slice(p.offset, p.offset + p.limit).map((v) => videoDetail(req, v));
  res.json(pageOut(items, p));
});

api.get('/search', (req, res) => {
  const p = paging(req, 20);
  const qs = clean(req.query.q, 100);
  if (!qs) return res.json({ items: [], channels: [], next: null });
  const terms = qs.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const where = terms.map((_, i) => `(lower(v.title) LIKE @t${i} OR lower(v.description) LIKE @t${i} OR lower(c.name) LIKE @t${i} OR lower(c.handle) LIKE @t${i})`).join(' AND ');
  const params = Object.fromEntries(terms.map((t, i) => [`t${i}`, `%${t.replace(/[%_]/g, '')}%`]));
  const rows = db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND ${where} LIMIT 300`).all(params);
  const rel = (v) => terms.reduce((s, t) => s + (v.title.toLowerCase().includes(t) ? 3 : 0) + (v.ch_name.toLowerCase().includes(t) ? 1 : 0), 0) + Math.log10(v.views + 1);
  rows.sort((a, b) => rel(b) - rel(a));
  const channels = p.page === 0 ? db.prepare(`SELECT c.*, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS av FROM channels c JOIN users u ON u.id = c.user_id
    WHERE lower(c.name) LIKE @t0 OR lower(c.handle) LIKE @t0 LIMIT 3`).all(params).map((c) => ({
    id: c.id, handle: c.handle, name: c.name, avatar: c.av, description: c.description, subscribers: subscriberCount(c.id),
    videos: db.prepare(`SELECT COUNT(*) n FROM videos v WHERE v.channel_id = ? AND ${listable(req)}`).get(c.id).n,
    subscribed: !!(req.user && db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND channel_id = ?').get(req.user.id, c.id)),
  })) : [];
  res.json({ ...pageOut(rows.slice(p.offset, p.offset + p.limit).map((v) => ({ ...cardOf(req)(v), description: v.description.slice(0, 200) })), p), channels });
});

// ---------------------------------------------------------------- videos

/** "Enhanced bitrate" copies the viewer may pick (never in master.m3u8, so automatic quality ignores them). */
export const enhancedAllowed = (user) => setting('enhanced_enabled') && (!setting('enhanced_signed_in') || !!user);
function enhancedOut(req, v) {
  if (v.status !== 'ready' || !v.enhanced || !enhancedAllowed(req.user)) return [];
  try { return JSON.parse(v.enhanced).map((p) => ({ height: p, label: `${p}p Enhanced bitrate`, url: `/media/videos/${v.id}/hls/e${p}/index.m3u8` })); } catch { return []; }
}
/** The 18+ restriction as the creator and staff see it (viewers only get age_restricted). */
const ageOut = (v) => ({ restricted: !!v.age_restricted, source: v.age_source, note: v.age_note, at: v.age_at, review: v.age_review,
  review_note: v.age_review_note, scanned_at: v.nsfw_scanned_at, score: v.nsfw_score });
const parseJson = (x) => { try { return x ? JSON.parse(x) : null; } catch { return null; } };
/** Chapters the creator set in Studio, or else the ones in the description (YouTube's rules); null if neither. */
export const chaptersOf = (v) => (v.chapters && validChapters(parseJson(v.chapters), v.duration)) || chaptersFromDescription(v.description, v.duration);
/** Seek-bar preview sprites: sheet URLs are `${base}sb_001.jpg` …, frame i is at i × interval seconds. */
function storyboardOut(v) {
  const sb = v.status === 'ready' && parseJson(v.storyboard);
  return sb ? { ...sb, base: `/media/videos/${v.id}/storyboard/`, vtt: `/media/videos/${v.id}/storyboard/storyboard.vtt` } : null;
}

function videoDetail(req, v) {
  const uid = req.user?.id;
  const staffView = isOwner(req, v) || isStaff(req.user);
  const rating = uid ? db.prepare('SELECT value FROM video_ratings WHERE user_id = ? AND video_id = ?').get(uid, v.id)?.value || 0 : 0;
  const hist = uid ? db.prepare('SELECT progress FROM history WHERE user_id = ? AND video_id = ?').get(uid, v.id) : null;
  const wl = uid ? db.prepare(`SELECT 1 FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id WHERE p.user_id = ? AND p.kind = 'watch_later' AND i.video_id = ?`).get(uid, v.id) : null;
  return {
    ...card(v),
    description: v.description, category: v.category, likes: v.likes, comment_count: v.comment_count,
    width: v.width, height: v.height, progress: v.progress, error: isOwner(req, v) ? v.error : undefined,
    hls: v.status === 'ready' ? `/media/videos/${v.id}/hls/master.m3u8` : null,
    enhanced: enhancedOut(req, v),
    chapters: chaptersOf(v),
    custom_chapters: staffView ? parseJson(v.chapters) : undefined,
    chapters_source: staffView ? (v.chapters ? 'creator' : chaptersFromDescription(v.description, v.duration) ? 'description' : null) : undefined,
    storyboard: storyboardOut(v),
    embeddable: !v.age_restricted, // age-restricted videos are never embeddable (their media needs a verified session)
    age: staffView ? ageOut(v) : undefined,
    picture_subs: staffView ? parseJson(v.picture_subs) : undefined,
    live_stream_id: v.live_stream_id,
    is_owner: isOwner(req, v),
    removed_reason: v.status === 'removed' ? v.removed_reason || 'Removed by an admin' : undefined,
    members_tier: v.visibility === 'members' ? v.members_tier || 1 : undefined,
    channel: {
      ...channelBrief(v), subscribers: subscriberCount(v.channel_id), verified: !!db.prepare('SELECT verified FROM channels WHERE id = ?').get(v.channel_id)?.verified,
      subscribed: !!(uid && db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND channel_id = ?').get(uid, v.channel_id)),
      memberships: db.prepare('SELECT COUNT(*) n FROM membership_tiers WHERE channel_id = ? AND active = 1').get(v.channel_id).n > 0,
      member_level: memberLevel(uid, v.channel_id),
      members: db.prepare('SELECT COUNT(*) n FROM memberships WHERE channel_id = ?').get(v.channel_id).n,
    },
    subtitles: db.prepare('SELECT id, lang, label, source, is_default, forced FROM video_subtitles WHERE video_id = ? ORDER BY is_default DESC, lang').all(v.id)
      .map(({ is_default: d, forced, ...t }) => ({ ...t, default: !!d, forced: !!forced, url: `/media/videos/${v.id}/subs/${t.id}.vtt` })),
    music: db.prepare('SELECT title, artist, album, year, source, at_seconds FROM video_music WHERE video_id = ? ORDER BY position').all(v.id),
    me: { signed_in: !!uid, rating, watch_later: !!wl, resume_at: hist?.progress || 0, is_admin: !!req.user?.is_admin, is_staff: isStaff(req.user) },
  };
}

api.get('/videos/:id', (req, res) => {
  const v = getVideo(req.params.id);
  const ok = canView(req, v);
  if (ok === 'members') {
    // Members-only: show what it is and how to join, not the video itself.
    return res.status(403).json({ error: 'members_only', video: { ...card(v), description: v.description.slice(0, 300) },
      channel: { ...channelBrief(v), id: v.channel_id }, tier: v.members_tier || 1 });
  }
  if (!ok && v && (v.age_restricted || v.nsfw_pending) && v.status === 'ready' && v.visibility !== 'private' && !channelSuspended(v.channel_id)) {
    // 18+: what it is (blurred thumbnail) and why it can't be watched — signed out, no birthday, or under 18.
    return res.status(403).json({ error: 'age_restricted', reason: ageBlock(req.user), accountsUrl: config.accountsUrl,
      video: { ...card(v, false), description: '' }, channel: { ...channelBrief(v), id: v.channel_id } });
  }
  if (!ok) return res.status(404).json({ error: 'not_found' });
  res.json(videoDetail(req, v));
});

/** Live likes, views, comment and subscriber counts for everyone on the watch page (SSE). */
api.get('/videos/:id/live-stats', (req, res) => {
  const v = getVideo(req.params.id);
  if (canView(req, v) !== true) return res.status(404).end();
  watchStats(v.id, v.channel_id, req, res);
});

api.get('/videos/:id/related', (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).json({ error: 'not_found' });
  const rows = db.prepare(`${VIDEO_SELECT} WHERE ${listable(req)} AND v.id != ? AND v.is_short = 0 ORDER BY v.published_at DESC LIMIT 400`).all(v.id);
  const words = new Set(v.title.toLowerCase().split(/\W+/).filter((w) => w.length > 3));
  const rel = (r) => (r.channel_id === v.channel_id ? 3 : 0) + (r.category === v.category ? 2 : 0)
    + r.title.toLowerCase().split(/\W+/).filter((w) => words.has(w)).length * 1.5 + Math.log10(score(r) * 100 + 1);
  rows.sort((a, b) => rel(b) - rel(a));
  res.json(rows.slice(0, 24).map(cardOf(req)));
});

api.post('/videos/:id/view', (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).end();
  const viewer = req.user ? `u${req.user.id}` : 'a' + crypto.createHash('sha1').update(`${req.ip}|${req.get('user-agent')}`).digest('hex').slice(0, 16);
  const info = db.prepare('INSERT OR IGNORE INTO view_log (video_id, viewer, at) VALUES (?,?,?)').run(v.id, viewer, now());
  if (info.changes) { db.prepare('UPDATE videos SET views = views + 1 WHERE id = ?').run(v.id); videoChanged(v.id); }
  res.json({ views: v.views + info.changes });
});

api.post('/videos/:id/progress', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).end();
  const t = Math.max(0, Number(req.body.t) || 0);
  db.prepare(`INSERT INTO history (user_id, video_id, progress, watched_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id, video_id) DO UPDATE SET progress = excluded.progress, watched_at = excluded.watched_at`).run(req.user.id, v.id, t, now());
  res.json({ ok: true });
});

api.post('/videos/:id/rate', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).end();
  const value = [1, -1, 0].includes(Number(req.body.value)) ? Number(req.body.value) : 0;
  const tx = db.transaction(() => {
    if (value === 0) db.prepare('DELETE FROM video_ratings WHERE user_id = ? AND video_id = ?').run(req.user.id, v.id);
    else db.prepare(`INSERT INTO video_ratings (user_id, video_id, value, at) VALUES (?,?,?,?)
      ON CONFLICT(user_id, video_id) DO UPDATE SET value = excluded.value, at = excluded.at`).run(req.user.id, v.id, value, now());
    db.prepare(`UPDATE videos SET likes = (SELECT COUNT(*) FROM video_ratings WHERE video_id = @id AND value = 1),
      dislikes = (SELECT COUNT(*) FROM video_ratings WHERE video_id = @id AND value = -1) WHERE id = @id`).run({ id: v.id });
  });
  tx();
  videoChanged(v.id);
  const after = getVideo(v.id);
  res.json({ rating: value, likes: after.likes, dislikes: after.dislikes });
});

// ---- upload
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      req.videoId ||= newId();
      const d = videoDir(req.videoId);
      fs.mkdirSync(d, { recursive: true });
      cb(null, d);
    },
    filename: (req, file, cb) => cb(null, 'source' + (path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.mp4')),
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 },
  // Video files, and music (audio files become a video of the cover art or a waveform).
  fileFilter: (req, file, cb) => cb(null, /^(video|audio)\//.test(file.mimetype) || /\.(mkv|mov|mp4|webm|avi|flv|m4v|ts|wmv|mp3|m4a|flac|wav|ogg|opus|aac)$/i.test(file.originalname)),
});

api.post('/videos', requireUser, requireActiveChannel, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file', message: 'Choose a video file to upload.' });
  const b = req.body;
  const title = clean(b.title, 100) || path.parse(req.file.originalname).name.slice(0, 100);
  const shortMode = b.short === 'yes' ? 1 : b.short === 'no' ? 0 : -1;
  db.prepare(`INSERT INTO videos (id, channel_id, title, description, category, visibility, is_short, status, source, created_at)
    VALUES (?,?,?,?,?,?,?, 'processing', ?, ?)`).run(req.videoId, req.channel.id, title, clean(b.description, 5000),
    CATEGORIES.includes(b.category) ? b.category : 'Entertainment', ['public', 'unlisted', 'private'].includes(b.visibility) ? b.visibility : 'public',
    shortMode, req.file.filename, now());
  enqueue(req.videoId);
  res.status(201).json({ id: req.videoId, status: 'processing' });
});

// ---- import from Minami Cloud

api.get('/cloud/folders/:id', requireUser, async (req, res) => {
  try {
    const r = await cloudJson(req.user, `/folders/${encodeURIComponent(req.params.id)}`);
    res.json({ ...r, items: r.items.filter((f) => f.folder || f.kind === 'video' || f.kind === 'audio') });
  }
  catch (e) { res.status(e.status || 500).json({ error: 'cloud', message: e.message }); }
});

/** POST /api/videos/from-cloud { file_id } — copies a video from Minami Cloud and starts processing it, like an upload. */
api.post('/videos/from-cloud', requireUser, requireActiveChannel, async (req, res) => {
  const id = newId();
  try {
    const meta = await cloudJson(req.user, `/files/${encodeURIComponent(String(req.body.file_id || ''))}`);
    if (meta.folder || !/^(video|audio)\//.test(meta.mime || '')) return res.status(400).json({ error: 'not_video', message: 'Choose a video or music file.' });
    if (meta.size > config.maxUploadMb * 1024 * 1024) return res.status(413).json({ error: 'too_large', message: `File is larger than ${config.maxUploadMb} MB.` });
    const dir = videoDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const source = 'source' + (path.extname(meta.name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.mp4');
    await downloadTo(req.user, meta.id, path.join(dir, source), config.maxUploadMb * 1024 * 1024);
    const title = clean(req.body.title, 100) || path.parse(meta.name).name.slice(0, 100);
    db.prepare(`INSERT INTO videos (id, channel_id, title, description, category, visibility, is_short, status, source, created_at)
      VALUES (?,?,?,?,?,?,?, 'processing', ?, ?)`).run(id, req.channel.id, title, '', 'Entertainment', 'private', -1, source, now());
    enqueue(id);
    res.status(201).json({ id, status: 'processing', title, size: meta.size, name: meta.name });
  } catch (e) {
    fs.rm(videoDir(id), { recursive: true, force: true }, () => {});
    res.status(e.status || 500).json({ error: 'cloud', message: e.message });
  }
});

/** Studio: identify the music again (keeps songs the creator typed in; replaces earlier recognized ones). */
api.post('/videos/:id/recognize-music', requireUser, async (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  if (!recognitionEnabled()) return res.status(400).json({ error: 'not_configured', message: 'Music recognition isn’t set up on this server (ACOUSTID_KEY / AUDD_API_TOKEN).' });
  if (v.status !== 'ready') return res.status(400).json({ error: 'not_ready', message: 'Wait until the video has finished processing.' });
  await queueRecognition(v.id, { force: true });
  res.json({ music: db.prepare('SELECT title, artist, album, year, source, at_seconds FROM video_music WHERE video_id = ? ORDER BY position').all(v.id) });
});

api.get('/videos/:id/status', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  res.json({ status: v.status, progress: v.progress, error: v.error, thumb: v.thumb, title: v.title, category: v.category, queue: queueState() });
});

api.patch('/videos/:id', requireUser, async (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  const b = req.body;
  const vis = ['public', 'unlisted', 'private', 'members'].includes(b.visibility) ? b.visibility : v.visibility;
  if (vis === 'members' && !db.prepare('SELECT 1 FROM membership_tiers WHERE channel_id = ? AND active = 1').get(v.channel_id)) {
    return res.status(400).json({ error: 'no_tiers', message: 'Set up memberships first (Studio → Memberships).' });
  }
  db.prepare('UPDATE videos SET title = ?, description = ?, category = ?, visibility = ?, is_short = ?, members_tier = ? WHERE id = ?').run(
    clean(b.title, 100) || v.title, b.description !== undefined ? clean(b.description, 5000) : v.description,
    CATEGORIES.includes(b.category) ? b.category : v.category, vis,
    b.is_short === undefined ? v.is_short : (b.is_short ? 1 : 0), vis === 'members' ? Math.max(1, Number(b.members_tier) || v.members_tier || 1) : null, v.id);
  if (Array.isArray(b.music)) {
    // Songs that were already listed keep where they came from (tags / recognized) and their start time.
    const before = db.prepare('SELECT * FROM video_music WHERE video_id = ?').all(v.id);
    db.prepare('DELETE FROM video_music WHERE video_id = ?').run(v.id);
    b.music.filter((m) => m && clean(m.title, 200)).slice(0, 30).forEach((m, i) => {
      const old = before.find((o) => o.title === clean(m.title, 200) && o.artist === clean(m.artist, 200));
      db.prepare(`INSERT INTO video_music (video_id, position, title, artist, album, year, source, at_seconds) VALUES (?,?,?,?,?,?,?,?)`)
        .run(v.id, i, clean(m.title, 200), clean(m.artist, 200), clean(m.album, 200), clean(m.year, 4), old?.source || 'manual', old?.at_seconds ?? null);
    });
  }
  if (b.chapters !== undefined) {
    // null = use the description again; a list must follow the same rules as description chapters.
    const list = b.chapters === null ? null : validChapters(b.chapters, v.duration);
    if (b.chapters !== null && !list) return res.status(400).json({ error: 'bad_chapters', message: 'Chapters need to start at 0:00, have at least 3 with a title each, and be at least 10 seconds long.' });
    db.prepare('UPDATE videos SET chapters = ? WHERE id = ?').run(list ? JSON.stringify(list) : null, v.id);
  }
  if (b.age_restricted !== undefined) {
    const err = await creatorAge(v, !!b.age_restricted);
    if (err) return res.status(403).json({ error: 'age_locked', message: err });
  }
  announceVideo(v.id); // first time it's public (or members-only) and ready
  res.json(videoDetail(req, getVideo(v.id)));
});

/**
 * Creators can mark their own video 18+ at any time. They can remove only a restriction they set themselves; one
 * from the automatic check or a moderator stays until a moderator reviews it (POST /videos/:id/age-review).
 */
async function creatorAge(v, on) {
  if (on && !v.age_restricted) {
    await makeBlurThumb(v.id); // before the restriction, so the blurred thumbnail is there for viewers who can't watch
    db.prepare(`UPDATE videos SET age_restricted = 1, age_source = 'creator', age_note = 'Marked 18+ by the creator', age_at = ? WHERE id = ?`).run(now(), v.id);
  } else if (!on && v.age_restricted) {
    if (v.age_source !== 'creator') return 'This restriction was set by the automatic check or a moderator. Ask for a review instead.';
    db.prepare(`UPDATE videos SET age_restricted = 0, age_source = NULL, age_note = NULL, age_at = ? WHERE id = ?`).run(now(), v.id);
  }
  return null;
}

api.post('/videos/:id/age-review', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  if (!v.age_restricted || v.age_source === 'creator') return res.status(400).json({ error: 'not_restricted', message: 'Only an automatic or moderator restriction needs a review.' });
  db.prepare(`UPDATE videos SET age_review = 'appeal', age_review_note = ?, age_review_at = ? WHERE id = ?`).run(clean(req.body.note, 1000), now(), v.id);
  res.json(videoDetail(req, getVideo(v.id)));
});

/** Studio: look for subtitles inside the original file again (needs the original upload). */
api.post('/videos/:id/subtitles/recheck', requireUser, async (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  if (!hasOriginal(v)) return res.status(400).json({ error: 'no_source', message: 'The original upload isn’t kept on this server, so it can’t be checked again.' });
  try { res.json(await extractSubtitles(v.id, path.join(videoDir(v.id), v.source), await probe(path.join(videoDir(v.id), v.source)))); }
  catch (e) { res.status(400).json({ error: 'probe_failed', message: e.message }); }
});

api.delete('/videos/:id', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v)) return res.status(404).end();
  db.prepare('DELETE FROM videos WHERE id = ?').run(v.id);
  fs.rm(videoDir(v.id), { recursive: true, force: true }, () => {});
  res.json({ ok: true });
});

const imageUpload = multer({
  dest: path.join(MEDIA_DIR, 'tmp'),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

api.post('/videos/:id/thumbnail', requireUser, imageUpload.single('image'), async (req, res) => {
  const v = getVideo(req.params.id);
  if (!isOwner(req, v) || !req.file) { if (req.file) fs.rm(req.file.path, () => {}); return res.status(400).end(); }
  try { res.json({ thumb: await saveCustomThumb(v.id, req.file.path) }); } catch (e) { res.status(400).json({ error: 'bad_image', message: e.message }); }
});

// ---------------------------------------------------------------- comments

/** "Member (5 months)" badge for someone who has joined the video's channel. */
export function memberBadge(userId, channelId) {
  const m = db.prepare('SELECT m.joined_at, t.name, t.color FROM memberships m JOIN membership_tiers t ON t.id = m.tier_id WHERE m.user_id = ? AND m.channel_id = ?').get(userId, channelId);
  if (!m) return null;
  const months = Math.floor((now() - m.joined_at) / (30.44 * 864e5));
  return { tier: m.name, color: m.color, months };
}

function commentOut(req, c, videoOwnerUser, channelId) {
  return {
    id: c.id, text: c.text, likes: c.likes, reply_count: c.reply_count, pinned: !!c.pinned, hearted: !!c.hearted,
    created_at: c.created_at, edited: !!c.edited_at, parent_id: c.parent_id,
    author: { id: c.user_id, name: c.ch_name || c.u_name, handle: c.ch_handle, avatar: c.ch_avatar || c.u_picture, is_creator: c.user_id === videoOwnerUser,
      member: channelId ? memberBadge(c.user_id, channelId) : null },
    liked: !!(req.user && db.prepare('SELECT 1 FROM comment_likes WHERE user_id = ? AND comment_id = ?').get(req.user.id, c.id)),
    mine: req.user?.id === c.user_id, hidden: !!c.hidden,
  };
}
const COMMENT_SELECT = `SELECT cm.*, u.name AS u_name, u.picture AS u_picture, c.handle AS ch_handle, c.name AS ch_name, COALESCE(c.avatar, u.picture) AS ch_avatar
  FROM comments cm JOIN users u ON u.id = cm.user_id LEFT JOIN channels c ON c.user_id = u.id AND c.is_primary = 1`;

api.get('/videos/:id/comments', (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).end();
  const p = paging(req, 20);
  const order = req.query.sort === 'new' ? 'cm.pinned DESC, cm.created_at DESC' : 'cm.pinned DESC, (cm.likes * 3 + cm.reply_count * 2 + cm.hearted * 5) DESC, cm.created_at DESC';
  // Comments a moderator hid stay visible to their author and staff only.
  const hid = isStaff(req.user) ? '' : `AND (cm.hidden = 0 OR cm.user_id = ${Number(req.user?.id) || -1})`;
  const rows = db.prepare(`${COMMENT_SELECT} WHERE cm.video_id = ? AND cm.parent_id IS NULL ${hid} ORDER BY ${order} LIMIT ? OFFSET ?`).all(v.id, p.limit, p.offset);
  res.json({ ...pageOut(rows.map((c) => commentOut(req, c, v.ch_user, v.channel_id)), p), total: v.comment_count });
});

api.get('/comments/:id/replies', (req, res) => {
  const parent = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  const v = parent && getVideo(parent.video_id);
  if (!canView(req, v)) return res.status(404).end();
  const hid = isStaff(req.user) ? '' : `AND (cm.hidden = 0 OR cm.user_id = ${Number(req.user?.id) || -1})`;
  const rows = db.prepare(`${COMMENT_SELECT} WHERE cm.parent_id = ? ${hid} ORDER BY cm.created_at ASC LIMIT 200`).all(parent.id);
  res.json(rows.map((c) => commentOut(req, c, v.ch_user, v.channel_id)));
});

api.post('/videos/:id/comments', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!canView(req, v)) return res.status(404).end();
  const text = clean(req.body.text, 2000);
  if (!text) return res.status(400).json({ error: 'empty' });
  let parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
  let replyTo = null;
  if (parentId) {
    const parent = db.prepare('SELECT * FROM comments WHERE id = ? AND video_id = ?').get(parentId, v.id);
    if (!parent) return res.status(400).end();
    replyTo = parent;
    parentId = parent.parent_id || parent.id; // one level of threading, like YouTube
  }
  const info = db.prepare('INSERT INTO comments (video_id, user_id, parent_id, text, created_at) VALUES (?,?,?,?,?)').run(v.id, req.user.id, parentId, text, now());
  if (parentId) db.prepare('UPDATE comments SET reply_count = reply_count + 1 WHERE id = ?').run(parentId);
  db.prepare('UPDATE videos SET comment_count = comment_count + 1 WHERE id = ?').run(v.id);
  videoChanged(v.id);
  const posted = commentOut(req, db.prepare(`${COMMENT_SELECT} WHERE cm.id = ?`).get(info.lastInsertRowid), v.ch_user, v.channel_id);
  commentPosted(v, req.user.id, posted.author.name, text, replyTo);
  res.status(201).json(posted);
});

api.patch('/comments/:id', requireUser, (req, res) => {
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).end();
  const v = getVideo(c.video_id);
  const b = req.body;
  if (b.text !== undefined) {
    if (c.user_id !== req.user.id) return res.status(403).end();
    const text = clean(b.text, 2000);
    if (text) db.prepare('UPDATE comments SET text = ?, edited_at = ? WHERE id = ?').run(text, now(), c.id);
  }
  if ((b.pinned !== undefined || b.hearted !== undefined) && isOwner(req, v)) {
    if (b.pinned !== undefined && !c.parent_id) {
      if (b.pinned) db.prepare('UPDATE comments SET pinned = 0 WHERE video_id = ?').run(v.id);
      db.prepare('UPDATE comments SET pinned = ? WHERE id = ?').run(b.pinned ? 1 : 0, c.id);
    }
    if (b.hearted !== undefined) {
      db.prepare('UPDATE comments SET hearted = ? WHERE id = ?').run(b.hearted ? 1 : 0, c.id);
      if (b.hearted && !c.hearted) commentHearted(v, c);
    }
  }
  res.json(commentOut(req, db.prepare(`${COMMENT_SELECT} WHERE cm.id = ?`).get(c.id), v.ch_user, v.channel_id));
});

api.delete('/comments/:id', requireUser, (req, res) => {
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).end();
  const v = getVideo(c.video_id);
  if (c.user_id !== req.user.id && !isOwner(req, v) && !isStaff(req.user)) return res.status(403).end();
  const removed = 1 + (c.parent_id ? 0 : c.reply_count);
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  if (c.parent_id) db.prepare('UPDATE comments SET reply_count = MAX(0, reply_count - 1) WHERE id = ?').run(c.parent_id);
  db.prepare('UPDATE videos SET comment_count = MAX(0, comment_count - ?) WHERE id = ?').run(removed, c.video_id);
  videoChanged(c.video_id);
  res.json({ ok: true });
});

api.post('/comments/:id/like', requireUser, (req, res) => {
  const c = db.prepare('SELECT * FROM comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).end();
  const liked = !!req.body.liked;
  if (liked) db.prepare('INSERT OR IGNORE INTO comment_likes (user_id, comment_id) VALUES (?,?)').run(req.user.id, c.id);
  else db.prepare('DELETE FROM comment_likes WHERE user_id = ? AND comment_id = ?').run(req.user.id, c.id);
  db.prepare('UPDATE comments SET likes = (SELECT COUNT(*) FROM comment_likes WHERE comment_id = ?) WHERE id = ?').run(c.id, c.id);
  res.json({ liked, likes: db.prepare('SELECT likes FROM comments WHERE id = ?').get(c.id).likes });
});

// ---------------------------------------------------------------- channels & subscriptions

function findChannel(key) {
  const k = String(key).replace(/^@/, '');
  return db.prepare(`SELECT c.*, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS av FROM channels c JOIN users u ON u.id = c.user_id WHERE c.id = ? OR c.handle = ?`).get(k, k);
}

api.get('/channels/:key', (req, res) => {
  const c = findChannel(req.params.key);
  if (!c) return res.status(404).json({ error: 'not_found' });
  const stats = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(views), 0) views FROM videos v WHERE v.channel_id = ? AND ${PUBLIC}`).get(c.id);
  const live = db.prepare(`${LIVE_SELECT} WHERE s.channel_id = ? AND s.status = 'live' AND (${LISTED} OR c.user_id = ?)`).get(c.id, req.user?.id ?? -1);
  const pl = db.prepare(`SELECT COUNT(*) n FROM playlists WHERE user_id = ? AND visibility = 'public' AND kind = 'user'`).get(c.user_id).n;
  res.json({
    id: c.id, handle: c.handle, name: c.name, description: c.description, avatar: c.av, banner: c.banner, created_at: c.created_at,
    subscribers: subscriberCount(c.id), video_count: stats.n, total_views: stats.views, playlist_count: pl,
    subscribed: !!(req.user && db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND channel_id = ?').get(req.user.id, c.id)),
    is_owner: !!(req.user && c.user_id === req.user.id),
    live: live ? liveCard(live) : null,
    verified: !!c.verified, suspended: c.status === 'suspended', status_reason: c.status === 'suspended' ? c.status_reason : undefined,
    memberships: db.prepare('SELECT COUNT(*) n FROM membership_tiers WHERE channel_id = ? AND active = 1').get(c.id).n > 0,
    member_level: memberLevel(req.user?.id, c.id),
    members: db.prepare('SELECT COUNT(*) n FROM memberships WHERE channel_id = ?').get(c.id).n,
  });
});

api.get('/channels/:key/videos', (req, res) => {
  const c = findChannel(req.params.key);
  if (!c) return res.status(404).end();
  const p = paging(req, 30);
  const tab = ['videos', 'shorts', 'live', 'members'].includes(req.query.tab) ? req.query.tab : 'videos';
  if (c.status === 'suspended') return res.json(pageOut([], p));
  if (tab === 'members') {
    // Members-only videos are listed for everyone (locked for non-members), like YouTube's Membership tab.
    const rows = db.prepare(`${VIDEO_SELECT} WHERE v.channel_id = ? AND v.status = 'ready' AND v.visibility = 'members' ${ageBlock(req.user) ? 'AND v.age_restricted = 0 AND v.nsfw_pending = 0' : ''} ORDER BY v.published_at DESC LIMIT ? OFFSET ?`).all(c.id, p.limit, p.offset);
    return res.json(pageOut(rows.map(cardOf(req)), p));
  }
  const filter = tab === 'shorts' ? 'v.is_short = 1' : tab === 'live' ? 'v.live_stream_id IS NOT NULL' : 'v.is_short = 0 AND v.live_stream_id IS NULL';
  const order = { popular: 'v.views DESC', oldest: 'v.published_at ASC' }[req.query.sort] || 'v.published_at DESC';
  const items = db.prepare(`${VIDEO_SELECT} WHERE v.channel_id = ? AND ${listable(req)} AND ${filter} ORDER BY ${order} LIMIT ? OFFSET ?`).all(c.id, p.limit, p.offset).map(cardOf(req));
  res.json(pageOut(items, p));
});

api.get('/channels/:key/playlists', (req, res) => {
  const c = findChannel(req.params.key);
  if (!c) return res.status(404).end();
  // Playlists belong to the account, so only its own (primary) channel shows them.
  const rows = c.is_primary ? db.prepare(`SELECT * FROM playlists WHERE user_id = ? AND visibility = 'public' AND kind = 'user' ORDER BY updated_at DESC`).all(c.user_id) : [];
  res.json(rows.map(playlistBrief));
});

api.post('/channels/:id/subscribe', requireUser, (req, res) => {
  const c = findChannel(req.params.id);
  if (!c) return res.status(404).end();
  if (c.user_id === req.user.id) return res.status(400).json({ error: 'own_channel', message: "You can't subscribe to your own channel." });
  if (c.status === 'suspended' && req.body.subscribed) return res.status(400).json({ error: 'suspended', message: 'This channel is suspended.' });
  if (req.body.subscribed) db.prepare('INSERT OR IGNORE INTO subscriptions (user_id, channel_id, created_at) VALUES (?,?,?)').run(req.user.id, c.id, now());
  else db.prepare('DELETE FROM subscriptions WHERE user_id = ? AND channel_id = ?').run(req.user.id, c.id);
  channelChanged(c.id);
  res.json({ subscribed: !!req.body.subscribed, subscribers: subscriberCount(c.id) });
});

api.get('/subscriptions', requireUser, (req, res) => {
  const rows = db.prepare(`SELECT c.id, c.handle, c.name, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS avatar,
      (SELECT MAX(published_at) FROM videos v WHERE v.channel_id = c.id AND ${PUBLIC}) AS last_upload,
      EXISTS(SELECT 1 FROM live_streams s WHERE s.channel_id = c.id AND s.status = 'live' AND ${LISTED}) AS is_live
    FROM subscriptions s JOIN channels c ON c.id = s.channel_id JOIN users u ON u.id = c.user_id
    WHERE s.user_id = ? ORDER BY is_live DESC, last_upload DESC`).all(req.user.id);
  res.json(rows.map((r) => ({ ...r, is_live: !!r.is_live })));
});

const HANDLE_RE = /^[a-zA-Z0-9._-]{3,30}$/;
api.patch('/channel', requireUser, (req, res) => {
  const c = req.channel;
  const b = req.body;
  const handle = b.handle !== undefined ? String(b.handle).replace(/^@/, '').trim() : c.handle;
  if (!HANDLE_RE.test(handle)) return res.status(400).json({ error: 'bad_handle', message: 'Handles are 3–30 letters, numbers, periods, dashes or underscores.' });
  const taken = db.prepare('SELECT id FROM channels WHERE handle = ? AND id != ?').get(handle, c.id);
  if (taken) return res.status(409).json({ error: 'handle_taken', message: 'That handle is taken.' });
  db.prepare('UPDATE channels SET name = ?, handle = ?, description = ? WHERE id = ?')
    .run(clean(b.name, 60) || c.name, handle, b.description !== undefined ? clean(b.description, 1000) : c.description, c.id);
  res.json({ ok: true, handle });
});

api.post('/channel/:kind(avatar|banner)', requireUser, imageUpload.single('image'), async (req, res) => {
  const c = req.channel;
  if (req.body.remove === '1') {
    db.prepare(`UPDATE channels SET ${req.params.kind} = NULL WHERE id = ?`).run(c.id);
    return res.json({ url: null });
  }
  if (!req.file) return res.status(400).end();
  try {
    const url = await saveImage(req.file.path, `channels/${c.id}/${req.params.kind}.jpg`, req.params.kind === 'banner' ? 2560 : 400);
    db.prepare(`UPDATE channels SET ${req.params.kind} = ? WHERE id = ?`).run(url, c.id);
    res.json({ url });
  } catch (e) { res.status(400).json({ error: 'bad_image', message: e.message }); }
});

// ---------------------------------------------------------------- library: history, liked, playlists

api.get('/library/history', requireUser, (req, res) => {
  const p = paging(req, 30);
  const rows = db.prepare(`SELECT h.progress AS h_progress, h.watched_at, v2.* FROM history h
    JOIN (${VIDEO_SELECT}) v2 ON v2.id = h.video_id WHERE h.user_id = ? AND v2.status = 'ready' AND (v2.visibility != 'private' OR v2.ch_user = ?)
    ORDER BY h.watched_at DESC LIMIT ? OFFSET ?`).all(req.user.id, req.user.id, p.limit, p.offset);
  res.json(pageOut(rows.map((r) => ({ ...cardOf(req)(r), watched_at: r.watched_at, resume_at: r.h_progress, description: r.description.slice(0, 160) })), p));
});

api.get('/library/continue', requireUser, (req, res) => {
  const rows = db.prepare(`SELECT h.progress AS h_progress, v2.* FROM history h JOIN (${VIDEO_SELECT}) v2 ON v2.id = h.video_id
    WHERE h.user_id = ? AND v2.status = 'ready' AND v2.is_short = 0 AND h.progress > 10 AND h.progress < v2.duration - 20
    ORDER BY h.watched_at DESC LIMIT 12`).all(req.user.id);
  res.json(rows.map((r) => ({ ...cardOf(req)(r), resume_at: r.h_progress })));
});

api.delete('/library/history', requireUser, (req, res) => {
  if (req.query.video) db.prepare('DELETE FROM history WHERE user_id = ? AND video_id = ?').run(req.user.id, String(req.query.video));
  else db.prepare('DELETE FROM history WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

function watchLater(userId) {
  let p = db.prepare(`SELECT * FROM playlists WHERE user_id = ? AND kind = 'watch_later'`).get(userId);
  if (!p) {
    const id = 'WL' + newId(12);
    db.prepare(`INSERT INTO playlists (id, user_id, title, visibility, kind, created_at, updated_at) VALUES (?,?,?, 'private', 'watch_later', ?, ?)`)
      .run(id, userId, 'Watch later', now(), now());
    p = db.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
  }
  return p;
}

function playlistBrief(p) {
  const first = db.prepare(`SELECT v.thumb, v.id FROM playlist_items i JOIN videos v ON v.id = i.video_id
    WHERE i.playlist_id = ? AND v.status = 'ready' ORDER BY i.position LIMIT 1`).get(p.id);
  const n = db.prepare('SELECT COUNT(*) n FROM playlist_items WHERE playlist_id = ?').get(p.id).n;
  return { id: p.id, title: p.title, description: p.description, visibility: p.visibility, kind: p.kind, count: n, thumb: first?.thumb || null, first_video: first?.id || null, updated_at: p.updated_at };
}

api.get('/playlists', requireUser, (req, res) => {
  watchLater(req.user.id);
  const rows = db.prepare(`SELECT * FROM playlists WHERE user_id = ? ORDER BY kind = 'watch_later' DESC, updated_at DESC`).all(req.user.id);
  const liked = db.prepare(`SELECT COUNT(*) n FROM video_ratings r JOIN videos v ON v.id = r.video_id WHERE r.user_id = ? AND r.value = 1 AND v.status = 'ready'`).get(req.user.id).n;
  const likedThumb = db.prepare(`SELECT v.thumb FROM video_ratings r JOIN videos v ON v.id = r.video_id WHERE r.user_id = ? AND r.value = 1 AND v.status = 'ready' ORDER BY r.at DESC LIMIT 1`).get(req.user.id)?.thumb;
  res.json([...rows.map(playlistBrief), { id: 'LL', title: 'Liked videos', kind: 'liked', visibility: 'private', count: liked, thumb: likedThumb || null }]);
});

api.post('/playlists', requireUser, (req, res) => {
  const title = clean(req.body.title, 150);
  if (!title) return res.status(400).json({ error: 'title_required' });
  const id = 'PL' + newId(12);
  db.prepare('INSERT INTO playlists (id, user_id, title, description, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, req.user.id, title, clean(req.body.description, 2000), ['public', 'unlisted', 'private'].includes(req.body.visibility) ? req.body.visibility : 'private', now(), now());
  if (req.body.video_id) addToPlaylist(id, String(req.body.video_id));
  res.status(201).json(playlistBrief(db.prepare('SELECT * FROM playlists WHERE id = ?').get(id)));
});

function addToPlaylist(pid, vid) {
  if (!db.prepare('SELECT 1 FROM videos WHERE id = ?').get(vid)) return false;
  const pos = (db.prepare('SELECT MAX(position) m FROM playlist_items WHERE playlist_id = ?').get(pid).m || 0) + 1;
  db.prepare('INSERT OR IGNORE INTO playlist_items (playlist_id, video_id, position, added_at) VALUES (?,?,?,?)').run(pid, vid, pos, now());
  db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now(), pid);
  return true;
}

api.get('/playlists/:id', (req, res) => {
  let p;
  let items;
  let owner;
  if (req.params.id === 'LL' || req.params.id === 'WL') {
    if (!req.user) return res.status(401).json({ error: 'login_required' });
    owner = req.user;
    if (req.params.id === 'LL') {
      p = { id: 'LL', title: 'Liked videos', description: '', visibility: 'private', kind: 'liked', updated_at: now() };
      items = db.prepare(`${VIDEO_SELECT} JOIN video_ratings r ON r.video_id = v.id WHERE r.user_id = ? AND r.value = 1 AND v.status = 'ready' ORDER BY r.at DESC`).all(req.user.id);
    } else p = watchLater(req.user.id);
  } else {
    p = db.prepare('SELECT * FROM playlists WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).end();
    if (p.visibility === 'private' && req.user?.id !== p.user_id) return res.status(404).end();
    owner = db.prepare('SELECT * FROM users WHERE id = ?').get(p.user_id);
  }
  if (!items) {
    items = db.prepare(`${VIDEO_SELECT} JOIN playlist_items i ON i.video_id = v.id WHERE i.playlist_id = ? AND v.status = 'ready'
      AND (v.visibility != 'private' OR c.user_id = ?) ORDER BY i.position`).all(p.id, req.user?.id ?? -1);
  }
  const ownerChannel = db.prepare('SELECT handle, name FROM channels WHERE user_id = ? AND is_primary = 1').get(owner.id);
  res.json({
    ...playlistBrief({ ...p, id: p.id }), count: items.length, thumb: items[0]?.thumb || null,
    owner: { name: ownerChannel?.name || owner.name, handle: ownerChannel?.handle },
    is_owner: req.user?.id === owner.id,
    items: items.map(cardOf(req)),
  });
});

api.patch('/playlists/:id', requireUser, (req, res) => {
  const p = db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!p || p.kind !== 'user') return res.status(404).end();
  db.prepare('UPDATE playlists SET title = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?').run(
    clean(req.body.title, 150) || p.title, req.body.description !== undefined ? clean(req.body.description, 2000) : p.description,
    ['public', 'unlisted', 'private'].includes(req.body.visibility) ? req.body.visibility : p.visibility, now(), p.id);
  res.json(playlistBrief(db.prepare('SELECT * FROM playlists WHERE id = ?').get(p.id)));
});

api.delete('/playlists/:id', requireUser, (req, res) => {
  db.prepare(`DELETE FROM playlists WHERE id = ? AND user_id = ? AND kind = 'user'`).run(req.params.id, req.user.id);
  res.json({ ok: true });
});

api.put('/playlists/:id/items/:videoId', requireUser, (req, res) => {
  const p = req.params.id === 'WL' ? watchLater(req.user.id) : db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!p) return res.status(404).end();
  res.json({ ok: addToPlaylist(p.id, req.params.videoId) });
});

api.delete('/playlists/:id/items/:videoId', requireUser, (req, res) => {
  const p = req.params.id === 'WL' ? watchLater(req.user.id) : db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!p) return res.status(404).end();
  db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?').run(p.id, req.params.videoId);
  res.json({ ok: true });
});

api.get('/videos/:id/playlists', requireUser, (req, res) => {
  watchLater(req.user.id);
  const rows = db.prepare(`SELECT p.id, p.title, p.kind, p.visibility, EXISTS(SELECT 1 FROM playlist_items i WHERE i.playlist_id = p.id AND i.video_id = ?) AS has
    FROM playlists p WHERE p.user_id = ? ORDER BY p.kind = 'watch_later' DESC, p.updated_at DESC`).all(req.params.id, req.user.id);
  res.json(rows.map((r) => ({ ...r, has: !!r.has })));
});

// ---------------------------------------------------------------- studio

api.get('/studio/overview', requireUser, (req, res) => {
  const c = req.channel;
  const s = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(views),0) views, COALESCE(SUM(likes),0) likes, COALESCE(SUM(comment_count),0) comments FROM videos WHERE channel_id = ?').get(c.id);
  res.json({ subscribers: subscriberCount(c.id), videos: s.n, views: s.views, likes: s.likes, comments: s.comments,
    channel: { id: c.id, handle: c.handle, name: c.name, description: c.description, avatar: c.avatar || (c.is_primary ? req.user.picture : null), banner: c.banner, custom_avatar: !!c.avatar } });
});

api.get('/studio/videos', requireUser, (req, res) => {
  const rows = db.prepare(`${VIDEO_SELECT} WHERE v.channel_id = ? ORDER BY v.created_at DESC`).all(req.channel.id);
  res.json(rows.map((v) => ({ ...card(v), description: v.description, category: v.category, likes: v.likes, dislikes: v.dislikes, comment_count: v.comment_count,
    progress: v.progress, error: v.error, created_at: v.created_at, removed_reason: v.removed_reason, members_tier: v.members_tier,
    age: ageOut(v), picture_subs: parseJson(v.picture_subs), has_original: hasOriginal(v), enhanced: parseJson(v.enhanced) || [],
    custom_chapters: parseJson(v.chapters), duration: v.duration, storyboard: !!v.storyboard,
    music: db.prepare('SELECT title, artist, album, year FROM video_music WHERE video_id = ? ORDER BY position').all(v.id),
    subtitles: db.prepare('SELECT id, lang, label, source FROM video_subtitles WHERE video_id = ?').all(v.id) })));
});

api.get('/studio/live', requireUser, (req, res) => {
  const c = req.channel;
  const current = db.prepare(`${LIVE_SELECT} WHERE s.channel_id = ? AND s.status = 'live'`).get(c.id);
  const past = db.prepare(`${LIVE_SELECT} WHERE s.channel_id = ? AND s.status = 'ended' ORDER BY s.started_at DESC LIMIT 20`).all(c.id);
  res.json({ enabled: config.liveEnabled, rtmp_url: config.rtmpPublicUrl, stream_key: c.stream_key, title: c.live_title, description: c.live_description,
    category: c.live_category, current: current ? liveCard(current) : null, past: past.map(liveCard) });
});

api.patch('/studio/live', requireUser, (req, res) => {
  const c = req.channel;
  const b = req.body;
  const title = clean(b.title, 100) || c.live_title;
  const desc = b.description !== undefined ? clean(b.description, 5000) : c.live_description;
  const cat = CATEGORIES.includes(b.category) ? b.category : c.live_category;
  db.prepare('UPDATE channels SET live_title = ?, live_description = ?, live_category = ? WHERE id = ?').run(title, desc, cat, c.id);
  const cur = db.prepare(`SELECT id FROM live_streams WHERE channel_id = ? AND status = 'live'`).get(c.id);
  if (cur) {
    db.prepare('UPDATE live_streams SET title = ?, description = ?, category = ? WHERE id = ?').run(title, desc, cat, cur.id);
    broadcast(cur.id, 'meta', { title, description: desc });
  }
  res.json({ ok: true });
});

api.post('/studio/live/reset-key', requireUser, (req, res) => {
  const key = newStreamKey();
  db.prepare('UPDATE channels SET stream_key = ? WHERE id = ?').run(key, req.channel.id);
  res.json({ stream_key: key });
});

// ---------------------------------------------------------------- live

api.get('/live', (req, res) => {
  res.json(db.prepare(`${LIVE_SELECT} WHERE s.status = 'live' AND ${LISTED} ORDER BY s.started_at DESC`).all().map(liveCard).sort((a, b) => b.viewers - a.viewers));
});

api.get('/live/:id', (req, res) => {
  const s = db.prepare(`${LIVE_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!s || !canWatchLive(req, s)) return res.status(404).end();
  const uid = req.user?.id;
  const ch = db.prepare('SELECT members_chat, user_id FROM channels WHERE id = ?').get(s.channel_id);
  const mc = membersChat(s, ch);
  res.json({ ...liveCard(s), visibility: s.visibility, chat_enabled: !!s.chat, members_chat: mc,
    can_chat: !!s.chat && (!mc || ch.user_id === uid || !!memberLevel(uid, s.channel_id) || isStaff(req.user)),
    channel: { ...channelBrief(s), subscribers: subscriberCount(s.channel_id),
    subscribed: !!(uid && db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ? AND channel_id = ?').get(uid, s.channel_id)) },
  is_owner: !!(req.user && s.ch_user === req.user.id) });
});

const CHAT_SELECT = `SELECT m.*, COALESCE(c.name, u.name) AS name, COALESCE(c.avatar, u.picture) AS avatar, c.handle, c.id AS cid
  FROM live_chat m JOIN users u ON u.id = m.user_id LEFT JOIN channels c ON c.user_id = u.id AND c.is_primary = 1`;
const chatOut = (m, ownerChannel) => {
  const owner = db.prepare('SELECT user_id FROM channels WHERE id = ?').get(ownerChannel);
  return { id: m.id, text: m.text, created_at: m.created_at,
    author: { name: m.name, avatar: m.avatar, handle: m.handle, is_owner: m.user_id === owner?.user_id, member: memberBadge(m.user_id, ownerChannel) } };
};

api.get('/live/:id/chat', (req, res) => {
  const s = db.prepare(`${LIVE_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!s || !canWatchLive(req, s)) return res.status(404).end();
  const rows = db.prepare(`${CHAT_SELECT} WHERE m.stream_id = ? ORDER BY m.id DESC LIMIT 150`).all(s.id).reverse();
  res.json(rows.map((m) => chatOut(m, s.channel_id)));
});

api.get('/live/:id/events', (req, res) => {
  const s = db.prepare(`${LIVE_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!s || !canWatchLive(req, s)) return res.status(404).end();
  addWatcher(s.id, req, res);
});

const lastChat = new Map();
api.post('/live/:id/chat', requireUser, (req, res) => {
  const s = db.prepare(`${LIVE_SELECT} WHERE s.id = ?`).get(req.params.id);
  if (!s || !canWatchLive(req, s)) return res.status(404).end();
  if (s.status !== 'live') return res.status(400).json({ error: 'not_live', message: 'Chat is closed.' });
  if (!s.chat) return res.status(403).json({ error: 'chat_off', message: 'Chat is turned off for this stream.' });
  const text = clean(req.body.text, 200);
  if (!text) return res.status(400).end();
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(s.channel_id);
  if (membersChat(s, ch) && ch.user_id !== req.user.id && !memberLevel(req.user.id, ch.id) && !isStaff(req.user)) {
    return res.status(403).json({ error: 'members_chat', message: 'Members-only chat. Join this channel to chat.' });
  }
  const k = `${s.id}:${req.user.id}`;
  if (now() - (lastChat.get(k) || 0) < 1000) return res.status(429).json({ error: 'slow_down', message: 'Slow down a little.' });
  lastChat.set(k, now());
  const info = db.prepare('INSERT INTO live_chat (stream_id, user_id, text, created_at) VALUES (?,?,?,?)').run(s.id, req.user.id, text, now());
  const msg = chatOut(db.prepare(`${CHAT_SELECT} WHERE m.id = ?`).get(info.lastInsertRowid), s.channel_id);
  broadcast(s.id, 'chat', msg);
  res.status(201).json(msg);
});

api.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(413).json({ error: err.code, message: err.code === 'LIMIT_FILE_SIZE' ? `File is larger than ${config.maxUploadMb} MB.` : err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'server_error', message: err.message });
});
