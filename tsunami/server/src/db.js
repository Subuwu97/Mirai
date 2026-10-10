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
  user_id          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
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

export const now = () => Date.now();
export const newId = (bytes = 8) => crypto.randomBytes(bytes).toString('base64url'); // 8 bytes -> 11 chars, like YouTube ids
export const newChannelId = () => 'UC' + crypto.randomBytes(16).toString('base64url');
export const newStreamKey = () => 'tsu_' + crypto.randomBytes(18).toString('base64url');

setInterval(() => db.prepare('DELETE FROM view_log WHERE at < ?').run(now() - 6 * 3600e3), 30 * 60e3).unref();
