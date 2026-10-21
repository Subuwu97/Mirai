// Admin panel API (/api/admin/*): server-wide overview, channels (create brand channels, suspend, verify,
// transfer, delete), video monitoring and takedowns, the report queue, the 18+ review queue, comments, live streams,
// users, roles (with an audit log) and settings.
// Who: Mirai Account admins are the server owners (setup creates the first one, see ADMIN_CREDENTIALS.txt) and always
// Tsunami admins. They make others Tsunami admins or moderators here. Moderators get the reports and 18+ queues,
// takedowns, comments and channel suspensions (routes marked requireModerator); everything else is requireAdmin.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR } from './config.js';
import { db, now, newChannelId, newStreamKey } from './db.js';
import { requireAdmin, requireModerator, uniqueHandle, roleOf, hasRole } from './auth.js';
import { enqueue, videoDir, queueState, enhancedStorage, enhancedFor, hasOriginal, probe, extractSubtitles } from './media.js';
import { scanExisting, scanQueue, modelInfo, makeBlurThumb, queueScan } from './nsfw.js';
import { allSettings, saveSettings } from './settings.js';
import { encoderInfo } from './hwaccel.js';
import { card } from './api.js';
import { endStream, viewerCount } from './live.js';
import { watcherCount } from './stats.js';
import { videoRemoved, channelStatusChanged, ageDecision, roleChanged } from './notify.js';

export const admin = express.Router();
admin.use(requireModerator); // every route: moderators and up; admin-only routes add requireAdmin

const clean = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const HANDLE_RE = /^[a-zA-Z0-9._-]{3,30}$/;
function paging(req, def = 50) {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || def));
  const page = Math.max(0, Number(req.query.page) || 0);
  return { limit, offset: page * limit, page };
}
const pageOut = (items, p, total) => ({ items, total, next: items.length === p.limit ? p.page + 1 : null });
const like = (q) => `%${String(q).replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

/** Records who did what (shown under Roles → Activity). */
function audit(req, action, type, id, name, detail = '') {
  db.prepare('INSERT INTO audit_log (at, actor_id, actor_name, action, target_type, target_id, target_name, detail) VALUES (?,?,?,?,?,?,?,?)')
    .run(now(), req.user.id, req.user.name, action, type, String(id), String(name || '').slice(0, 200), String(detail || '').slice(0, 500));
}

/** Badge counts for the panel's menu (moderators see these too; the full overview is for admins). */
admin.get('/counts', (req, res) => {
  res.json({
    open_reports: db.prepare(`SELECT COUNT(*) n FROM video_reports WHERE status = 'open'`).get().n,
    age_reviews: db.prepare(`SELECT COUNT(*) n FROM videos WHERE age_review IS NOT NULL AND status != 'removed'`).get().n,
    role: roleOf(req.user),
  });
});

// ---------------------------------------------------------------- overview

admin.get('/overview', requireAdmin, (req, res) => {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const day = now() - 864e5;
  const byStatus = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM videos GROUP BY status').all().map((r) => [r.status, r.n]));
  res.json({
    users: one('SELECT COUNT(*) n FROM users').n,
    new_users_24h: one('SELECT COUNT(*) n FROM users WHERE created_at > ?', day).n,
    channels: one('SELECT COUNT(*) n FROM channels').n,
    suspended_channels: one(`SELECT COUNT(*) n FROM channels WHERE status = 'suspended'`).n,
    videos: byStatus,
    uploads_24h: one('SELECT COUNT(*) n FROM videos WHERE created_at > ?', day).n,
    views: one('SELECT COALESCE(SUM(views),0) n FROM videos').n,
    views_24h: one('SELECT COUNT(*) n FROM view_log WHERE at > ?', now() - 6 * 3600e3).n, // view_log keeps 6 hours
    open_reports: one(`SELECT COUNT(*) n FROM video_reports WHERE status = 'open'`).n,
    live_now: one(`SELECT COUNT(*) n FROM live_streams WHERE status = 'live'`).n,
    watching_now: watcherCount(),
    queue: queueState(),
    encoder: encoderInfo(),
    storage_bytes: dirSize(MEDIA_DIR),
    enhanced: enhancedStorage(),
    age_restricted: one('SELECT COUNT(*) n FROM videos WHERE age_restricted = 1').n,
    age_reviews: one(`SELECT COUNT(*) n FROM videos WHERE age_review IS NOT NULL AND status != 'removed'`).n,
    scan: { ...scanQueue(), unscanned: one(`SELECT COUNT(*) n FROM videos WHERE status = 'ready' AND nsfw_scanned_at IS NULL`).n, model: modelInfo() },
    recent_uploads: db.prepare(`${ADMIN_VIDEO} ORDER BY v.created_at DESC LIMIT 8`).all().map(videoRow),
  });
});

let sizeCache = { at: 0, bytes: 0 };
function dirSize(dir) {
  if (now() - sizeCache.at < 60e3) return sizeCache.bytes;
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else { try { total += fs.statSync(p).size; } catch { /* gone */ } }
    }
  };
  walk(dir);
  sizeCache = { at: now(), bytes: total };
  return total;
}

// ---------------------------------------------------------------- channels

const CHANNEL_SELECT = `SELECT c.*, u.name AS owner_name, u.email AS owner_email, u.picture AS owner_picture,
  (SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = c.id) AS subscribers,
  (SELECT COUNT(*) FROM videos v WHERE v.channel_id = c.id) AS video_count,
  (SELECT COALESCE(SUM(views),0) FROM videos v WHERE v.channel_id = c.id) AS views,
  (SELECT COUNT(*) FROM memberships m WHERE m.channel_id = c.id) AS members,
  (SELECT id FROM live_streams l WHERE l.channel_id = c.id AND l.status = 'live') AS live_id
  FROM channels c JOIN users u ON u.id = c.user_id`;

const channelRow = (c) => ({
  id: c.id, handle: c.handle, name: c.name, description: c.description, avatar: c.avatar || (c.is_primary ? c.owner_picture : null),
  is_primary: !!c.is_primary, status: c.status, status_reason: c.status_reason, verified: !!c.verified,
  owner: { id: c.user_id, name: c.owner_name, email: c.owner_email },
  subscribers: c.subscribers, videos: c.video_count, views: c.views, members: c.members, live_id: c.live_id, created_at: c.created_at,
});

admin.get('/channels', (req, res) => {
  const p = paging(req);
  const where = [];
  const args = [];
  if (req.query.q) { where.push(`(c.name LIKE ? ESCAPE '\\' OR c.handle LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`); args.push(...Array(4).fill(like(req.query.q))); }
  if (['active', 'suspended'].includes(req.query.status)) { where.push('c.status = ?'); args.push(req.query.status); }
  if (req.query.kind === 'brand') where.push('c.is_primary = 0');
  if (req.query.verified === '1') where.push('c.verified = 1');
  const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const sort = { subscribers: 'subscribers DESC', views: 'views DESC', videos: 'video_count DESC', name: 'c.name COLLATE NOCASE' }[req.query.sort] || 'c.created_at DESC';
  const total = db.prepare(`SELECT COUNT(*) n FROM channels c JOIN users u ON u.id = c.user_id${w}`).get(...args).n;
  res.json(pageOut(db.prepare(`${CHANNEL_SELECT}${w} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset).map(channelRow), p, total));
});

admin.get('/channels/:id', (req, res) => {
  const c = db.prepare(`${CHANNEL_SELECT} WHERE c.id = ?`).get(req.params.id);
  if (!c) return res.status(404).end();
  res.json({ ...channelRow(c), recent_videos: db.prepare(`${ADMIN_VIDEO} WHERE v.channel_id = ? ORDER BY v.created_at DESC LIMIT 20`).all(c.id).map(videoRow) });
});

/** Find a Tsunami user by @handle of their channel, email, or numeric id. They must have signed in to Tsunami once. */
function findUser(key) {
  const k = clean(key, 200);
  if (!k) return null;
  if (/^\d+$/.test(k)) return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(k));
  return db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(k)
    || db.prepare('SELECT u.* FROM users u JOIN channels c ON c.user_id = u.id WHERE c.handle = ?').get(k.replace(/^@/, ''));
}

// Brand channel: its own name, handle, art, videos and subscribers, managed by an owner who switches to it.
admin.post('/channels', requireAdmin, (req, res) => {
  const b = req.body;
  const name = clean(b.name, 60);
  if (!name) return res.status(400).json({ error: 'bad_name', message: 'Give the channel a name.' });
  const owner = b.owner ? findUser(b.owner) : req.user;
  if (!owner) return res.status(400).json({ error: 'no_owner', message: 'No Tsunami user matches that owner. They need to sign in to Tsunami once first.' });
  let handle = b.handle ? clean(b.handle, 30).replace(/^@/, '') : uniqueHandle(name.replace(/\s+/g, ''));
  if (!HANDLE_RE.test(handle)) return res.status(400).json({ error: 'bad_handle', message: 'Handles are 3–30 letters, numbers, periods, dashes or underscores.' });
  if (db.prepare('SELECT 1 FROM channels WHERE handle = ?').get(handle)) return res.status(409).json({ error: 'handle_taken', message: 'That handle is taken.' });
  const id = newChannelId();
  db.prepare('INSERT INTO channels (id, user_id, handle, name, description, stream_key, is_primary, verified, created_at) VALUES (?,?,?,?,?,?,0,?,?)')
    .run(id, owner.id, handle, name, clean(b.description, 1000), newStreamKey(), b.verified ? 1 : 0, now());
  res.status(201).json(channelRow(db.prepare(`${CHANNEL_SELECT} WHERE c.id = ?`).get(id)));
});

admin.patch('/channels/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).end();
  const b = req.body;
  // Moderators can suspend and reinstate; renaming, verifying and transferring are for admins.
  if (!hasRole(req.user, 'admin') && Object.keys(b).some((k) => !['status', 'status_reason'].includes(k))) {
    return res.status(403).json({ error: 'admin_only', message: 'Moderators can only suspend or reinstate channels.' });
  }
  const status = ['active', 'suspended'].includes(b.status) ? b.status : c.status;
  let handle = c.handle;
  if (b.handle !== undefined) {
    handle = clean(b.handle, 30).replace(/^@/, '');
    if (!HANDLE_RE.test(handle)) return res.status(400).json({ error: 'bad_handle', message: 'Handles are 3–30 letters, numbers, periods, dashes or underscores.' });
    if (db.prepare('SELECT 1 FROM channels WHERE handle = ? AND id != ?').get(handle, c.id)) return res.status(409).json({ error: 'handle_taken', message: 'That handle is taken.' });
  }
  let owner = c.user_id;
  if (b.owner !== undefined && b.owner !== '') {
    if (c.is_primary) return res.status(400).json({ error: 'primary', message: "A person's own channel can't be transferred. Create a brand channel instead." });
    const u = findUser(b.owner);
    if (!u) return res.status(400).json({ error: 'no_owner', message: 'No Tsunami user matches that owner.' });
    owner = u.id;
    db.prepare('UPDATE users SET active_channel = NULL WHERE active_channel = ?').run(c.id);
  }
  db.prepare('UPDATE channels SET name = ?, handle = ?, description = ?, status = ?, status_reason = ?, verified = ?, user_id = ? WHERE id = ?').run(
    clean(b.name, 60) || c.name, handle, b.description !== undefined ? clean(b.description, 1000) : c.description, status,
    status === 'suspended' ? (b.status_reason !== undefined ? clean(b.status_reason, 300) : c.status_reason) : null,
    b.verified === undefined ? c.verified : (b.verified ? 1 : 0), owner, c.id);
  if (status !== c.status) {
    channelStatusChanged(c.id, status, status === 'suspended' ? clean(b.status_reason, 300) || c.status_reason : '');
    audit(req, status === 'suspended' ? 'channel_suspend' : 'channel_reinstate', 'channel', c.id, c.name, clean(b.status_reason, 300));
  }
  if (status === 'suspended') {
    // A suspended channel can't stay on air; it also can't stream again until it's reinstated.
    for (const s of db.prepare(`SELECT id FROM live_streams WHERE channel_id = ? AND status = 'live'`).all(c.id)) endStream(s.id);
  }
  res.json(channelRow(db.prepare(`${CHANNEL_SELECT} WHERE c.id = ?`).get(c.id)));
});

admin.delete('/channels/:id', requireAdmin, (req, res) => {
  const c = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).end();
  if (c.is_primary) return res.status(400).json({ error: 'primary', message: "A person's own channel comes back when they sign in. Suspend it instead." });
  for (const s of db.prepare(`SELECT id FROM live_streams WHERE channel_id = ? AND status = 'live'`).all(c.id)) endStream(s.id);
  const vids = db.prepare('SELECT id FROM videos WHERE channel_id = ?').all(c.id);
  db.prepare('UPDATE users SET active_channel = NULL WHERE active_channel = ?').run(c.id);
  db.prepare('DELETE FROM channels WHERE id = ?').run(c.id); // videos, subscriptions, tiers, memberships cascade
  for (const v of vids) fs.rm(videoDir(v.id), { recursive: true, force: true }, () => {});
  fs.rm(path.join(MEDIA_DIR, 'channels', c.id), { recursive: true, force: true }, () => {});
  res.json({ ok: true, deleted_videos: vids.length });
});

// ---------------------------------------------------------------- videos

const ADMIN_VIDEO = `SELECT v.*, c.handle AS ch_handle, c.name AS ch_name, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS ch_avatar, c.user_id AS ch_user,
  c.status AS ch_status, (SELECT COUNT(*) FROM video_reports r WHERE r.video_id = v.id AND r.status = 'open') AS open_reports
  FROM videos v JOIN channels c ON c.id = v.channel_id JOIN users u ON u.id = c.user_id`;

const videoRow = (v) => ({ ...card(v), description: v.description.slice(0, 500), category: v.category, likes: v.likes, dislikes: v.dislikes,
  comment_count: v.comment_count, progress: v.progress, error: v.error, removed_reason: v.removed_reason, created_at: v.created_at,
  width: v.width, height: v.height, open_reports: v.open_reports, channel_suspended: v.ch_status === 'suspended',
  age: { restricted: !!v.age_restricted, source: v.age_source, note: v.age_note, at: v.age_at, review: v.age_review, review_note: v.age_review_note,
    review_at: v.age_review_at, score: v.nsfw_score, scanned_at: v.nsfw_scanned_at, error: v.nsfw_error },
  enhanced: (() => { try { return JSON.parse(v.enhanced || '[]'); } catch { return []; } })() });

admin.get('/videos', (req, res) => {
  const p = paging(req);
  const where = [];
  const args = [];
  if (req.query.q) { where.push(`(v.title LIKE ? ESCAPE '\\' OR v.id = ? OR c.handle LIKE ? ESCAPE '\\')`); args.push(like(req.query.q), String(req.query.q), like(req.query.q)); }
  if (['processing', 'ready', 'failed', 'removed'].includes(req.query.status)) { where.push('v.status = ?'); args.push(req.query.status); }
  if (['public', 'unlisted', 'private', 'members'].includes(req.query.visibility)) { where.push('v.visibility = ?'); args.push(req.query.visibility); }
  if (req.query.channel) { where.push('v.channel_id = ?'); args.push(String(req.query.channel)); }
  if (req.query.reported === '1') where.push(`EXISTS (SELECT 1 FROM video_reports r WHERE r.video_id = v.id AND r.status = 'open')`);
  if (req.query.age === '1') where.push('v.age_restricted = 1');
  const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const sort = { views: 'v.views DESC', reports: 'open_reports DESC, v.created_at DESC', likes: 'v.likes DESC' }[req.query.sort] || 'v.created_at DESC';
  const total = db.prepare(`SELECT COUNT(*) n FROM videos v JOIN channels c ON c.id = v.channel_id${w}`).get(...args).n;
  res.json(pageOut(db.prepare(`${ADMIN_VIDEO}${w} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset).map(videoRow), p, total));
});

const getAdminVideo = (id) => db.prepare(`${ADMIN_VIDEO} WHERE v.id = ?`).get(id);

admin.post('/videos/:id/remove', (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v) return res.status(404).end();
  const reason = clean(req.body.reason, 300) || 'Removed for violating the community guidelines';
  db.prepare(`UPDATE videos SET status = 'removed', removed_reason = ? WHERE id = ?`).run(reason, v.id);
  if (v.status !== 'removed') { videoRemoved(v.id, reason); audit(req, 'video_remove', 'video', v.id, v.title, reason); }
  db.prepare(`UPDATE video_reports SET status = 'resolved', resolved_at = ? WHERE video_id = ? AND status = 'open'`).run(now(), v.id);
  res.json(videoRow(getAdminVideo(v.id)));
});

admin.post('/videos/:id/restore', (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v || v.status !== 'removed') return res.status(404).end();
  if (fs.existsSync(path.join(videoDir(v.id), 'hls', 'master.m3u8'))) {
    db.prepare(`UPDATE videos SET status = 'ready', removed_reason = NULL WHERE id = ?`).run(v.id);
  } else {
    db.prepare(`UPDATE videos SET status = 'processing', progress = 0, removed_reason = NULL WHERE id = ?`).run(v.id);
    enqueue(v.id);
  }
  audit(req, 'video_restore', 'video', v.id, v.title);
  res.json(videoRow(getAdminVideo(v.id)));
});

admin.post('/videos/:id/retry', requireAdmin, (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v || v.status !== 'failed') return res.status(404).end();
  if (!v.source || !fs.existsSync(path.join(videoDir(v.id), v.source))) return res.status(400).json({ error: 'no_source', message: 'The original upload is gone, so it can’t be processed again.' });
  db.prepare(`UPDATE videos SET status = 'processing', progress = 0, error = NULL WHERE id = ?`).run(v.id);
  enqueue(v.id);
  res.json(videoRow(getAdminVideo(v.id)));
});

admin.delete('/videos/:id', requireAdmin, (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v) return res.status(404).end();
  audit(req, 'video_delete', 'video', v.id, v.title);
  db.prepare('DELETE FROM videos WHERE id = ?').run(v.id);
  fs.rm(videoDir(v.id), { recursive: true, force: true }, () => {});
  res.json({ ok: true });
});

// ---------------------------------------------------------------- 18+ restriction

/** Set or clear the 18+ restriction with a note: { restricted, note }. Ends any pending review; later scans keep it. */
admin.post('/videos/:id/age', async (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v) return res.status(404).end();
  const on = !!req.body.restricted;
  const note = clean(req.body.note, 500);
  if (on) await makeBlurThumb(v.id); // before the restriction, so viewers who can't watch always get a thumbnail
  db.prepare(`UPDATE videos SET age_restricted = ?, age_source = 'moderator', age_note = ?, age_at = ?, age_review = NULL, age_review_note = NULL WHERE id = ?`)
    .run(on ? 1 : 0, note || (on ? 'Age-restricted by a moderator' : 'Reviewed by a moderator: suitable for everyone'), now(), v.id);
  if (on !== !!v.age_restricted) ageDecision(v.id, on, note);
  audit(req, on ? 'age_restrict' : 'age_clear', 'video', v.id, v.title, note || (v.age_review ? `review: ${v.age_review}` : ''));
  res.json(videoRow(getAdminVideo(v.id)));
});

/** Keep things as they are and close the review (e.g. a borderline scan that's fine, or a creator's appeal turned down). */
admin.post('/videos/:id/age/dismiss', (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v || !v.age_review) return res.status(404).end();
  // Marked as a moderator's decision, so later scans don't send it back to the queue or restrict it.
  db.prepare(`UPDATE videos SET age_review = NULL, age_review_note = NULL, age_source = 'moderator', age_at = ? WHERE id = ?`).run(now(), v.id);
  if (v.age_review === 'appeal' && v.age_restricted) ageDecision(v.id, true, clean(req.body.note, 500), true);
  audit(req, v.age_restricted ? 'age_keep' : 'age_ok', 'video', v.id, v.title, clean(req.body.note, 500) || `review: ${v.age_review}`);
  res.json(videoRow(getAdminVideo(v.id)));
});

/** Moderators' queue: borderline scans, and restrictions the creator asked to have reviewed. */
admin.get('/age-reviews', (req, res) => {
  const rows = db.prepare(`${ADMIN_VIDEO} WHERE v.age_review IS NOT NULL AND v.status != 'removed' ORDER BY v.age_review_at ASC LIMIT 200`).all();
  const frames = db.prepare('SELECT at, porn, hentai, sexy FROM video_nsfw_frames WHERE video_id = ? ORDER BY (porn + hentai) DESC LIMIT 5');
  res.json(rows.map((v) => ({ ...videoRow(v), thumb: v.thumb, top_frames: frames.all(v.id) })));
});

/** Scan one video again now (e.g. after it was edited). */
admin.post('/videos/:id/scan', async (req, res) => {
  const v = getAdminVideo(req.params.id);
  if (!v) return res.status(404).end();
  const r = await queueScan(v.id, { force: true, manual: true });
  res.json({ result: r, video: videoRow(getAdminVideo(v.id)) });
});

// ---------------------------------------------------------------- comments

const ADMIN_COMMENT = `SELECT cm.*, u.name AS u_name, u.email AS u_email, v.title AS v_title, v.id AS v_id FROM comments cm
  JOIN users u ON u.id = cm.user_id JOIN videos v ON v.id = cm.video_id`;
const commentRow = (c) => ({ id: c.id, text: c.text, hidden: !!c.hidden, created_at: c.created_at, likes: c.likes, parent_id: c.parent_id,
  author: { id: c.user_id, name: c.u_name, email: c.u_email }, video: { id: c.v_id, title: c.v_title } });

admin.get('/comments', (req, res) => {
  const p = paging(req);
  const where = [];
  const args = [];
  if (req.query.q) { where.push(`(cm.text LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\' OR v.id = ?)`); args.push(like(req.query.q), like(req.query.q), like(req.query.q), String(req.query.q)); }
  if (req.query.hidden === '1') where.push('cm.hidden = 1');
  const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM comments cm JOIN users u ON u.id = cm.user_id JOIN videos v ON v.id = cm.video_id${w}`).get(...args).n;
  res.json(pageOut(db.prepare(`${ADMIN_COMMENT}${w} ORDER BY cm.created_at DESC LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset).map(commentRow), p, total));
});

// action: hide (only its author and staff still see it) | restore
admin.post('/comments/:id', (req, res) => {
  const c = db.prepare(`${ADMIN_COMMENT} WHERE cm.id = ?`).get(req.params.id);
  if (!c || !['hide', 'restore'].includes(req.body.action)) return res.status(c ? 400 : 404).end();
  db.prepare('UPDATE comments SET hidden = ? WHERE id = ?').run(req.body.action === 'hide' ? 1 : 0, c.id);
  audit(req, `comment_${req.body.action}`, 'comment', c.id, `${c.u_name} on "${c.v_title}"`, c.text.slice(0, 200));
  res.json(commentRow(db.prepare(`${ADMIN_COMMENT} WHERE cm.id = ?`).get(c.id)));
});

admin.delete('/comments/:id', (req, res) => {
  const c = db.prepare(`${ADMIN_COMMENT} WHERE cm.id = ?`).get(req.params.id);
  if (!c) return res.status(404).end();
  const removed = 1 + (c.parent_id ? 0 : c.reply_count);
  db.prepare('DELETE FROM comments WHERE id = ?').run(c.id);
  if (c.parent_id) db.prepare('UPDATE comments SET reply_count = MAX(0, reply_count - 1) WHERE id = ?').run(c.parent_id);
  db.prepare('UPDATE videos SET comment_count = MAX(0, comment_count - ?) WHERE id = ?').run(removed, c.video_id);
  audit(req, 'comment_delete', 'comment', c.id, `${c.u_name} on "${c.v_title}"`, c.text.slice(0, 200));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- reports

admin.get('/reports', (req, res) => {
  const status = ['open', 'resolved', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
  const rows = db.prepare(`SELECT r.*, u.name AS reporter_name, u.email AS reporter_email FROM video_reports r LEFT JOIN users u ON u.id = r.user_id
    WHERE r.status = ? ORDER BY r.created_at DESC LIMIT 300`).all(status);
  const videos = new Map();
  res.json(rows.map((r) => {
    if (!videos.has(r.video_id)) { const v = getAdminVideo(r.video_id); videos.set(r.video_id, v ? videoRow(v) : null); }
    return { id: r.id, reason: r.reason, details: r.details, status: r.status, created_at: r.created_at, resolved_at: r.resolved_at,
      reporter: r.user_id ? { id: r.user_id, name: r.reporter_name, email: r.reporter_email } : null, video: videos.get(r.video_id) };
  }));
});

// action: dismiss (keep the video), resolve (dealt with), or remove (take the video down; resolves all its reports)
admin.post('/reports/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM video_reports WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).end();
  const action = req.body.action;
  if (action === 'remove') {
    const reason = clean(req.body.reason, 300) || `Removed after a report: ${r.reason}`;
    const was = db.prepare('SELECT status FROM videos WHERE id = ?').get(r.video_id)?.status;
    db.prepare(`UPDATE videos SET status = 'removed', removed_reason = ? WHERE id = ?`).run(reason, r.video_id);
    if (was && was !== 'removed') { videoRemoved(r.video_id, reason); audit(req, 'video_remove', 'video', r.video_id, '', reason); }
    db.prepare(`UPDATE video_reports SET status = 'resolved', resolved_at = ? WHERE video_id = ? AND status = 'open'`).run(now(), r.video_id);
  } else if (action === 'dismiss' || action === 'resolve') {
    db.prepare('UPDATE video_reports SET status = ?, resolved_at = ? WHERE id = ?').run(action === 'dismiss' ? 'dismissed' : 'resolved', now(), r.id);
  } else return res.status(400).json({ error: 'bad_action' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- live

admin.get('/live', requireAdmin, (req, res) => {
  const rows = db.prepare(`SELECT s.*, c.handle, c.name AS ch_name FROM live_streams s JOIN channels c ON c.id = s.channel_id
    WHERE s.status = 'live' OR s.started_at > ? ORDER BY s.status = 'live' DESC, s.started_at DESC LIMIT 100`).all(now() - 7 * 864e5);
  res.json(rows.map((s) => ({ id: s.id, title: s.title, status: s.status, started_at: s.started_at, ended_at: s.ended_at,
    viewers: viewerCount(s.id), peak_viewers: s.peak_viewers, vod_video_id: s.vod_video_id, channel: { id: s.channel_id, handle: s.handle, name: s.ch_name } })));
});

admin.post('/live/:id/end', requireAdmin, (req, res) => {
  const s = db.prepare(`SELECT * FROM live_streams WHERE id = ? AND status = 'live'`).get(req.params.id);
  if (!s) return res.status(404).end();
  endStream(s.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- users

admin.get('/users', requireAdmin, (req, res) => {
  const p = paging(req);
  const args = req.query.q ? Array(2).fill(like(req.query.q)) : [];
  const w = req.query.q ? ` WHERE u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\'` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM users u${w}`).get(...args).n;
  const rows = db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM channels c WHERE c.user_id = u.id) AS channels,
    (SELECT handle FROM channels c WHERE c.user_id = u.id AND c.is_primary = 1) AS handle,
    (SELECT COUNT(*) FROM videos v JOIN channels c ON c.id = v.channel_id WHERE c.user_id = u.id) AS videos,
    (SELECT COUNT(*) FROM comments cm WHERE cm.user_id = u.id) AS comments
    FROM users u${w} ORDER BY u.created_at DESC LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset);
  res.json(pageOut(rows.map((u) => ({ id: u.id, name: u.name, email: u.email, picture: u.picture, handle: u.handle, is_admin: !!u.is_admin, role: roleOf(u),
    channels: u.channels, videos: u.videos, comments: u.comments, created_at: u.created_at })), p, total));
});

// ---------------------------------------------------------------- roles

const userRow = (u) => ({ id: u.id, name: u.name, email: u.email, picture: u.picture, role: roleOf(u), handle: u.handle });
const USER_SELECT = 'SELECT u.*, (SELECT handle FROM channels c WHERE c.user_id = u.id AND c.is_primary = 1) AS handle FROM users u';

/** Everyone with a role: server owners (Mirai Account admins), then Tsunami admins and moderators. */
admin.get('/roles', requireAdmin, (req, res) => {
  const rows = db.prepare(`${USER_SELECT} WHERE u.is_admin = 1 OR u.role IN ('admin', 'moderator') ORDER BY u.is_admin DESC, u.role = 'admin' DESC, u.name COLLATE NOCASE`).all();
  res.json(rows.map(userRow));
});

/** PUT { role: 'admin' | 'moderator' | null, note } — server owners' role comes from Mirai Account and can't change here. */
admin.put('/roles/:userId', requireAdmin, (req, res) => {
  const u = db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(Number(req.params.userId));
  if (!u) return res.status(404).json({ error: 'not_found', message: 'No such person. They need to sign in to Tsunami once first.' });
  if (u.is_admin) return res.status(400).json({ error: 'owner', message: 'Server owners are admins in Mirai Account and can’t be changed here.' });
  const role = ['admin', 'moderator'].includes(req.body.role) ? req.body.role : null;
  const old = u.role && ['admin', 'moderator'].includes(u.role) ? u.role : null;
  if (role === old) return res.json(userRow(u));
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, u.id);
  audit(req, role ? 'role_grant' : 'role_remove', 'user', u.id, `${u.name}${u.email ? ` (${u.email})` : ''}`,
    `${old || 'no role'} → ${role || 'no role'}${clean(req.body.note, 300) ? ` · ${clean(req.body.note, 300)}` : ''}`);
  roleChanged(u.id, role, old, req.user.name);
  res.json(userRow(db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(u.id)));
});

/** The audit list: newest first; ?kind=roles for role changes only. */
admin.get('/audit', requireAdmin, (req, res) => {
  const p = paging(req);
  const w = req.query.kind === 'roles' ? ` WHERE action IN ('role_grant', 'role_remove')` : '';
  const total = db.prepare(`SELECT COUNT(*) n FROM audit_log${w}`).get().n;
  res.json(pageOut(db.prepare(`SELECT * FROM audit_log${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(p.limit, p.offset), p, total));
});

// ---------------------------------------------------------------- settings and jobs

admin.get('/settings', requireAdmin, (req, res) => {
  res.json({ settings: allSettings(), enhanced: enhancedStorage(), model: modelInfo(), scan: scanQueue(), queue: queueState() });
});

admin.patch('/settings', requireAdmin, (req, res) => {
  const before = allSettings();
  const after = saveSettings(req.body || {});
  const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
  if (changed.length) audit(req, 'settings', 'server', 'settings', 'Settings', changed.map((k) => `${k}: ${before[k]} → ${after[k]}`).join(', '));
  res.json({ settings: after });
});

/** Background jobs for videos uploaded before a feature existed. */
admin.post('/jobs/:job(scan|enhance|subtitles|storyboard)', requireAdmin, async (req, res) => {
  const job = req.params.job;
  if (job === 'scan') {
    const n = scanExisting({ force: !!req.body.all });
    audit(req, 'job_scan', 'server', 'jobs', '18+ check', `${n} video(s)`);
    return res.json({ queued: n, message: n ? `Checking ${n} video${n === 1 ? '' : 's'} in the background.` : 'Every video has been checked already.' });
  }
  if (job === 'storyboard') {
    // Seek-bar previews come from the stored renditions, so the original upload isn't needed.
    const rows = db.prepare(`SELECT id FROM videos WHERE status = 'ready' AND storyboard IS NULL AND duration > 0 ORDER BY published_at DESC`).all();
    for (const v of rows) enqueue(v.id, 'storyboard');
    audit(req, 'job_storyboard', 'server', 'jobs', 'Seek-bar previews', `${rows.length} video(s)`);
    return res.json({ queued: rows.length, message: rows.length ? `Making seek-bar previews for ${rows.length} video${rows.length === 1 ? '' : 's'} in the background.` : 'Every video has seek-bar previews already.' });
  }
  const rows = db.prepare(`SELECT * FROM videos WHERE status = 'ready' ${job === 'enhance' ? 'AND enhanced IS NULL' : ''} ORDER BY published_at DESC`).all();
  let queued = 0;
  let noSource = 0;
  for (const v of rows) {
    if (!hasOriginal(v)) { noSource++; continue; }
    if (job === 'enhance') {
      if (enhancedFor(v.width, v.height).length) { enqueue(v.id, 'enhance'); queued++; }
    } else {
      // Quick (no re-encoding), so it runs right here, one video after another.
      try { const src = path.join(videoDir(v.id), v.source); await extractSubtitles(v.id, src, await probe(src)); queued++; } catch { /* unreadable file */ }
    }
  }
  audit(req, `job_${job}`, 'server', 'jobs', job === 'enhance' ? 'Enhanced bitrate' : 'Embedded subtitles', `${queued} video(s)`);
  const skipped = noSource ? ` ${noSource} skipped: the original upload isn’t kept.` : '';
  res.json({ queued, skipped: noSource, message: job === 'enhance'
    ? `${queued ? `Making enhanced copies of ${queued} video${queued === 1 ? '' : 's'} in the background.` : 'No videos need an enhanced copy.'}${skipped}`
    : `Checked ${queued} video${queued === 1 ? '' : 's'} for subtitles.${skipped}` });
});
