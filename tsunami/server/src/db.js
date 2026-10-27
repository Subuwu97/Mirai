import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'tsunami.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  sub           TEXT NOT NULL UNIQUE,      -- account id from the SSO server
  email         TEXT,
  name          TEXT NOT NULL,
  picture       TEXT,
  refresh_token TEXT,
  session_ver   INTEGER NOT NULL DEFAULT 1,
  last_sync     INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id               TEXT PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  handle           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  avatar           TEXT,                 -- custom upload; falls back to account picture
  banner           TEXT,
  stream_key       TEXT NOT NULL UNIQUE,
  live_title       TEXT NOT NULL DEFAULT '',
  live_description TEXT NOT NULL DEFAULT '',
  live_category    TEXT NOT NULL DEFAULT 'Gaming',
  created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS videos (
  id             TEXT PRIMARY KEY,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  category       TEXT NOT NULL DEFAULT 'Entertainment',
  visibility     TEXT NOT NULL DEFAULT 'public',  -- public | unlisted | private
  is_short       INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'processing', -- processing | ready | failed
  progress       REAL NOT NULL DEFAULT 0,
  error          TEXT,
  source         TEXT,
  duration       REAL NOT NULL DEFAULT 0,
  width          INTEGER NOT NULL DEFAULT 0,
  height         INTEGER NOT NULL DEFAULT 0,
  thumb          TEXT,
  views          INTEGER NOT NULL DEFAULT 0,
  likes          INTEGER NOT NULL DEFAULT 0,
  dislikes       INTEGER NOT NULL DEFAULT 0,
  comment_count  INTEGER NOT NULL DEFAULT 0,
  live_stream_id TEXT,
  created_at     INTEGER NOT NULL,
  published_at   INTEGER
);
CREATE INDEX IF NOT EXISTS videos_channel ON videos(channel_id, published_at);
CREATE INDEX IF NOT EXISTS videos_feed ON videos(status, visibility, is_short, published_at);

CREATE TABLE IF NOT EXISTS video_ratings (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  value    INTEGER NOT NULL,          -- 1 like, -1 dislike
  at       INTEGER NOT NULL,
  PRIMARY KEY (user_id, video_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id    TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id   INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  likes       INTEGER NOT NULL DEFAULT 0,
  reply_count INTEGER NOT NULL DEFAULT 0,
  pinned      INTEGER NOT NULL DEFAULT 0,
  hearted     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  edited_at   INTEGER
);
CREATE INDEX IF NOT EXISTS comments_video ON comments(video_id, parent_id, created_at);

CREATE TABLE IF NOT EXISTS comment_likes (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, comment_id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, channel_id)
);

CREATE TABLE IF NOT EXISTS playlists (
  id          TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'private',
  kind        TEXT NOT NULL DEFAULT 'user',   -- user | watch_later
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id    TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position    REAL NOT NULL,
  added_at    INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, video_id)
);

CREATE TABLE IF NOT EXISTS history (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  progress   REAL NOT NULL DEFAULT 0,
  watched_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, video_id)
);
CREATE INDEX IF NOT EXISTS history_user ON history(user_id, watched_at);

CREATE TABLE IF NOT EXISTS view_log (
  video_id TEXT NOT NULL,
  viewer   TEXT NOT NULL,
  at       INTEGER NOT NULL,
  PRIMARY KEY (video_id, viewer)
);

CREATE TABLE IF NOT EXISTS live_streams (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  category      TEXT NOT NULL DEFAULT 'Gaming',
  status        TEXT NOT NULL DEFAULT 'live',   -- live | ended
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  peak_viewers  INTEGER NOT NULL DEFAULT 0,
  vod_video_id  TEXT
);

CREATE TABLE IF NOT EXISTS live_chat (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  stream_id  TEXT NOT NULL REFERENCES live_streams(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS live_chat_stream ON live_chat(stream_id, id);
`);

// ---------------------------------------------------------------- v2: admin, brand channels, reports, subtitles, music, memberships

function addColumn(table, col, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

// Channels used to be one per account (user_id UNIQUE). Brand channels (created by an admin and handed to
// an owner) need several per account, so the table is rebuilt once without that constraint.
if (/user_id\s+INTEGER NOT NULL UNIQUE/.test(db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'channels'`).get()?.sql || '')) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`
      CREATE TABLE channels_new (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        handle TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        avatar TEXT, banner TEXT, stream_key TEXT NOT NULL UNIQUE, live_title TEXT NOT NULL DEFAULT '',
        live_description TEXT NOT NULL DEFAULT '', live_category TEXT NOT NULL DEFAULT 'Gaming', created_at INTEGER NOT NULL
      );
      INSERT INTO channels_new SELECT id, user_id, handle, name, description, avatar, banner, stream_key, live_title, live_description, live_category, created_at FROM channels;
      DROP TABLE channels;
      ALTER TABLE channels_new RENAME TO channels;
    `);
  })();
  db.pragma('foreign_keys = ON');
}
addColumn('channels', 'is_primary', 'INTEGER NOT NULL DEFAULT 1'); // the account's own channel (comments and chat appear as it)
addColumn('channels', 'status', `TEXT NOT NULL DEFAULT 'active'`);  // active | suspended
addColumn('channels', 'status_reason', 'TEXT');
addColumn('channels', 'verified', 'INTEGER NOT NULL DEFAULT 0');
addColumn('channels', 'members_chat', 'INTEGER NOT NULL DEFAULT 0'); // members-only live chat
addColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');         // from Mirai Account (mirai_admin claim)
addColumn('users', 'active_channel', 'TEXT');                         // brand channel the person is working as
addColumn('videos', 'removed_reason', 'TEXT');                        // set when an admin takes a video down
addColumn('videos', 'members_tier', 'INTEGER');                       // members-only videos: lowest tier position allowed

db.exec(`
CREATE INDEX IF NOT EXISTS channels_user ON channels(user_id, is_primary);

CREATE TABLE IF NOT EXISTS video_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id    TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason      TEXT NOT NULL,
  details     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',   -- open | resolved | dismissed
  created_at  INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS reports_status ON video_reports(status, created_at);

CREATE TABLE IF NOT EXISTS video_subtitles (
  id         TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  lang       TEXT NOT NULL,                  -- BCP 47, e.g. en, ja, pt-BR
  label      TEXT NOT NULL,
  source     TEXT NOT NULL DEFAULT 'upload', -- upload | embedded
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subtitles_video ON video_subtitles(video_id);

-- "Music in this video": from the file's own tags, or entered by the creator.
CREATE TABLE IF NOT EXISTS video_music (
  video_id   TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  title      TEXT NOT NULL,
  artist     TEXT NOT NULL DEFAULT '',
  album      TEXT NOT NULL DEFAULT '',
  year       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'manual',  -- tags | manual | recognized
  PRIMARY KEY (video_id, position)
);

-- Channel memberships (YouTube "Join"): levels with perks, members, members-only videos and chat.
CREATE TABLE IF NOT EXISTS membership_tiers (
  id          TEXT PRIMARY KEY,
  channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  perks       TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '#4b55c9',
  position    INTEGER NOT NULL DEFAULT 1,      -- 1 = first level; higher levels include lower ones
  price       TEXT NOT NULL DEFAULT '',        -- shown to viewers; this server doesn't take payments
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tier_id     TEXT NOT NULL REFERENCES membership_tiers(id) ON DELETE CASCADE,
  joined_at   INTEGER NOT NULL,
  PRIMARY KEY (channel_id, user_id)
);
`);
addColumn('video_music', 'at_seconds', 'INTEGER'); // where the song starts in the video (recognized music)

// ---------------------------------------------------------------- v3: roles, 18+ restriction, enhanced bitrate, embedded subtitles

addColumn('users', 'role', 'TEXT');                                   // Tsunami role: admin | moderator (Mirai Account admins are always admins)
addColumn('users', 'birthdate', 'TEXT');                              // YYYY-MM-DD from Mirai Account (birthdate claim), for 18+ videos
addColumn('videos', 'age_restricted', 'INTEGER NOT NULL DEFAULT 0');
addColumn('videos', 'age_source', 'TEXT');                            // auto | creator | moderator
addColumn('videos', 'age_note', 'TEXT');                              // why: the scan result, or the moderator's note
addColumn('videos', 'age_at', 'INTEGER');
addColumn('videos', 'age_review', 'TEXT');                            // waiting for a moderator: borderline (scan) | appeal (creator asked)
addColumn('videos', 'age_review_note', 'TEXT');                       // what the creator wrote when asking for a review
addColumn('videos', 'age_review_at', 'INTEGER');
addColumn('videos', 'nsfw_score', 'REAL');                            // highest frame score (porn + hentai), 0..1
addColumn('videos', 'nsfw_scanned_at', 'INTEGER');
addColumn('videos', 'nsfw_error', 'TEXT');
addColumn('videos', 'nsfw_pending', 'INTEGER NOT NULL DEFAULT 0'); // a new upload still waiting for its 18+ check: gated like 18+
addColumn('videos', 'enhanced', 'TEXT');                              // JSON heights with an "Enhanced bitrate" copy, e.g. [1080]
addColumn('videos', 'picture_subs', 'TEXT');                          // JSON picture-based subtitle streams (PGS, DVD, DVB) that can't be shown
addColumn('video_subtitles', 'is_default', 'INTEGER NOT NULL DEFAULT 0'); // the file marked it default: picked automatically
addColumn('video_subtitles', 'forced', 'INTEGER NOT NULL DEFAULT 0');
addColumn('video_subtitles', 'stream_index', 'INTEGER');              // embedded: which subtitle stream of the original it came from
addColumn('comments', 'hidden', 'INTEGER NOT NULL DEFAULT 0');        // hidden by a moderator (kept, so it can be restored)
addColumn('videos', 'chapters', 'TEXT');                              // JSON [{start, title}] the creator set in Studio; NULL = from the description
addColumn('videos', 'storyboard', 'TEXT');                            // JSON seek-bar preview sprites: {interval, w, h, cols, rows, count, v}
// Per-stream options, set when a stream is started from another suite app (SoraLab's "Go live"); OBS streams use the defaults.
addColumn('live_streams', 'visibility', `TEXT NOT NULL DEFAULT 'public'`); // public | unlisted (link only) | private (owner and staff)
addColumn('live_streams', 'chat', 'INTEGER NOT NULL DEFAULT 1');          // 0 = chat turned off for this stream
addColumn('live_streams', 'members_chat', 'INTEGER');                     // members-only chat for this stream; NULL = the channel's setting
addColumn('live_streams', 'origin', 'TEXT');                              // which app started it (e.g. soralab); NULL = an RTMP encoder like OBS

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL                -- JSON
);

-- Per-frame scores from the 18+ scan (NSFWJS classes, 0..1). at = seconds into the video, -1 = the thumbnail.
CREATE TABLE IF NOT EXISTS video_nsfw_frames (
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  at       REAL NOT NULL,
  porn     REAL NOT NULL, hentai REAL NOT NULL, sexy REAL NOT NULL, neutral REAL NOT NULL, drawing REAL NOT NULL,
  PRIMARY KEY (video_id, at)
);

-- Who did what in the admin panel: role changes, 18+ decisions, takedowns, hidden comments.
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          INTEGER NOT NULL,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name  TEXT NOT NULL,
  action      TEXT NOT NULL,         -- role_grant | role_remove | age_restrict | age_clear | video_remove | ...
  target_type TEXT NOT NULL,         -- user | video | comment | channel
  target_id   TEXT NOT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS videos_age_review ON videos(age_review);
`);

export const now = () => Date.now();
export const newId = (bytes = 8) => crypto.randomBytes(bytes).toString('base64url'); // 8 bytes -> 11 chars, like YouTube ids
export const newChannelId = () => 'UC' + crypto.randomBytes(16).toString('base64url');
export const newStreamKey = () => 'tsu_' + crypto.randomBytes(18).toString('base64url');

setInterval(() => db.prepare('DELETE FROM view_log WHERE at < ?').run(now() - 6 * 3600e3), 30 * 60e3).unref();
