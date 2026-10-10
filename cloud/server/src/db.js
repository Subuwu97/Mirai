import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'cloud.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  sub          TEXT PRIMARY KEY,              -- account id from Mirai Account
  username     TEXT NOT NULL,
  name         TEXT NOT NULL,
  email        TEXT,
  picture      TEXT,
  root_id      TEXT,                          -- "My Drive"
  photos_id    TEXT,                          -- the Photos folder that Mirai Photos shows
  quota_bytes  INTEGER,                       -- NULL = server default
  settings     TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL
);

-- One row per signed-in web client (cloud, photos), so removing one under Connected apps signs out only that app.
CREATE TABLE IF NOT EXISTS sessions (
  sub           TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  client_id     TEXT NOT NULL,
  refresh_token TEXT,
  session_ver   INTEGER NOT NULL DEFAULT 1,
  last_sync     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sub, client_id)
);

CREATE TABLE IF NOT EXISTS files (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  parent_id    TEXT REFERENCES files(id) ON DELETE CASCADE,  -- NULL only for a user's root
  name         TEXT NOT NULL,
  is_folder    INTEGER NOT NULL DEFAULT 0,
  mime         TEXT,
  size         INTEGER NOT NULL DEFAULT 0,
  blob         TEXT,                          -- path under data/blobs
  sha256       TEXT,
  etag         TEXT NOT NULL,
  starred      INTEGER NOT NULL DEFAULT 0,
  description  TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  modified_at  INTEGER NOT NULL,              -- content time (kept from the uploader's file when known)
  updated_at   INTEGER NOT NULL,              -- any change (rename, move…)
  viewed_at    INTEGER,
  trashed_at   INTEGER,                       -- set on the item the user trashed and on everything inside it
  trash_root   INTEGER NOT NULL DEFAULT 0     -- 1 on the item the user actually trashed (what Trash lists)
);
CREATE INDEX IF NOT EXISTS files_parent ON files(parent_id, is_folder DESC, name);
CREATE INDEX IF NOT EXISTS files_owner ON files(owner, trashed_at);
CREATE INDEX IF NOT EXISTS files_recent ON files(owner, modified_at);
CREATE INDEX IF NOT EXISTS files_sha ON files(owner, sha256);
-- Names are unique (case-insensitively) inside a folder, so WebDAV paths are unambiguous.
CREATE UNIQUE INDEX IF NOT EXISTS files_unique_name ON files(parent_id, lower(name)) WHERE trashed_at IS NULL;

CREATE TABLE IF NOT EXISTS shares (
  id           TEXT PRIMARY KEY,
  file_id      TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,                 -- user | link
  grantee      TEXT,                          -- sub, for kind = user
  grantee_name TEXT,
  grantee_email TEXT,
  role         TEXT NOT NULL DEFAULT 'viewer', -- viewer | editor
  token        TEXT UNIQUE,                   -- for kind = link
  password_hash TEXT,
  expires_at   INTEGER,
  allow_download INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_file ON shares(file_id);
CREATE INDEX IF NOT EXISTS shares_grantee ON shares(grantee);

-- Mirai Photos: one row per image/video inside a user's Photos folder.
CREATE TABLE IF NOT EXISTS photos (
  file_id      TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  owner        TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  is_video     INTEGER NOT NULL DEFAULT 0,
  taken_at     INTEGER NOT NULL,
  width        INTEGER, height INTEGER, duration REAL,
  lat          REAL, lon REAL,
  city         TEXT, region TEXT, country TEXT,
  camera       TEXT,
  favorite     INTEGER NOT NULL DEFAULT 0,
  archived     INTEGER NOT NULL DEFAULT 0,
  state        TEXT NOT NULL DEFAULT 'pending', -- pending | ready | failed
  faces_state  TEXT NOT NULL DEFAULT 'pending', -- pending | done | skip
  indexed_at   INTEGER,
  sha256       TEXT                           -- content that was indexed
);
CREATE INDEX IF NOT EXISTS photos_timeline ON photos(owner, archived, taken_at DESC);
CREATE INDEX IF NOT EXISTS photos_place ON photos(owner, country, city);

CREATE TABLE IF NOT EXISTS albums (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  cover_id     TEXT REFERENCES files(id) ON DELETE SET NULL,
  share_token  TEXT UNIQUE,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS album_items (
  album_id     TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  file_id      TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  added_at     INTEGER NOT NULL,
  PRIMARY KEY (album_id, file_id)
);

CREATE TABLE IF NOT EXISTS people (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  name         TEXT NOT NULL DEFAULT '',
  hidden       INTEGER NOT NULL DEFAULT 0,
  cover_face   TEXT,
  centroid     BLOB,                          -- Float32Array, mean of member embeddings
  count        INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS faces (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  file_id      TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  person_id    TEXT REFERENCES people(id) ON DELETE SET NULL,
  box          TEXT NOT NULL,                 -- [x,y,w,h] as fractions of the image
  score        REAL,
  embedding    BLOB NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS faces_person ON faces(person_id);
CREATE INDEX IF NOT EXISTS faces_file ON faces(file_id);
`);

export const now = () => Date.now();
export const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('base64url');
export const json = (v, d = []) => { try { return JSON.parse(v); } catch { return d; } };
/** Portable relative path for files under DATA_DIR (always forward slashes). */
export const relPath = (abs) => path.relative(config.dataDir, abs).split(path.sep).join('/');
export const absPath = (rel) => path.join(config.dataDir, ...String(rel).split('/'));
