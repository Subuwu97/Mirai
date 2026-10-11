import Database from 'better-sqlite3';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'mail.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS mailboxes (
  sub            TEXT PRIMARY KEY,           -- account id from Mirai Account
  username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name           TEXT NOT NULL,
  picture        TEXT,
  refresh_token  TEXT,
  session_ver    INTEGER NOT NULL DEFAULT 1,
  last_sync      INTEGER NOT NULL DEFAULT 0,
  signature      TEXT NOT NULL DEFAULT '',
  settings       TEXT NOT NULL DEFAULT '{}',
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  owner           TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  thread_id       TEXT NOT NULL,
  folder          TEXT NOT NULL,             -- inbox | archive | sent | drafts | spam | trash
  prev_folder     TEXT,                      -- where to restore from trash/spam
  message_id      TEXT,                      -- RFC 5322 Message-ID header
  in_reply_to     TEXT,
  refs            TEXT,
  from_addr       TEXT NOT NULL DEFAULT '',
  from_name       TEXT NOT NULL DEFAULT '',
  to_json         TEXT NOT NULL DEFAULT '[]',
  cc_json         TEXT NOT NULL DEFAULT '[]',
  bcc_json        TEXT NOT NULL DEFAULT '[]',
  reply_to        TEXT,
  subject         TEXT NOT NULL DEFAULT '',
  snippet         TEXT NOT NULL DEFAULT '',
  text_body       TEXT NOT NULL DEFAULT '',
  html_body       TEXT,
  date            INTEGER NOT NULL,
  size            INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  unread          INTEGER NOT NULL DEFAULT 1,
  starred         INTEGER NOT NULL DEFAULT 0,
  important       INTEGER NOT NULL DEFAULT 0,
  auth_results    TEXT,                      -- SPF/DKIM/DMARC summary for inbound internet mail
  draft_json      TEXT,                      -- compose state for drafts (attachments, reply context)
  raw_path        TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_owner_folder ON messages(owner, folder, date);
CREATE INDEX IF NOT EXISTS msg_thread ON messages(owner, thread_id, date);
CREATE INDEX IF NOT EXISTS msg_msgid ON messages(owner, message_id);

CREATE TABLE IF NOT EXISTS attachments (
  id          TEXT PRIMARY KEY,
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size        INTEGER NOT NULL,
  cid         TEXT,
  inline      INTEGER NOT NULL DEFAULT 0,
  path        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id           TEXT PRIMARY KEY,
  owner        TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  filename     TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  path         TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS labels (
  id     TEXT PRIMARY KEY,
  owner  TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  name   TEXT NOT NULL,
  color  TEXT NOT NULL DEFAULT '#a8c7fa',
  UNIQUE (owner, name)
);

CREATE TABLE IF NOT EXISTS message_labels (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  label_id   TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, label_id)
);

CREATE TABLE IF NOT EXISTS contacts (
  owner     TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  address   TEXT NOT NULL COLLATE NOCASE,
  name      TEXT NOT NULL DEFAULT '',
  count     INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER NOT NULL,
  PRIMARY KEY (owner, address)
);

-- Messages waiting to be delivered to other domains.
CREATE TABLE IF NOT EXISTS outbound (
  id           TEXT PRIMARY KEY,
  owner        TEXT,                        -- local sender (for bounces); NULL for system mail
  sender       TEXT NOT NULL,               -- envelope MAIL FROM
  recipients   TEXT NOT NULL,               -- JSON array still to deliver
  raw_path     TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '',
  attempts     INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL,
  last_error   TEXT,
  created_at   INTEGER NOT NULL
);
`);

if (!db.prepare('PRAGMA table_info(messages)').all().some((c) => c.name === 'trashed_at')) db.exec('ALTER TABLE messages ADD COLUMN trashed_at INTEGER');

export const now = () => Date.now();
export const newId = (bytes = 12) => crypto.randomBytes(bytes).toString('base64url');
export const json = (v, d = []) => { try { return JSON.parse(v); } catch { return d; } };

// ---------------------------------------------------------------- v2: IMAP UIDs, filters, vacation, snooze, spam
function addColumn(table, col, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('mailboxes', 'uid_counter', 'INTEGER NOT NULL DEFAULT 0');
addColumn('mailboxes', 'uid_validity', 'INTEGER NOT NULL DEFAULT 0');
addColumn('messages', 'uid', 'INTEGER');
addColumn('messages', 'answered', 'INTEGER NOT NULL DEFAULT 0');
addColumn('messages', 'deleted_flag', 'INTEGER NOT NULL DEFAULT 0'); // IMAP \Deleted, waiting for EXPUNGE
addColumn('messages', 'snoozed_until', 'INTEGER');
addColumn('messages', 'bumped_at', 'INTEGER');                      // snoozed mail returns to the top of the inbox
addColumn('messages', 'spam_json', 'TEXT');                         // score + reasons, for "Why is this in spam?"
addColumn('message_labels', 'uid', 'INTEGER');

db.exec(`
CREATE INDEX IF NOT EXISTS msg_owner_uid ON messages(owner, folder, uid);
CREATE INDEX IF NOT EXISTS msg_snooze ON messages(snoozed_until) WHERE snoozed_until IS NOT NULL;

-- Every message gets a new, ever-increasing UID whenever it lands in a folder (IMAP requirement).
CREATE TRIGGER IF NOT EXISTS msg_uid_insert AFTER INSERT ON messages BEGIN
  UPDATE mailboxes SET uid_counter = uid_counter + 1 WHERE sub = NEW.owner;
  UPDATE messages SET uid = (SELECT uid_counter FROM mailboxes WHERE sub = NEW.owner) WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS msg_uid_move AFTER UPDATE OF folder ON messages WHEN NEW.folder != OLD.folder BEGIN
  UPDATE mailboxes SET uid_counter = uid_counter + 1 WHERE sub = NEW.owner;
  UPDATE messages SET uid = (SELECT uid_counter FROM mailboxes WHERE sub = NEW.owner), deleted_flag = 0 WHERE id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS label_uid_insert AFTER INSERT ON message_labels BEGIN
  UPDATE mailboxes SET uid_counter = uid_counter + 1 WHERE sub = (SELECT owner FROM messages WHERE id = NEW.message_id);
  UPDATE message_labels SET uid = (SELECT uid_counter FROM mailboxes WHERE sub = (SELECT owner FROM messages WHERE id = NEW.message_id))
    WHERE message_id = NEW.message_id AND label_id = NEW.label_id;
END;

CREATE TABLE IF NOT EXISTS filters (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  criteria   TEXT NOT NULL,   -- JSON {from,to,subject,has,not,attachment,size_gt,size_lt}
  actions    TEXT NOT NULL,   -- JSON {skip_inbox,mark_read,star,label,never_spam,always_important,never_important,delete,forward,spam}
  position   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vacation_log (
  owner   TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  address TEXT NOT NULL COLLATE NOCASE,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (owner, address)
);

CREATE TABLE IF NOT EXISTS blocked_senders (
  owner      TEXT NOT NULL REFERENCES mailboxes(sub) ON DELETE CASCADE,
  address    TEXT NOT NULL COLLATE NOCASE,   -- full address or @domain
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner, address)
);

-- Naive Bayes spam statistics; owner '' holds the server-wide model.
CREATE TABLE IF NOT EXISTS spam_tokens (
  owner TEXT NOT NULL,
  token TEXT NOT NULL,
  spam  INTEGER NOT NULL DEFAULT 0,
  ham   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, token)
);
CREATE TABLE IF NOT EXISTS spam_totals (
  owner TEXT PRIMARY KEY,
  spam  INTEGER NOT NULL DEFAULT 0,
  ham   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS spam_trained (
  message_id TEXT PRIMARY KEY,
  verdict    TEXT NOT NULL
);
`);

// Backfill UIDs for messages that existed before IMAP support.
{
  const needs = db.prepare('SELECT COUNT(*) n FROM messages WHERE uid IS NULL').get().n + db.prepare('SELECT COUNT(*) n FROM message_labels WHERE uid IS NULL').get().n;
  if (needs) {
    db.transaction(() => {
      for (const mb of db.prepare('SELECT sub FROM mailboxes').all()) {
        let c = db.prepare('SELECT uid_counter FROM mailboxes WHERE sub = ?').get(mb.sub).uid_counter;
        for (const m of db.prepare('SELECT id FROM messages WHERE owner = ? AND uid IS NULL ORDER BY date, created_at').all(mb.sub)) db.prepare('UPDATE messages SET uid = ? WHERE id = ?').run(++c, m.id);
        for (const l of db.prepare('SELECT ml.message_id, ml.label_id FROM message_labels ml JOIN messages m ON m.id = ml.message_id WHERE m.owner = ? AND ml.uid IS NULL').all(mb.sub)) {
          db.prepare('UPDATE message_labels SET uid = ? WHERE message_id = ? AND label_id = ?').run(++c, l.message_id, l.label_id);
        }
        db.prepare('UPDATE mailboxes SET uid_counter = ? WHERE sub = ?').run(c, mb.sub);
      }
    })();
  }
  db.exec(`UPDATE mailboxes SET uid_validity = CAST(created_at / 1000 AS INTEGER) WHERE uid_validity = 0`);
}

/** Portable relative path for files under DATA_DIR (always forward slashes, so data can move between Windows and Linux). */
export const relPath = (abs) => path.relative(config.dataDir, abs).split(path.sep).join('/');
