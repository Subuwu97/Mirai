import Database from 'better-sqlite3';
import path from 'node:path';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'accounts.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name     TEXT NOT NULL,
  last_name      TEXT NOT NULL DEFAULT '',
  password_hash  TEXT NOT NULL,
  avatar         TEXT,
  recovery_email TEXT,
  birthday       TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,           -- sha256 of the cookie token
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent  TEXT,
  ip          TEXT,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id                TEXT PRIMARY KEY,
  secret_hash       TEXT,                 -- NULL = public client (must use PKCE)
  name              TEXT NOT NULL,
  redirect_uris     TEXT NOT NULL,        -- JSON array
  homepage          TEXT,
  icon              TEXT,
  first_party       INTEGER NOT NULL DEFAULT 0, -- first-party apps skip the consent screen
  show_in_launcher  INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_codes (
  code            TEXT PRIMARY KEY,       -- sha256
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri    TEXT NOT NULL,
  scope           TEXT NOT NULL,
  nonce           TEXT,
  code_challenge  TEXT,
  auth_time       INTEGER NOT NULL,
  expires_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS grants (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  last_used   INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          TEXT PRIMARY KEY,           -- sha256
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
`);

// Housekeeping: drop expired rows every 10 minutes.
setInterval(() => {
  const t = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM auth_codes WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ?').run(t);
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------- v2: 2-Step Verification, recovery, security log
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('users', 'recovery_verified', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_secret', 'TEXT');
addColumn('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_last_step', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_pending', 'TEXT');
addColumn('users', 'totp_enabled_at', 'INTEGER');

db.exec(`
CREATE TABLE IF NOT EXISTS backup_codes (
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at   INTEGER,
  PRIMARY KEY (user_id, code_hash)
);

-- Password checked, waiting for the second step (or a just-completed password reset).
CREATE TABLE IF NOT EXISTS pending_logins (
  id          TEXT PRIMARY KEY,           -- sha256 of cookie token
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  continue_to TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires_at  INTEGER NOT NULL
);

-- "Don't ask again on this device"
CREATE TABLE IF NOT EXISTS trusted_devices (
  id          TEXT PRIMARY KEY,           -- sha256 of cookie token
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent  TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  sent_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reset_tokens (
  id         TEXT PRIMARY KEY,            -- sha256
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  continue_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS email_verifications (
  id         TEXT PRIMARY KEY,            -- sha256
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS security_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  detail     TEXT,
  ip         TEXT,
  user_agent TEXT,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS security_events_user ON security_events(user_id, at);
`);

setInterval(() => {
  const t = Date.now();
  for (const tbl of ['pending_logins', 'trusted_devices', 'recovery_codes', 'reset_tokens', 'email_verifications']) {
    db.prepare(`DELETE FROM ${tbl} WHERE expires_at < ?`).run(t);
  }
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------- v3: passkeys, phone/SMS, app passwords
addColumn('users', 'two_step', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'phone', 'TEXT');
addColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0'); // server administrator (Tsunami admin panel, etc.)
addColumn('users', 'phone_verified', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`UPDATE users SET two_step = 1 WHERE totp_enabled = 1 AND two_step = 0`);

db.exec(`
CREATE TABLE IF NOT EXISTS passkeys (
  id           TEXT PRIMARY KEY,            -- credential id (base64url)
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   BLOB NOT NULL,
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,
  name         TEXT NOT NULL,
  device_type  TEXT,
  backed_up    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_used    INTEGER
);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id         TEXT PRIMARY KEY,              -- sha256 of cookie token
  challenge  TEXT NOT NULL,
  user_id    TEXT,
  purpose    TEXT NOT NULL,                 -- register | login | second_step
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sms_codes (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL,                 -- verify_phone | signin | recovery
  phone      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  sent_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, purpose)
);

CREATE TABLE IF NOT EXISTS app_passwords (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  hash       TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used  INTEGER,
  last_ip    TEXT
);
`);

setInterval(() => {
  const t = Date.now();
  db.prepare('DELETE FROM webauthn_challenges WHERE expires_at < ?').run(t);
  db.prepare('DELETE FROM sms_codes WHERE expires_at < ?').run(t);
}, 10 * 60 * 1000).unref();
