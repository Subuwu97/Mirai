// Outbound delivery to other domains, with retries, DKIM signing and bounce messages.
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { config, dkimKey } from './config.js';
import { db, now, newId, json } from './db.js';
import { storeMessage } from './store.js';

const BACKOFF_MIN = [1, 5, 15, 30, 60, 120, 240, 480, 720];
const GIVE_UP_MS = 3 * 864e5;

function dkimOptions() {
  const key = dkimKey();
  return key ? { domainName: config.domain, keySelector: config.dkimSelector, privateKey: key } : undefined;
}

let relay = null;
function relayTransport() {
  if (!relay) relay = nodemailer.createTransport(config.outbound, { dkim: dkimOptions(), name: config.hostname });
  return relay;
}

export function outboundMode() {
  if (config.outbound === 'off') return 'off';
  if (/^smtps?:\/\//.test(config.outbound)) return 'relay';
  return 'direct';
}

export function enqueueOutbound({ owner = null, sender, recipients, raw, subject = '' }) {
  const id = newId();
  const rel = `outbound/${id}.eml`;
  fs.writeFileSync(path.join(config.dataDir, rel), raw);
  db.prepare('INSERT INTO outbound (id, owner, sender, recipients, raw_path, subject, next_attempt, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, owner, sender, JSON.stringify(recipients), rel, subject, now(), now());
  setImmediate(pump);
  return id;
}

async function mxHosts(domain) {
  try {
    const mx = await dns.resolveMx(domain);
    if (mx.length) return mx.sort((a, b) => a.priority - b.priority).map((m) => m.exchange);
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
      // RFC 5321: no MX record means try the domain itself.
      try { await dns.lookup(domain); return [domain]; } catch { throw Object.assign(new Error(`Domain ${domain} has no mail server`), { permanent: true }); }
    }
    throw e;
  }
  return [domain];
}

/** Returns { delivered: [], temp: [{rcpt,error}], perm: [{rcpt,error}] } */
async function deliver(row, raw) {
  const rcpts = json(row.recipients);
  const out = { delivered: [], temp: [], perm: [] };
  const mode = outboundMode();
  if (mode === 'off') {
    rcpts.forEach((r) => out.perm.push({ rcpt: r, error: 'Sending to other domains is turned off on this server (OUTBOUND=off).' }));
    return out;
  }
  if (mode === 'relay') {
    try {
      const info = await relayTransport().sendMail({ envelope: { from: row.sender, to: rcpts }, raw });
      out.delivered.push(...(info.accepted || rcpts));
      for (const r of info.rejected || []) out.perm.push({ rcpt: r, error: 'Rejected by relay' });
    } catch (e) {
      const bucket = e.responseCode >= 500 ? out.perm : out.temp;
      rcpts.forEach((r) => bucket.push({ rcpt: r, error: e.response || e.message }));
    }
    return out;
  }
  // direct: one connection per recipient domain, trying MX hosts in priority order
  const byDomain = {};
  for (const r of rcpts) (byDomain[r.split('@')[1].toLowerCase()] ||= []).push(r);
  for (const [domain, list] of Object.entries(byDomain)) {
    let hosts;
    try { hosts = await mxHosts(domain); } catch (e) {
      list.forEach((r) => (e.permanent ? out.perm : out.temp).push({ rcpt: r, error: e.message }));
      continue;
    }
    let lastErr = null;
    let done = false;
    for (const host of hosts) {
      const t = nodemailer.createTransport({
        host, port: 25, secure: false, name: config.hostname, dkim: dkimOptions(),
        tls: { rejectUnauthorized: false }, connectionTimeout: 30e3, greetingTimeout: 30e3, socketTimeout: 120e3,
      });
      try {
        const info = await t.sendMail({ envelope: { from: row.sender, to: list }, raw });
        out.delivered.push(...(info.accepted || []));
        for (const r of info.rejected || []) out.perm.push({ rcpt: r, error: info.rejectedErrors?.find((x) => x.recipient === r)?.response || 'Recipient rejected' });
        done = true;
        break;
      } catch (e) {
        lastErr = e;
        if (e.responseCode >= 500) { list.forEach((r) => out.perm.push({ rcpt: r, error: e.response || e.message })); done = true; break; }
      } finally { t.close(); }
    }
    if (!done) list.forEach((r) => out.temp.push({ rcpt: r, error: lastErr?.response || lastErr?.message || 'Could not connect' }));
  }
  return out;
}

async function bounce(row, failures, raw) {
  if (!row.owner) { console.warn(`[outbound] undeliverable system mail to ${failures.map((f) => f.rcpt).join(', ')}`); return; }
  const mailbox = db.prepare('SELECT * FROM mailboxes WHERE sub = ?').get(row.owner);
  if (!mailbox) return;
  const head = raw.toString('utf8', 0, Math.min(raw.length, 64 * 1024)).split(/\r?\n\r?\n/)[0];
  const origId = head.match(/^message-id:\s*(<[^>]+>)/im)?.[1];
  const list = failures.map((f) => `  ${f.rcpt}\n    ${String(f.error).replace(/\s+/g, ' ').slice(0, 400)}`).join('\n\n');
  const msg = new MailComposer({
    from: `Mail Delivery Subsystem <mailer-daemon@${config.domain}>`,
    to: `${mailbox.username}@${config.domain}`,
    subject: `Delivery Status Notification (Failure)${row.subject ? `: ${row.subject}` : ''}`,
    inReplyTo: origId, references: origId,
    text: `Your message wasn't delivered to:\n\n${list}\n\nThe recipient's server rejected it or couldn't be reached for ${failures[0]?.gaveUp ? '3 days' : 'a permanent reason'}.\n\n----- Original message headers -----\n${head}`,
    headers: { 'Auto-Submitted': 'auto-replied' },
  });
  const built = await msg.compile().build();
  await storeMessage(mailbox, built, { folder: 'inbox' });
}

let running = false;
export async function pump() {
  if (running) return;
  running = true;
  try {
    const due = db.prepare('SELECT * FROM outbound WHERE next_attempt <= ? ORDER BY next_attempt LIMIT 20').all(now());
    for (const row of due) {
      const file = path.join(config.dataDir, row.raw_path);
      if (!fs.existsSync(file)) { db.prepare('DELETE FROM outbound WHERE id = ?').run(row.id); continue; }
      const raw = fs.readFileSync(file);
      const res = await deliver(row, raw);
      const attempts = row.attempts + 1;
      const expired = now() - row.created_at > GIVE_UP_MS;
      const perm = [...res.perm, ...(expired ? res.temp.map((t) => ({ ...t, gaveUp: true })) : [])];
      if (res.delivered.length) console.log(`[outbound] ${row.id} delivered to ${res.delivered.join(', ')}`);
      if (perm.length) { console.warn(`[outbound] ${row.id} failed for ${perm.map((p) => p.rcpt).join(', ')}: ${perm[0].error}`); await bounce(row, perm, raw).catch((e) => console.error('[outbound] bounce failed', e.message)); }
      if (res.temp.length && !expired) {
        const wait = BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] * 60e3;
        db.prepare('UPDATE outbound SET recipients = ?, attempts = ?, next_attempt = ?, last_error = ? WHERE id = ?')
          .run(JSON.stringify(res.temp.map((t) => t.rcpt)), attempts, now() + wait, String(res.temp[0].error).slice(0, 500), row.id);
        console.warn(`[outbound] ${row.id} will retry ${res.temp.length} recipient(s) in ${wait / 60e3} min: ${res.temp[0].error}`);
      } else {
        db.prepare('DELETE FROM outbound WHERE id = ?').run(row.id);
        fs.rm(file, { force: true }, () => {});
      }
    }
  } catch (e) {
    console.error('[outbound] queue error:', e.message);
  } finally {
    running = false;
  }
}

export function startOutbound() {
  setInterval(pump, 20e3).unref();
  pump();
  const mode = outboundMode();
  console.log(`[outbound] mode: ${mode}${mode === 'relay' ? ` via ${new URL(config.outbound).hostname}` : ''}${dkimKey() ? `, DKIM selector "${config.dkimSelector}"` : ', no DKIM key'}`);
}

export const queueSize = () => db.prepare('SELECT COUNT(*) n FROM outbound').get().n;
