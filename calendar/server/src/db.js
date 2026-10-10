import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'calendar.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  sub        TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  name       TEXT NOT NULL,
  email      TEXT,
  picture    TEXT,
  settings   TEXT NOT NULL DEFAULT '{}',   -- { timezone, weekStart, defaultView, defaultCalendar }
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  sub           TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  client_id     TEXT NOT NULL,
  refresh_token TEXT,
  session_ver   INTEGER NOT NULL DEFAULT 1,
  last_sync     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sub, client_id)
);

-- Calendars (kind 'cal') and address books (kind 'card'); each is a CalDAV / CardDAV collection.
CREATE TABLE IF NOT EXISTS collections (
  id          TEXT PRIMARY KEY,
  owner       TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL,
  color       TEXT NOT NULL DEFAULT '#4b55c9',
  description TEXT NOT NULL DEFAULT '',
  timezone    TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  hidden      INTEGER NOT NULL DEFAULT 0,     -- unticked in the web app's list
  is_default  INTEGER NOT NULL DEFAULT 0,
  sync_seq    INTEGER NOT NULL DEFAULT 1,     -- RFC 6578 sync token; also the CTag
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS coll_owner ON collections(owner, kind);

-- Events / to-dos (iCalendar) and contacts (vCard), stored verbatim plus a few indexed fields.
CREATE TABLE IF NOT EXISTS objects (
  id          TEXT PRIMARY KEY,
  coll_id     TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  href        TEXT NOT NULL,                  -- resource name inside the collection, e.g. "uid.ics"
  uid         TEXT NOT NULL,
  data        TEXT NOT NULL,
  etag        TEXT NOT NULL,
  component   TEXT,                           -- VEVENT | VTODO | VCARD
  summary     TEXT NOT NULL DEFAULT '',       -- event title / contact display name
  start_at    INTEGER,                        -- first occurrence start (UTC ms)
  end_at      INTEGER,                        -- last occurrence end (UTC ms; huge for endless repeats)
  search      TEXT NOT NULL DEFAULT '',       -- lower-case text for search (emails, phones, location…)
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (coll_id, href)
);
CREATE INDEX IF NOT EXISTS obj_uid ON objects(coll_id, uid);
CREATE INDEX IF NOT EXISTS obj_range ON objects(coll_id, start_at, end_at);

-- Change log for sync-collection.
CREATE TABLE IF NOT EXISTS changes (
  coll_id  TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  seq      INTEGER NOT NULL,
  href     TEXT NOT NULL,
  deleted  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS changes_seq ON changes(coll_id, seq);
`);

export const now = () => Date.now();
export const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('base64url');
export const json = (v, d = {}) => { try { return JSON.parse(v); } catch { return d; } };
