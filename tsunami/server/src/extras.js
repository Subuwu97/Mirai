// Viewer- and creator-facing additions: switching between your channels, reporting videos,
// subtitles, and channel memberships (levels, joining, members-only chat).
import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR } from './config.js';
import { db, now, newId } from './db.js';
import { requireUser } from './auth.js';
import { toVtt, subtitlePath, languageName } from './media.js';
import { getVideo, memberLevel } from './api.js';
import { channelChanged } from './stats.js';
import { notifier, memberJoined } from './notify.js';

export const extras = express.Router();

// The bell: notifications from every app, kept by Mirai Account.
notifier.routes(extras, { subOf: (req) => req.user?.sub });

const clean = (s, max) => String(s ?? '').replace(/\u0000/g, '').trim().slice(0, max);
const ownsVideo = (req, v) => !!(req.user && v && v.ch_user === req.user.id);

// ---------------------------------------------------------------- channel switcher (brand channels)

extras.post('/channel/switch', requireUser, (req, res) => {
  const c = db.prepare('SELECT * FROM channels WHERE id = ? AND user_id = ?').get(String(req.body.channel_id || ''), req.user.id);
  if (!c) return res.status(404).json({ error: 'not_found', message: "That channel isn't yours." });
  db.prepare('UPDATE users SET active_channel = ? WHERE id = ?').run(c.is_primary ? null : c.id, req.user.id);
  res.json({ ok: true, channel: { id: c.id, handle: c.handle, name: c.name } });
});

// ---------------------------------------------------------------- reports

export const REPORT_REASONS = ['Spam or misleading', 'Sexual content', 'Violent or repulsive content', 'Hateful or abusive content',
  'Harassment or bullying', 'Harmful or dangerous acts', 'Child abuse', 'Infringes my rights', 'Captions issue', 'Other'];

extras.get('/report-reasons', (req, res) => res.json(REPORT_REASONS));

extras.post('/videos/:id/report', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!v || v.status !== 'ready') return res.status(404).end();
  const reason = REPORT_REASONS.includes(req.body.reason) ? req.body.reason : null;
  if (!reason) return res.status(400).json({ error: 'bad_reason', message: 'Pick a reason.' });
  // One open report per person per video; a second one updates the first.
  const open = db.prepare(`SELECT id FROM video_reports WHERE video_id = ? AND user_id = ? AND status = 'open'`).get(v.id, req.user.id);
  if (open) db.prepare('UPDATE video_reports SET reason = ?, details = ?, created_at = ? WHERE id = ?').run(reason, clean(req.body.details, 1000), now(), open.id);
  else db.prepare('INSERT INTO video_reports (video_id, user_id, reason, details, created_at) VALUES (?,?,?,?,?)').run(v.id, req.user.id, reason, clean(req.body.details, 1000), now());
  res.status(201).json({ ok: true });
});

// ---------------------------------------------------------------- subtitles

const subUpload = multer({
  dest: path.join(MEDIA_DIR, 'tmp'),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, /\.(srt|vtt|ass|ssa)$/i.test(file.originalname)),
});
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

const subOut = (v, t) => ({ id: t.id, lang: t.lang, label: t.label, source: t.source, default: !!t.is_default, forced: !!t.forced, url: `/media/videos/${v.id}/subs/${t.id}.vtt` });

extras.get('/videos/:id/subtitles', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!ownsVideo(req, v)) return res.status(404).end();
  res.json(db.prepare('SELECT * FROM video_subtitles WHERE video_id = ? ORDER BY is_default DESC, lang').all(v.id).map((t) => subOut(v, t)));
});

extras.post('/videos/:id/subtitles', requireUser, subUpload.single('file'), async (req, res) => {
  const v = getVideo(req.params.id);
  const tmp = req.file?.path;
  const done = () => tmp && fs.rm(tmp, { force: true }, () => {});
  if (!ownsVideo(req, v)) { done(); return res.status(404).end(); }
  if (!req.file) return res.status(400).json({ error: 'no_file', message: 'Choose an .srt, .vtt or .ass subtitle file.' });
  const lang = clean(req.body.lang, 20) || 'en';
  if (!LANG_RE.test(lang)) { done(); return res.status(400).json({ error: 'bad_lang', message: 'Use a language code like en, ja or pt-BR.' }); }
  const id = newId();
  try {
    // ffmpeg picks the input format from the extension, so keep it on the temp file.
    const named = `${tmp}${path.extname(req.file.originalname).toLowerCase()}`;
    fs.renameSync(tmp, named);
    try { await toVtt(named, subtitlePath(v.id, id)); } finally { fs.rm(named, { force: true }, () => {}); }
    if (!fs.statSync(subtitlePath(v.id, id)).size) throw new Error('No cues found in that file');
  } catch (e) {
    fs.rm(subtitlePath(v.id, id), { force: true }, () => {});
    return res.status(400).json({ error: 'bad_subtitles', message: `Couldn't read those subtitles (${e.message.split('\n')[0].slice(0, 120)}).` });
  }
  const label = clean(req.body.label, 60) || languageName(lang);
  db.prepare(`INSERT INTO video_subtitles (id, video_id, lang, label, source, created_at) VALUES (?,?,?,?, 'upload', ?)`).run(id, v.id, lang, label, now());
  res.status(201).json(subOut(v, db.prepare('SELECT * FROM video_subtitles WHERE id = ?').get(id)));
});

extras.patch('/videos/:id/subtitles/:sid', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!ownsVideo(req, v)) return res.status(404).end();
  const t = db.prepare('SELECT * FROM video_subtitles WHERE id = ? AND video_id = ?').get(req.params.sid, v.id);
  if (!t) return res.status(404).end();
  const lang = req.body.lang !== undefined && LANG_RE.test(clean(req.body.lang, 20)) ? clean(req.body.lang, 20) : t.lang;
  db.prepare('UPDATE video_subtitles SET lang = ?, label = ? WHERE id = ?').run(lang, clean(req.body.label, 60) || t.label, t.id);
  res.json(subOut(v, db.prepare('SELECT * FROM video_subtitles WHERE id = ?').get(t.id)));
});

extras.delete('/videos/:id/subtitles/:sid', requireUser, (req, res) => {
  const v = getVideo(req.params.id);
  if (!ownsVideo(req, v)) return res.status(404).end();
  const info = db.prepare('DELETE FROM video_subtitles WHERE id = ? AND video_id = ?').run(req.params.sid, v.id);
  if (info.changes) fs.rm(subtitlePath(v.id, req.params.sid), { force: true }, () => {});
  res.json({ ok: !!info.changes });
});

// ---------------------------------------------------------------- memberships
// Like YouTube's "Join": a channel offers levels (each with perks and a badge colour); members get a badge
// next to their name in comments and chat, members-only videos, and members-only live chat. This server
// doesn't process payments, so joining is free unless the operator adds a payment step in front of /join.

const tierOut = (t) => ({ id: t.id, name: t.name, perks: t.perks, color: t.color, position: t.position, price: t.price, active: !!t.active,
  members: db.prepare('SELECT COUNT(*) n FROM memberships WHERE tier_id = ?').get(t.id).n });
const findChannel = (key) => db.prepare('SELECT * FROM channels WHERE id = ? OR handle = ?').get(key, String(key).replace(/^@/, ''));

extras.get('/channels/:key/memberships', (req, res) => {
  const c = findChannel(req.params.key);
  if (!c) return res.status(404).end();
  const tiers = db.prepare('SELECT * FROM membership_tiers WHERE channel_id = ? AND active = 1 ORDER BY position').all(c.id).map(tierOut);
  const mine = req.user && db.prepare('SELECT m.tier_id, m.joined_at FROM memberships m WHERE m.user_id = ? AND m.channel_id = ?').get(req.user.id, c.id);
  res.json({ channel: { id: c.id, name: c.name, handle: c.handle, avatar: c.avatar }, tiers, membership: mine || null,
    members_chat: !!c.members_chat, is_owner: !!(req.user && c.user_id === req.user.id) });
});

extras.post('/channels/:key/join', requireUser, (req, res) => {
  const c = findChannel(req.params.key);
  if (!c || c.status === 'suspended') return res.status(404).end();
  if (c.user_id === req.user.id) return res.status(400).json({ error: 'own_channel', message: "You can't join your own channel." });
  const tier = db.prepare('SELECT * FROM membership_tiers WHERE id = ? AND channel_id = ? AND active = 1').get(String(req.body.tier_id || ''), c.id);
  if (!tier) return res.status(400).json({ error: 'bad_tier', message: 'Pick a membership level.' });
  const existing = db.prepare('SELECT joined_at FROM memberships WHERE user_id = ? AND channel_id = ?').get(req.user.id, c.id);
  // Changing level keeps your "member for N months" time.
  db.prepare('INSERT OR REPLACE INTO memberships (channel_id, user_id, tier_id, joined_at) VALUES (?,?,?,?)').run(c.id, req.user.id, tier.id, existing?.joined_at || now());
  if (!existing) memberJoined(c.id, req.user.id, tier.name);
  // Members are subscribed too, as on YouTube.
  db.prepare('INSERT OR IGNORE INTO subscriptions (user_id, channel_id, created_at) VALUES (?,?,?)').run(req.user.id, c.id, now());
  channelChanged(c.id);
  res.json({ ok: true, member_level: memberLevel(req.user.id, c.id), tier: tierOut(tier) });
});

extras.delete('/channels/:key/join', requireUser, (req, res) => {
  const c = findChannel(req.params.key);
  if (!c) return res.status(404).end();
  db.prepare('DELETE FROM memberships WHERE user_id = ? AND channel_id = ?').run(req.user.id, c.id);
  channelChanged(c.id);
  res.json({ ok: true, member_level: 0 });
});

// Studio: levels, the member list, and members-only chat for the channel you're working as.
extras.get('/studio/memberships', requireUser, (req, res) => {
  const c = req.channel;
  const tiers = db.prepare('SELECT * FROM membership_tiers WHERE channel_id = ? ORDER BY position').all(c.id).map(tierOut);
  const members = db.prepare(`SELECT m.joined_at, m.tier_id, u.id AS uid, COALESCE(pc.name, u.name) AS name, COALESCE(pc.avatar, u.picture) AS avatar, pc.handle
    FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN channels pc ON pc.user_id = u.id AND pc.is_primary = 1
    WHERE m.channel_id = ? ORDER BY m.joined_at DESC LIMIT 500`).all(c.id)
    .map((m) => ({ name: m.name, avatar: m.avatar, handle: m.handle, tier_id: m.tier_id, joined_at: m.joined_at }));
  res.json({ tiers, members, members_chat: !!c.members_chat,
    members_videos: db.prepare(`SELECT COUNT(*) n FROM videos WHERE channel_id = ? AND visibility = 'members'`).get(c.id).n });
});

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
extras.post('/studio/memberships/tiers', requireUser, (req, res) => {
  const c = req.channel;
  const name = clean(req.body.name, 40);
  if (!name) return res.status(400).json({ error: 'bad_name', message: 'Give the level a name.' });
  if (db.prepare('SELECT COUNT(*) n FROM membership_tiers WHERE channel_id = ?').get(c.id).n >= 6) {
    return res.status(400).json({ error: 'too_many', message: 'A channel can have up to 6 levels.' });
  }
  const pos = (db.prepare('SELECT MAX(position) m FROM membership_tiers WHERE channel_id = ?').get(c.id).m || 0) + 1;
  const id = newId();
  db.prepare('INSERT INTO membership_tiers (id, channel_id, name, perks, color, position, price, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, c.id, name, clean(req.body.perks, 1000), COLOR_RE.test(req.body.color) ? req.body.color : '#4b55c9', pos, clean(req.body.price, 30), now());
  res.status(201).json(tierOut(db.prepare('SELECT * FROM membership_tiers WHERE id = ?').get(id)));
});

extras.patch('/studio/memberships/tiers/:id', requireUser, (req, res) => {
  const t = db.prepare('SELECT * FROM membership_tiers WHERE id = ? AND channel_id = ?').get(req.params.id, req.channel.id);
  if (!t) return res.status(404).end();
  const b = req.body;
  db.prepare('UPDATE membership_tiers SET name = ?, perks = ?, color = ?, price = ?, active = ? WHERE id = ?').run(
    clean(b.name, 40) || t.name, b.perks !== undefined ? clean(b.perks, 1000) : t.perks, COLOR_RE.test(b.color) ? b.color : t.color,
    b.price !== undefined ? clean(b.price, 30) : t.price, b.active === undefined ? t.active : (b.active ? 1 : 0), t.id);
  res.json(tierOut(db.prepare('SELECT * FROM membership_tiers WHERE id = ?').get(t.id)));
});

extras.delete('/studio/memberships/tiers/:id', requireUser, (req, res) => {
  const t = db.prepare('SELECT * FROM membership_tiers WHERE id = ? AND channel_id = ?').get(req.params.id, req.channel.id);
  if (!t) return res.status(404).end();
  // A level that has members is retired (hidden from new joiners) rather than deleted, so nobody loses their membership.
  if (db.prepare('SELECT 1 FROM memberships WHERE tier_id = ?').get(t.id)) {
    db.prepare('UPDATE membership_tiers SET active = 0 WHERE id = ?').run(t.id);
    return res.json({ ok: true, retired: true });
  }
  db.prepare('DELETE FROM membership_tiers WHERE id = ?').run(t.id);
  // Keep positions 1..n so members-only "level N and up" stays meaningful.
  db.prepare('SELECT id FROM membership_tiers WHERE channel_id = ? ORDER BY position').all(req.channel.id)
    .forEach((x, i) => db.prepare('UPDATE membership_tiers SET position = ? WHERE id = ?').run(i + 1, x.id));
  res.json({ ok: true });
});

extras.patch('/studio/memberships', requireUser, (req, res) => {
  if (req.body.members_chat !== undefined) db.prepare('UPDATE channels SET members_chat = ? WHERE id = ?').run(req.body.members_chat ? 1 : 0, req.channel.id);
  res.json({ ok: true, members_chat: !!db.prepare('SELECT members_chat FROM channels WHERE id = ?').get(req.channel.id).members_chat });
});
