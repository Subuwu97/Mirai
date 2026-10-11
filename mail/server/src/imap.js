// IMAP4rev1 server (RFC 3501) with IDLE, MOVE, UIDPLUS, SPECIAL-USE, NAMESPACE, ID, UNSELECT, LITERAL+, SASL-IR.
// Lets desktop and phone mail apps (Thunderbird, Outlook, Apple Mail, iOS/Android mail) use Mirai Mail.
// Folders map to the webmail folders; labels appear as extra folders, like Gmail.
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { config } from './config.js';
import { db, now, json, newId } from './db.js';
import { ensureMailbox } from './directory.js';
import { storeMessage, notify, bus, deleteMessageFiles } from './store.js';
import { parseNode, envelope, bodystructure, sectionBytes, serialize, istring, encodeMailboxName, decodeMailboxName } from './mime.js';
import { authenticateApp } from './appauth.js';
import { train } from './spam.js';

const SYSTEM = [
  { name: 'INBOX', folder: 'inbox', use: null },
  { name: 'Archive', folder: 'archive', use: '\\Archive' },
  { name: 'Drafts', folder: 'drafts', use: '\\Drafts' },
  { name: 'Sent', folder: 'sent', use: '\\Sent' },
  { name: 'Spam', folder: 'spam', use: '\\Junk' },
  { name: 'Trash', folder: 'trash', use: '\\Trash' },
];
const ALIASES = { junk: 'Spam', 'sent items': 'Sent', 'sent messages': 'Sent', 'deleted items': 'Trash', 'deleted messages': 'Trash', 'all mail': 'Archive' };
const MAX_LITERAL = (config.maxMessageMb + 5) * 1024 * 1024;
const PERMANENT = '\\Seen \\Flagged \\Answered \\Deleted \\Draft';

// ---------------------------------------------------------------- mailbox helpers

function resolveMailbox(sub, rawName) {
  const name = decodeMailboxName(String(rawName));
  if (name.toUpperCase() === 'INBOX') return { kind: 'folder', ...SYSTEM[0] };
  const sys = SYSTEM.find((s) => s.name.toLowerCase() === name.toLowerCase()) || SYSTEM.find((s) => s.name === ALIASES[name.toLowerCase()]);
  if (sys) return { kind: 'folder', ...sys };
  const label = db.prepare('SELECT * FROM labels WHERE owner = ? AND name = ?').get(sub, name);
  return label ? { kind: 'label', name: label.name, labelId: label.id } : null;
}

function listRows(sub, mb, full = false) {
  const cols = full ? 'm.*' : 'm.id, m.uid, m.unread, m.starred, m.answered, m.deleted_flag, m.folder, m.size, m.created_at, m.raw_path';
  if (mb.kind === 'label') {
    return db.prepare(`SELECT ${cols}, ml.uid AS uid FROM message_labels ml JOIN messages m ON m.id = ml.message_id
      WHERE m.owner = ? AND ml.label_id = ? AND m.folder NOT IN ('trash','spam') ORDER BY ml.uid`).all(sub, mb.labelId);
  }
  return db.prepare(`SELECT ${cols} FROM messages m WHERE m.owner = ? AND m.folder = ? ORDER BY m.uid`).all(sub, mb.folder);
}

const flagsOf = (r) => [!r.unread && '\\Seen', r.starred && '\\Flagged', r.answered && '\\Answered', r.deleted_flag && '\\Deleted', r.folder === 'drafts' && '\\Draft'].filter(Boolean).join(' ');

const rawCache = new Map();
async function rawOf(row) {
  const key = `${row.id}:${row.uid}`;
  if (rawCache.has(key)) return rawCache.get(key);
  let buf;
  const file = row.raw_path && path.join(config.dataDir, row.raw_path);
  if (file && fs.existsSync(file)) buf = fs.readFileSync(file);
  else {
    const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id);
    const mb = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(m.owner);
    buf = await new MailComposer({
      from: { name: m.from_name, address: m.from_addr || `${mb.username}@${config.domain}` }, to: json(m.to_json), cc: json(m.cc_json), bcc: json(m.bcc_json),
      subject: m.subject, html: m.html_body || undefined, text: m.text_body, date: new Date(m.date), messageId: m.message_id || `<${m.id}@${config.domain}>`,
    }).compile().build();
  }
  const entry = { buf, tree: parseNode(buf) };
  rawCache.set(key, entry);
  if (rawCache.size > 200) rawCache.delete(rawCache.keys().next().value);
  return entry;
}

function imapDate(ms) {
  const d = new Date(ms);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${mon}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

function parseImapDate(s) {
  const m = String(s || '').match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{2}):(\d{2}):(\d{2})\s*([+-]\d{4}))?$/);
  if (!m) return null;
  const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  if (!m[4]) return Date.UTC(+m[3], mon, +m[1]);
  const off = (m[7][0] === '-' ? -1 : 1) * ((+m[7].slice(1, 3)) * 60 + (+m[7].slice(3)));
  return Date.UTC(+m[3], mon, +m[1], +m[4], +m[5], +m[6]) - off * 60e3;
}

function parseSet(str, max) {
  const out = [];
  for (const part of String(str).split(',')) {
    const [a, b] = part.split(':');
    const x = a === '*' ? max : parseInt(a, 10);
    const y = b === undefined ? x : b === '*' ? max : parseInt(b, 10);
    if (Number.isNaN(x) || Number.isNaN(y)) throw new Error('Bad sequence set');
    out.push([Math.min(x, y), Math.max(x, y)]);
  }
  return (n) => out.some(([lo, hi]) => n >= lo && n <= hi);
}

const isPrivate = (ip = '') => {
  const v = ip.replace(/^::ffff:/, '');
  return v === '::1' || v.startsWith('127.') || v.startsWith('10.') || v.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(v)
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v) || /^f[cd]/i.test(v) || v.startsWith('fe80');
};

// ---------------------------------------------------------------- command tokenizer

function tokenize(segments) {
  // segments: [string, Buffer, string, Buffer, ...] — strings are command text, Buffers are literals
  const root = [];
  const stack = [root];
  let seg = 0;
  let s = segments[0];
  let i = 0;
  const push = (v) => stack[stack.length - 1].push(v);
  while (true) {
    if (i >= s.length) {
      seg += 2;
      if (seg >= segments.length) break;
      s = segments[seg]; i = 0;
      continue;
    }
    const c = s[i];
    if (c === ' ') { i++; continue; }
    if (c === '(') { const l = []; push(l); stack.push(l); i++; continue; }
    if (c === ')') { if (stack.length > 1) stack.pop(); i++; continue; }
    if (c === '"') {
      let v = '';
      i++;
      while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; v += s[i++]; }
      i++;
      push({ str: Buffer.from(v, 'latin1').toString('utf8') });
      continue;
    }
    const lit = s.slice(i).match(/^\{(\d+)\+?\}$/);
    if (lit) { push({ lit: segments[seg + 1] }); i = s.length; continue; }
    let j = i;
    let depth = 0;
    while (j < s.length) {
      const ch = s[j];
      if (ch === '[') depth++;
      else if (ch === ']') depth--;
      else if (depth === 0 && (ch === ' ' || ch === '(' || ch === ')')) break;
      j++;
    }
    push(s.slice(i, j));
    i = j;
  }
  return root;
}

const text = (t) => (t === undefined || t === null ? '' : typeof t === 'string' ? t : t.str !== undefined ? t.str : t.lit ? t.lit.toString('utf8') : '');

// ---------------------------------------------------------------- session

class Session {
  constructor(socket, server, secure) {
    this.socket = socket;
    this.server = server;
    this.secure = secure;
    this.buf = Buffer.alloc(0);
    this.segments = [];
    this.needLiteral = 0;
    this.state = 'notauth';
    this.mailbox = null;
    this.selected = null;
    this.snapshot = [];
    this.idleTag = null;
    this.waiter = null;
    this.queue = Promise.resolve();
    this.dirty = false;
    this.failures = 0;
    this.ip = socket.remoteAddress;
    this.onBus = (sub) => {
      if (!this.mailbox || sub !== this.mailbox.sub) return;
      this.dirty = true;
      // While IDLE the command queue is parked waiting for DONE, so push updates directly (debounced).
      if (this.idleTag) { clearTimeout(this.idleTimer); this.idleTimer = setTimeout(() => this.idleTag && this.sync(true).catch(() => {}), 150); }
    };
    bus.on('change', this.onBus);
    this.attach(socket);
    this.timer = setTimeout(() => this.close('* BYE Autologout; idle for too long'), 30 * 60e3);
    this.send(`* OK [CAPABILITY ${this.caps()}] Mirai Mail IMAP ready`);
  }

  attach(socket) {
    this.socket = socket;
    socket.on('data', (d) => this.onData(d));
    socket.on('error', () => {});
    socket.on('close', () => this.cleanup());
  }

  cleanup() { bus.off('change', this.onBus); clearTimeout(this.timer); }
  close(msg) { if (msg) this.send(msg); this.socket.end(); this.cleanup(); }
  send(line) { if (!this.socket.destroyed) this.socket.write(Buffer.isBuffer(line) ? Buffer.concat([line, Buffer.from('\r\n')]) : line + '\r\n'); }
  enqueue(fn) { this.queue = this.queue.then(fn).catch((e) => { console.error('[imap]', e); }); return this.queue; }

  caps() {
    const c = ['IMAP4rev1', 'LITERAL+', 'SASL-IR', 'ID', 'IDLE', 'NAMESPACE', 'UIDPLUS', 'MOVE', 'UNSELECT', 'SPECIAL-USE', 'CHILDREN', 'ENABLE'];
    if (this.server.tls && !this.secure) c.push('STARTTLS');
    if (this.state === 'notauth') c.push(this.allowAuth() ? 'AUTH=PLAIN' : 'LOGINDISABLED');
    return c.join(' ');
  }
  allowAuth() { return this.secure || config.imapAllowInsecure || isPrivate(this.ip); }

  onData(d) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close('* BYE Autologout; idle for too long'), this.idleTag ? 30 * 60e3 : 30 * 60e3);
    this.buf = Buffer.concat([this.buf, d]);
    while (true) {
      if (this.needLiteral) {
        if (this.buf.length < this.needLiteral) return;
        this.segments.push(this.buf.subarray(0, this.needLiteral));
        this.buf = this.buf.subarray(this.needLiteral);
        this.needLiteral = 0;
        continue;
      }
      const nl = this.buf.indexOf('\n');
      if (nl < 0) { if (this.buf.length > 64 * 1024) this.close('* BYE Line too long'); return; }
      const line = this.buf.subarray(0, nl).toString('latin1').replace(/\r$/, '');
      this.buf = this.buf.subarray(nl + 1);
      if (this.waiter) { const w = this.waiter; this.waiter = null; w(line); continue; }
      const m = line.match(/\{(\d+)(\+?)\}$/);
      this.segments.push(line);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > MAX_LITERAL) { this.segments = []; this.send('* BAD Literal too large'); continue; }
        this.needLiteral = n;
        if (!m[2]) this.send('+ Ready for literal data');
        if (n === 0) { this.segments.push(Buffer.alloc(0)); this.needLiteral = 0; }
        continue;
      }
      const segs = this.segments;
      this.segments = [];
      this.enqueue(() => this.handle(segs));
    }
  }

  readLine() { return new Promise((resolve) => { this.waiter = resolve; }); }

  async handle(segs) {
    let tokens;
    try { tokens = tokenize(segs); } catch { return this.send('* BAD Could not parse command'); }
    const tag = typeof tokens[0] === 'string' ? tokens[0] : '*';
    let cmd = String(tokens[1] || '').toUpperCase();
    let args = tokens.slice(2);
    let uid = false;
    if (cmd === 'UID') { uid = true; cmd = String(args[0] || '').toUpperCase(); args = args.slice(1); }
    try {
      const fn = this[`cmd_${cmd}`];
      if (!fn) return this.send(`${tag} BAD Unknown command`);
      const needs = { CAPABILITY: 0, NOOP: 0, LOGOUT: 0, ID: 0, STARTTLS: 'notauth', LOGIN: 'notauth', AUTHENTICATE: 'notauth' }[cmd];
      if (needs === 'notauth' && this.state !== 'notauth') return this.send(`${tag} BAD Already authenticated`);
      if (needs === undefined && this.state === 'notauth') return this.send(`${tag} NO Please authenticate first`);
      if (['FETCH', 'STORE', 'SEARCH', 'COPY', 'MOVE', 'EXPUNGE', 'CLOSE', 'UNSELECT', 'CHECK'].includes(cmd) && !this.selected) return this.send(`${tag} BAD No mailbox selected`);
      await fn.call(this, tag, args, uid);
    } catch (e) {
      this.send(`${tag} BAD ${String(e.message || e).replace(/[\r\n]/g, ' ')}`);
    }
  }

  // ---- untagged updates for the selected mailbox
  async sync(expungeOk) {
    if (!this.selected) return;
    this.dirty = false;
    const rows = listRows(this.mailbox.sub, this.selected);
    const byUid = new Map(rows.map((r) => [r.uid, r]));
    if (expungeOk) {
      for (let i = this.snapshot.length - 1; i >= 0; i--) {
        if (!byUid.has(this.snapshot[i].uid)) { this.send(`* ${i + 1} EXPUNGE`); this.snapshot.splice(i, 1); }
      }
    }
    const known = new Set(this.snapshot.map((s) => s.uid));
    const fresh = rows.filter((r) => !known.has(r.uid));
    this.snapshot.forEach((s, i) => {
      const r = byUid.get(s.uid);
      if (r && flagsOf(r) !== s.flags) { s.flags = flagsOf(r); this.send(`* ${i + 1} FETCH (UID ${s.uid} FLAGS (${s.flags}))`); }
    });
    if (fresh.length) {
      for (const r of fresh) this.snapshot.push({ uid: r.uid, flags: flagsOf(r) });
      this.send(`* ${this.snapshot.length} EXISTS`);
      this.send('* 0 RECENT');
    }
  }

  // ---------------------------------------------------------------- any state
  async cmd_CAPABILITY(tag) { this.send(`* CAPABILITY ${this.caps()}`); this.send(`${tag} OK CAPABILITY completed`); }
  async cmd_NOOP(tag) { await this.sync(true); this.send(`${tag} OK NOOP completed`); }
  async cmd_CHECK(tag) { await this.sync(true); this.send(`${tag} OK CHECK completed`); }
  async cmd_ID(tag) { this.send('* ID ("name" "Mirai Mail" "vendor" "Mirai")'); this.send(`${tag} OK ID completed`); }
  async cmd_ENABLE(tag) { this.send('* ENABLED'); this.send(`${tag} OK ENABLE completed`); }
  async cmd_LOGOUT(tag) { this.send('* BYE Mirai Mail logging out'); this.send(`${tag} OK LOGOUT completed`); this.socket.end(); }

  async cmd_STARTTLS(tag) {
    if (!this.server.tls || this.secure) return this.send(`${tag} BAD STARTTLS not available`);
    this.send(`${tag} OK Begin TLS negotiation now`);
    const raw = this.socket;
    raw.removeAllListeners('data');
    raw.removeAllListeners('close');
    const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: tls.createSecureContext(this.server.tls) });
    this.secure = true;
    this.buf = Buffer.alloc(0);
    this.attach(secure);
  }

  // ---------------------------------------------------------------- authentication
  async login(tag, user, pass) {
    if (!this.allowAuth()) return this.send(`${tag} NO [PRIVACYREQUIRED] Use a TLS connection (port ${config.imapsPort} or STARTTLS) to sign in`);
    const acct = await authenticateApp(user, pass, this.ip);
    if (!acct) {
      this.failures++;
      await new Promise((r) => setTimeout(r, 1000 * Math.min(this.failures, 5)));
      if (this.failures >= 5) return this.close(`${tag} NO [AUTHENTICATIONFAILED] Too many failures`);
      return this.send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials. Use your full address and an app password from your Mirai Account (Security → App passwords).`);
    }
    this.mailbox = ensureMailbox(acct);
    this.state = 'auth';
    this.send(`${tag} OK [CAPABILITY ${this.caps()}] ${acct.email} authenticated`);
  }
  async cmd_LOGIN(tag, args) { await this.login(tag, text(args[0]), text(args[1])); }
  async cmd_AUTHENTICATE(tag, args) {
    if (String(args[0] || '').toUpperCase() !== 'PLAIN') return this.send(`${tag} NO Unsupported mechanism`);
    let ir = args[1] ? text(args[1]) : null;
    if (!ir) { this.send('+ '); ir = await this.readLine(); }
    if (ir === '*') return this.send(`${tag} BAD Authentication cancelled`);
    const [, user, pass] = Buffer.from(ir, 'base64').toString('utf8').split('\0');
    await this.login(tag, user, pass);
  }

  // ---------------------------------------------------------------- mailboxes
  allMailboxes() {
    const labels = db.prepare('SELECT * FROM labels WHERE owner = ? ORDER BY lower(name)').all(this.mailbox.sub);
    return [...SYSTEM.map((s) => ({ name: s.name, attrs: ['\\HasNoChildren', s.use].filter(Boolean) })), ...labels.map((l) => ({ name: l.name, attrs: ['\\HasNoChildren'] }))];
  }

  async cmd_LIST(tag, args, _uid, cmd = 'LIST') {
    let a = args;
    if (Array.isArray(a[0])) a = a.slice(1); // LIST (SPECIAL-USE) "" "*"
    const ref = text(a[0]);
    let pattern = a[1];
    const patterns = Array.isArray(pattern) ? pattern.map(text) : [text(pattern)];
    if (patterns.length === 1 && patterns[0] === '') { this.send(`* ${cmd} (\\Noselect) "/" ""`); return this.send(`${tag} OK ${cmd} completed`); }
    const res = patterns.map((p) => new RegExp('^' + (ref + p).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, '[^/]*') + '$', 'i'));
    for (const mb of this.allMailboxes()) {
      const enc = encodeMailboxName(mb.name);
      if (res.some((r) => r.test(enc) || r.test(mb.name))) this.send(Buffer.concat([Buffer.from(`* ${cmd} (${mb.attrs.join(' ')}) "/" `), serialize(istring(enc))]));
    }
    this.send(`${tag} OK ${cmd} completed`);
  }
  async cmd_LSUB(tag, args) { return this.cmd_LIST(tag, args, false, 'LSUB'); }
  async cmd_SUBSCRIBE(tag) { this.send(`${tag} OK SUBSCRIBE completed`); }
  async cmd_UNSUBSCRIBE(tag) { this.send(`${tag} OK UNSUBSCRIBE completed`); }
  async cmd_NAMESPACE(tag) { this.send('* NAMESPACE (("" "/")) NIL NIL'); this.send(`${tag} OK NAMESPACE completed`); }

  async cmd_CREATE(tag, args) {
    const name = decodeMailboxName(text(args[0])).replace(/\/$/, '');
    if (!name || resolveMailbox(this.mailbox.sub, name)) return this.send(`${tag} NO [ALREADYEXISTS] Mailbox already exists`);
    if (SYSTEM.some((s) => s.name.toLowerCase() === name.toLowerCase()) || ALIASES[name.toLowerCase()]) return this.send(`${tag} NO Reserved name`);
    db.prepare('INSERT INTO labels (id, owner, name) VALUES (?,?,?)').run(newId(8), this.mailbox.sub, name.slice(0, 60));
    notify(this.mailbox.sub, 'changed');
    this.send(`${tag} OK CREATE completed`);
  }
  async cmd_DELETE(tag, args) {
    const mb = resolveMailbox(this.mailbox.sub, text(args[0]));
    if (!mb || mb.kind !== 'label') return this.send(`${tag} NO Can't delete that mailbox`);
    db.prepare('DELETE FROM labels WHERE id = ?').run(mb.labelId);
    notify(this.mailbox.sub, 'changed');
    this.send(`${tag} OK DELETE completed`);
  }
  async cmd_RENAME(tag, args) {
    const mb = resolveMailbox(this.mailbox.sub, text(args[0]));
    const to = decodeMailboxName(text(args[1]));
    if (!mb || mb.kind !== 'label') return this.send(`${tag} NO Can't rename that mailbox`);
    if (resolveMailbox(this.mailbox.sub, to)) return this.send(`${tag} NO [ALREADYEXISTS] Target exists`);
    db.prepare('UPDATE labels SET name = ? WHERE id = ?').run(to.slice(0, 60), mb.labelId);
    this.send(`${tag} OK RENAME completed`);
  }

  async cmd_STATUS(tag, args) {
    const mb = resolveMailbox(this.mailbox.sub, text(args[0]));
    if (!mb) return this.send(`${tag} NO [NONEXISTENT] No such mailbox`);
    const rows = listRows(this.mailbox.sub, mb);
    const info = db.prepare('SELECT uid_counter, uid_validity FROM mailboxes WHERE sub = ?').get(this.mailbox.sub);
    const items = (Array.isArray(args[1]) ? args[1] : []).map((x) => String(x).toUpperCase());
    const val = { MESSAGES: rows.length, RECENT: 0, UIDNEXT: info.uid_counter + 1, UIDVALIDITY: info.uid_validity, UNSEEN: rows.filter((r) => r.unread).length };
    this.send(Buffer.concat([Buffer.from('* STATUS '), serialize(istring(encodeMailboxName(mb.name))), Buffer.from(` (${items.filter((i) => i in val).map((i) => `${i} ${val[i]}`).join(' ')})`)]));
    this.send(`${tag} OK STATUS completed`);
  }

  async select(tag, args, readOnly) {
    const mb = resolveMailbox(this.mailbox.sub, text(args[0]));
    if (!mb) { this.selected = null; this.state = 'auth'; return this.send(`${tag} NO [NONEXISTENT] No such mailbox`); }
    this.selected = { ...mb, readOnly };
    this.state = 'selected';
    const rows = listRows(this.mailbox.sub, mb);
    this.snapshot = rows.map((r) => ({ uid: r.uid, flags: flagsOf(r) }));
    const info = db.prepare('SELECT uid_counter, uid_validity FROM mailboxes WHERE sub = ?').get(this.mailbox.sub);
    this.send(`* FLAGS (${PERMANENT})`);
    this.send(`* OK [PERMANENTFLAGS (${readOnly ? '' : PERMANENT})] Flags permitted`);
    this.send(`* ${rows.length} EXISTS`);
    this.send('* 0 RECENT');
    const firstUnseen = rows.findIndex((r) => r.unread);
    if (firstUnseen >= 0) this.send(`* OK [UNSEEN ${firstUnseen + 1}] First unseen`);
    this.send(`* OK [UIDVALIDITY ${info.uid_validity}] UIDs valid`);
    this.send(`* OK [UIDNEXT ${info.uid_counter + 1}] Predicted next UID`);
    this.send(`${tag} OK [${readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${readOnly ? 'EXAMINE' : 'SELECT'} completed`);
  }
  async cmd_SELECT(tag, args) { await this.select(tag, args, false); }
  async cmd_EXAMINE(tag, args) { await this.select(tag, args, true); }
  async cmd_UNSELECT(tag) { this.selected = null; this.state = 'auth'; this.send(`${tag} OK UNSELECT completed`); }
  async cmd_CLOSE(tag) {
    if (!this.selected.readOnly) await this.expunge(null, true);
    this.selected = null; this.state = 'auth';
    this.send(`${tag} OK CLOSE completed`);
  }

  // ---------------------------------------------------------------- message selection
  targets(setStr, uid) {
    const max = uid ? (this.snapshot.length ? this.snapshot[this.snapshot.length - 1].uid : 0) : this.snapshot.length;
    const inSet = parseSet(setStr, max || (uid ? 0 : 0));
    const out = [];
    this.snapshot.forEach((s, i) => { if (inSet(uid ? s.uid : i + 1)) out.push({ seq: i + 1, uid: s.uid }); });
    // "UID n:*" must include the highest UID even when n is larger than it
    if (uid && !out.length && /\*/.test(setStr) && this.snapshot.length) {
      const last = this.snapshot[this.snapshot.length - 1];
      out.push({ seq: this.snapshot.length, uid: last.uid });
    }
    return out;
  }

  rowsByUid() { return new Map(listRows(this.mailbox.sub, this.selected, true).map((r) => [r.uid, r])); }

  // ---------------------------------------------------------------- FETCH
  async cmd_FETCH(tag, args, uid) {
    const list = this.targets(text(args[0]), uid);
    let items = Array.isArray(args[1]) ? args[1].map((x) => String(text(x))) : [String(text(args[1]))];
    const macro = { ALL: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE'], FAST: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE'], FULL: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE', 'BODY'] };
    if (items.length === 1 && macro[items[0].toUpperCase()]) items = macro[items[0].toUpperCase()];
    if (uid && !items.some((i) => i.toUpperCase() === 'UID')) items.unshift('UID');
    const rows = this.rowsByUid();
    const markSeen = [];
    for (const t of list) {
      const r = rows.get(t.uid);
      if (!r) continue;
      const parts = [];
      let needsRaw = items.some((i) => /^(ENVELOPE|BODYSTRUCTURE|BODY|RFC822|BINARY)/i.test(i));
      const raw = needsRaw ? await rawOf(r) : null;
      let setSeen = false;
      for (const item of items) {
        const up = item.toUpperCase();
        if (up === 'UID') parts.push(`UID ${t.uid}`);
        else if (up === 'FLAGS') parts.push(`FLAGS (${flagsOf(r)})`);
        else if (up === 'INTERNALDATE') parts.push(`INTERNALDATE "${imapDate(r.created_at)}"`);
        else if (up === 'RFC822.SIZE') parts.push(`RFC822.SIZE ${raw ? raw.buf.length : r.raw_path ? r.size : (await rawOf(r)).buf.length}`);
        else if (up === 'ENVELOPE') parts.push(Buffer.concat([Buffer.from('ENVELOPE '), serialize(envelope(raw.tree))]));
        else if (up === 'BODYSTRUCTURE') parts.push(Buffer.concat([Buffer.from('BODYSTRUCTURE '), bodystructure(raw.buf, raw.tree, true)]));
        else if (up === 'BODY') parts.push(Buffer.concat([Buffer.from('BODY '), bodystructure(raw.buf, raw.tree, false)]));
        else if (up === 'RFC822') { parts.push(Buffer.concat([Buffer.from('RFC822 '), serialize({ literal: raw.buf })])); setSeen = true; }
        else if (up === 'RFC822.HEADER') parts.push(Buffer.concat([Buffer.from('RFC822.HEADER '), serialize({ literal: sectionBytes(raw.buf, raw.tree, 'HEADER') })]));
        else if (up === 'RFC822.TEXT') { parts.push(Buffer.concat([Buffer.from('RFC822.TEXT '), serialize({ literal: sectionBytes(raw.buf, raw.tree, 'TEXT') })])); setSeen = true; }
        else {
          const m = item.match(/^(BODY|BODY\.PEEK|BINARY|BINARY\.PEEK)\[(.*)\](?:<(\d+)(?:\.(\d+))?>)?$/i);
          if (!m) throw new Error(`Unknown fetch item ${item}`);
          let bytes = sectionBytes(raw.buf, raw.tree, m[2]);
          let label = `BODY[${m[2]}]`;
          if (m[3] !== undefined) {
            const start = parseInt(m[3], 10);
            const len = m[4] !== undefined ? parseInt(m[4], 10) : bytes.length;
            bytes = bytes.subarray(start, start + len);
            label += `<${start}>`;
          }
          parts.push(Buffer.concat([Buffer.from(label + ' '), serialize({ literal: bytes })]));
          if (!/PEEK/i.test(m[1])) setSeen = true;
        }
      }
      if (setSeen && r.unread && !this.selected.readOnly) {
        markSeen.push(r.id);
        r.unread = 0;
        if (!items.some((i) => i.toUpperCase() === 'FLAGS')) parts.push(`FLAGS (${flagsOf(r)})`);
      }
      const body = Buffer.concat(parts.flatMap((p, i) => [i ? Buffer.from(' ') : Buffer.alloc(0), Buffer.isBuffer(p) ? p : Buffer.from(p)]));
      this.send(Buffer.concat([Buffer.from(`* ${t.seq} FETCH (`), body, Buffer.from(')')]));
    }
    if (markSeen.length) {
      const up = db.prepare('UPDATE messages SET unread = 0 WHERE id = ?');
      db.transaction(() => markSeen.forEach((id) => up.run(id)))();
      this.snapshot.forEach((s) => { const r = rows.get(s.uid); if (r && markSeen.includes(r.id)) s.flags = flagsOf(r); });
      notify(this.mailbox.sub, 'changed');
    }
    if (uid) await this.sync(true);
    this.send(`${tag} OK ${uid ? 'UID ' : ''}FETCH completed`);
  }

  // ---------------------------------------------------------------- STORE
  async cmd_STORE(tag, args, uid) {
    if (this.selected.readOnly) return this.send(`${tag} NO Mailbox is read-only`);
    const list = this.targets(text(args[0]), uid);
    const op = String(text(args[1])).toUpperCase();
    const flags = (Array.isArray(args[2]) ? args[2] : args.slice(2)).map((f) => String(text(f)).toLowerCase());
    const silent = op.endsWith('.SILENT');
    const mode = op.startsWith('+') ? 'add' : op.startsWith('-') ? 'remove' : 'set';
    const rows = this.rowsByUid();
    const col = { '\\seen': 'seen', '\\flagged': 'starred', '\\answered': 'answered', '\\deleted': 'deleted_flag' };
    const up = db.prepare('UPDATE messages SET unread = ?, starred = ?, answered = ?, deleted_flag = ? WHERE id = ?');
    db.transaction(() => {
      for (const t of list) {
        const r = rows.get(t.uid);
        if (!r) continue;
        const cur = { seen: !r.unread, starred: !!r.starred, answered: !!r.answered, deleted_flag: !!r.deleted_flag };
        if (mode === 'set') for (const k of Object.keys(cur)) cur[k] = false;
        for (const f of flags) if (col[f]) cur[col[f]] = mode !== 'remove';
        r.unread = cur.seen ? 0 : 1; r.starred = cur.starred ? 1 : 0; r.answered = cur.answered ? 1 : 0; r.deleted_flag = cur.deleted_flag ? 1 : 0;
        up.run(r.unread, r.starred, r.answered, r.deleted_flag, r.id);
      }
    })();
    for (const t of list) {
      const r = rows.get(t.uid);
      if (!r) continue;
      this.snapshot[t.seq - 1].flags = flagsOf(r);
      if (!silent) this.send(`* ${t.seq} FETCH (${uid ? `UID ${t.uid} ` : ''}FLAGS (${flagsOf(r)}))`);
    }
    notify(this.mailbox.sub, 'changed');
    if (uid) await this.sync(true);
    this.send(`${tag} OK ${uid ? 'UID ' : ''}STORE completed`);
  }

  // ---------------------------------------------------------------- EXPUNGE
  /** Gmail-like: expunged mail in Inbox/Archive/Sent goes to Trash; in Trash/Spam/Drafts it's deleted; in a label it loses the label. */
  async expunge(uidSet, silent) {
    const rows = listRows(this.mailbox.sub, this.selected, true).filter((r) => r.deleted_flag && (!uidSet || uidSet(r.uid)));
    if (!rows.length) return;
    db.transaction(() => {
      for (const r of rows) {
        if (this.selected.kind === 'label') {
          db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(r.id, this.selected.labelId);
          db.prepare('UPDATE messages SET deleted_flag = 0 WHERE id = ?').run(r.id);
        } else if (['trash', 'spam', 'drafts'].includes(r.folder)) {
          deleteMessageFiles([r]);
          db.prepare('DELETE FROM messages WHERE id = ?').run(r.id);
        } else {
          db.prepare(`UPDATE messages SET prev_folder = folder, folder = 'trash', trashed_at = ? WHERE id = ?`).run(now(), r.id);
        }
      }
    })();
    notify(this.mailbox.sub, 'changed');
    if (silent) {
      const gone = new Set(rows.map((r) => r.uid));
      this.snapshot = this.snapshot.filter((s) => !gone.has(s.uid));
    } else await this.sync(true);
  }
  async cmd_EXPUNGE(tag, args, uid) {
    if (this.selected.readOnly) return this.send(`${tag} NO Mailbox is read-only`);
    const maxUid = this.snapshot.length ? this.snapshot[this.snapshot.length - 1].uid : 0;
    await this.expunge(uid ? parseSet(text(args[0]), maxUid) : null, false);
    this.send(`${tag} OK EXPUNGE completed`);
  }

  // ---------------------------------------------------------------- COPY / MOVE
  async transfer(tag, args, uid, move) {
    const list = this.targets(text(args[0]), uid);
    const dest = resolveMailbox(this.mailbox.sub, text(args[1]));
    if (!dest) return this.send(`${tag} NO [TRYCREATE] No such mailbox`);
    const rows = this.rowsByUid();
    const src = [];
    const dst = [];
    const sub = this.mailbox.sub;
    for (const t of list) {
      const r = rows.get(t.uid);
      if (!r) continue;
      // Moving mail into or out of Spam teaches the spam filter, same as the webmail buttons.
      if (move && dest.kind === 'folder' && dest.folder === 'spam' && r.folder !== 'spam') train(sub, r, 'spam');
      if (move && r.folder === 'spam' && !(dest.kind === 'folder' && ['spam', 'trash'].includes(dest.folder))) train(sub, r, 'ham');
      let newUid;
      if (dest.kind === 'label') {
        db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)').run(r.id, dest.labelId);
        newUid = db.prepare('SELECT uid FROM message_labels WHERE message_id = ? AND label_id = ?').get(r.id, dest.labelId).uid;
        if (move) {
          if (this.selected.kind === 'label') db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(r.id, this.selected.labelId);
          else if (r.folder === 'inbox') db.prepare(`UPDATE messages SET folder = 'archive' WHERE id = ?`).run(r.id);
          else if (['trash', 'spam'].includes(r.folder)) db.prepare(`UPDATE messages SET folder = 'archive', prev_folder = NULL WHERE id = ?`).run(r.id);
        }
      } else if (move && !(this.selected.kind === 'label' && r.folder === dest.folder)) {
        if (this.selected.kind === 'label') db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(r.id, this.selected.labelId);
        const toJunk = ['trash', 'spam'].includes(dest.folder);
        db.prepare(`UPDATE messages SET prev_folder = ${toJunk ? 'folder' : 'NULL'}, folder = ?, trashed_at = ? WHERE id = ?`).run(dest.folder, toJunk ? now() : null, r.id);
        newUid = db.prepare('SELECT uid FROM messages WHERE id = ?').get(r.id).uid;
      } else if (move) {
        db.prepare('DELETE FROM message_labels WHERE message_id = ? AND label_id = ?').run(r.id, this.selected.labelId);
        newUid = r.uid;
      } else {
        const { buf } = await rawOf(r);
        const mb = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(sub);
        const id = await storeMessage(mb, buf, { folder: dest.folder, unread: !!r.unread, quiet: true });
        db.prepare('UPDATE messages SET starred = ?, answered = ? WHERE id = ?').run(r.starred, r.answered, id);
        newUid = db.prepare('SELECT uid FROM messages WHERE id = ?').get(id).uid;
      }
      src.push(t.uid); dst.push(newUid);
    }
    notify(sub, 'changed');
    const validity = db.prepare('SELECT uid_validity FROM mailboxes WHERE sub = ?').get(sub).uid_validity;
    const code = src.length ? `[COPYUID ${validity} ${src.join(',')} ${dst.join(',')}] ` : '';
    if (move) { if (code) this.send(`* OK ${code}Moved`); await this.sync(true); this.send(`${tag} OK ${uid ? 'UID ' : ''}MOVE completed`); }
    else this.send(`${tag} OK ${code}${uid ? 'UID ' : ''}COPY completed`);
  }
  async cmd_COPY(tag, args, uid) { await this.transfer(tag, args, uid, false); }
  async cmd_MOVE(tag, args, uid) { await this.transfer(tag, args, uid, true); }

  // ---------------------------------------------------------------- APPEND
  async cmd_APPEND(tag, args) {
    const dest = resolveMailbox(this.mailbox.sub, text(args[0]));
    if (!dest) return this.send(`${tag} NO [TRYCREATE] No such mailbox`);
    let i = 1;
    let flags = [];
    if (Array.isArray(args[i])) { flags = args[i].map((f) => String(text(f)).toLowerCase()); i++; }
    let date = null;
    if (args[i] && !args[i].lit) { date = parseImapDate(text(args[i])); i++; }
    const lit = args[i]?.lit;
    if (!lit) return this.send(`${tag} BAD Missing message literal`);
    const sub = this.mailbox.sub;
    const mb = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(sub);
    const folder = dest.kind === 'label' ? 'archive' : dest.folder;
    // Mail apps upload their own copy to Sent; we already saved one when it was sent, so don't duplicate it.
    const msgId = lit.toString('latin1', 0, Math.min(lit.length, 65536)).split(/\r?\n\r?\n/)[0].match(/^message-id:\s*(<[^>]+>)/im)?.[1];
    let row = folder === 'sent' && msgId && db.prepare(`SELECT id, uid FROM messages WHERE owner = ? AND folder = 'sent' AND message_id = ?`).get(sub, msgId);
    if (!row) {
      const id = await storeMessage(mb, lit, { folder, unread: !flags.includes('\\seen'), quiet: folder !== 'inbox' });
      db.prepare('UPDATE messages SET starred = ?, answered = ?, created_at = COALESCE(?, created_at) WHERE id = ?').run(flags.includes('\\flagged') ? 1 : 0, flags.includes('\\answered') ? 1 : 0, date, id);
      if (dest.kind === 'label') db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)').run(id, dest.labelId);
      row = dest.kind === 'label' ? { uid: db.prepare('SELECT uid FROM message_labels WHERE message_id = ? AND label_id = ?').get(id, dest.labelId).uid } : db.prepare('SELECT id, uid FROM messages WHERE id = ?').get(id);
    }
    notify(sub, 'changed');
    const validity = db.prepare('SELECT uid_validity FROM mailboxes WHERE sub = ?').get(sub).uid_validity;
    if (this.selected) await this.sync(true);
    this.send(`${tag} OK [APPENDUID ${validity} ${row.uid}] APPEND completed`);
  }

  // ---------------------------------------------------------------- SEARCH
  async cmd_SEARCH(tag, args, uid) {
    let a = args;
    if (String(text(a[0])).toUpperCase() === 'CHARSET') a = a.slice(2);
    const rows = this.rowsByUid();
    const maxUid = this.snapshot.length ? this.snapshot[this.snapshot.length - 1].uid : 0;
    const crit = this.compileSearch(a, maxUid);
    const hits = [];
    for (let i = 0; i < this.snapshot.length; i++) {
      const s = this.snapshot[i];
      const r = rows.get(s.uid);
      if (r && await crit(r, i + 1)) hits.push(uid ? s.uid : i + 1);
    }
    this.send(`* SEARCH${hits.length ? ' ' + hits.join(' ') : ''}`);
    if (uid) await this.sync(true);
    this.send(`${tag} OK ${uid ? 'UID ' : ''}SEARCH completed`);
  }

  compileSearch(tokens, maxUid) {
    const list = [...tokens];
    const has = (field, v) => String(field || '').toLowerCase().includes(String(v).toLowerCase());
    const addrs = (j) => json(j).map((x) => `${x.name} <${x.address}>`).join(', ');
    const day = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
    const next = () => {
      const t = list.shift();
      if (Array.isArray(t)) { const sub = this.compileSearch(t, maxUid); return sub; }
      const k = String(text(t)).toUpperCase();
      const arg = () => text(list.shift());
      switch (k) {
        case 'ALL': return () => true;
        case 'SEEN': return (r) => !r.unread;
        case 'UNSEEN': case 'NEW': return (r) => !!r.unread;
        case 'OLD': return () => true;
        case 'RECENT': return () => false;
        case 'FLAGGED': return (r) => !!r.starred;
        case 'UNFLAGGED': return (r) => !r.starred;
        case 'ANSWERED': return (r) => !!r.answered;
        case 'UNANSWERED': return (r) => !r.answered;
        case 'DELETED': return (r) => !!r.deleted_flag;
        case 'UNDELETED': return (r) => !r.deleted_flag;
        case 'DRAFT': return (r) => r.folder === 'drafts';
        case 'UNDRAFT': return (r) => r.folder !== 'drafts';
        case 'KEYWORD': arg(); return () => false;
        case 'UNKEYWORD': arg(); return () => true;
        case 'FROM': { const v = arg(); return (r) => has(`${r.from_name} <${r.from_addr}>`, v); }
        case 'TO': { const v = arg(); return (r) => has(addrs(r.to_json), v); }
        case 'CC': { const v = arg(); return (r) => has(addrs(r.cc_json), v); }
        case 'BCC': { const v = arg(); return (r) => has(addrs(r.bcc_json), v); }
        case 'SUBJECT': { const v = arg(); return (r) => has(r.subject, v); }
        case 'BODY': { const v = arg(); return (r) => has(r.text_body, v); }
        case 'TEXT': { const v = arg(); return (r) => has(`${r.subject}\n${r.from_name} ${r.from_addr}\n${r.to_json}\n${r.text_body}`, v); }
        case 'HEADER': {
          const f = arg().toLowerCase(); const v = arg();
          return async (r) => { const { tree } = await rawOf(r); return tree.headers.some((h) => h.key === f && has(h.value, v)); };
        }
        case 'LARGER': { const n = parseInt(arg(), 10); return (r) => r.size > n; }
        case 'SMALLER': { const n = parseInt(arg(), 10); return (r) => r.size < n; }
        case 'BEFORE': { const d = parseImapDate(arg()); return (r) => day(r.created_at) < d; }
        case 'ON': { const d = parseImapDate(arg()); return (r) => day(r.created_at) === d; }
        case 'SINCE': { const d = parseImapDate(arg()); return (r) => day(r.created_at) >= d; }
        case 'SENTBEFORE': { const d = parseImapDate(arg()); return (r) => day(r.date) < d; }
        case 'SENTON': { const d = parseImapDate(arg()); return (r) => day(r.date) === d; }
        case 'SENTSINCE': { const d = parseImapDate(arg()); return (r) => day(r.date) >= d; }
        case 'UID': { const set = parseSet(arg(), maxUid); return (r) => set(r.uid); }
        case 'NOT': { const c = next(); return async (r, n) => !(await c(r, n)); }
        case 'OR': { const a1 = next(); const b1 = next(); return async (r, n) => (await a1(r, n)) || (await b1(r, n)); }
        default:
          if (/^[\d*:,]+$/.test(k)) { const set = parseSet(k, this.snapshot.length); return (r, n) => set(n); }
          throw new Error(`Unsupported search key ${k}`);
      }
    };
    const all = [];
    while (list.length) all.push(next());
    return async (r, n) => { for (const c of all) if (!(await c(r, n))) return false; return true; };
  }

  // ---------------------------------------------------------------- IDLE
  async cmd_IDLE(tag) {
    this.idleTag = tag;
    this.send('+ idling');
    await this.sync(true);
    const line = await this.readLine();
    this.idleTag = null;
    if (line.trim().toUpperCase() !== 'DONE') return this.send(`${tag} BAD Expected DONE`);
    this.send(`${tag} OK IDLE terminated`);
  }
}

// ---------------------------------------------------------------- listeners

export function startImap() {
  if (!config.imapEnabled) return;
  const tlsOpts = config.tlsKey && config.tlsCert ? { key: fs.readFileSync(config.tlsKey), cert: fs.readFileSync(config.tlsCert) } : null;
  const ctx = { tls: tlsOpts };
  const plain = net.createServer((s) => new Session(s, ctx, false));
  plain.on('error', (e) => console.error('[imap]', e.message));
  plain.listen(config.imapPort, config.smtpBind, () => console.log(`[imap] listening on :${config.imapPort}${tlsOpts ? ' (STARTTLS)' : ' (no TLS certificate — sign-in allowed only from local/private networks)'}`));
  if (tlsOpts) {
    const secure = tls.createServer(tlsOpts, (s) => new Session(s, ctx, true));
    secure.on('error', (e) => console.error('[imaps]', e.message));
    secure.listen(config.imapsPort, config.smtpBind, () => console.log(`[imap] TLS listening on :${config.imapsPort}`));
  }
}
