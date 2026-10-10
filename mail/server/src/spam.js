// Spam scoring: sender authentication, DNS blocklists, content heuristics, dangerous attachments,
// and a naive-Bayes filter that learns from "Report spam" / "Not spam" (per user + server-wide).
import dns from 'node:dns/promises';
import { config } from './config.js';
import { db } from './db.js';

const PHRASES = [
  'act now', '100% free', 'you have won', "you've won", 'claim your prize', 'winner', 'urgent action required', 'verify your account',
  'account suspended', 'password expires', 'confirm your identity', 'unusual sign-in activity', 'bitcoin', 'crypto investment',
  'guaranteed income', 'work from home', 'wire transfer', 'western union', 'lottery', 'inheritance', 'beneficiary', 'risk-free',
  'limited time offer', 'no credit check', 'lowest price', 'miracle', 'weight loss', 'cheap meds', 'viagra', 'casino', 'dear friend',
  'kindly', 'million dollars', 'gift card', 'final notice', 'your invoice is overdue',
];
const DANGEROUS = /\.(exe|scr|js|jse|vbs|vbe|bat|cmd|com|pif|jar|msi|ps1|hta|wsf|lnk|iso|img|cpl|reg)$/i;
const MACRO = /\.(docm|xlsm|pptm|xlsb)$/i;
const SHORTENERS = /^(bit\.ly|tinyurl\.com|goo\.gl|is\.gd|cutt\.ly|ow\.ly|t\.ly|rebrand\.ly|shorturl\.at)$/i;

const domainOf = (addr = '') => String(addr).split('@')[1]?.toLowerCase() || '';
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const baseDomain = (h) => h.split('.').slice(-2).join('.');

// ---------------------------------------------------------------- Bayes
export function tokens({ subject = '', text = '', from = '', html = '' }) {
  const out = new Set();
  const words = `${subject} ${subject} ${String(text).slice(0, 20000)}`.toLowerCase().match(/[a-z0-9$€£'-]{3,20}/g) || [];
  for (const w of words) out.add(w.replace(/^'+|'+$/g, ''));
  const d = domainOf(from);
  if (d) out.add(`from:${d}`);
  for (const m of String(html).matchAll(/href=["']?(https?:\/\/[^"'\s>]+)/gi)) { const h = hostOf(m[1]); if (h) out.add(`url:${baseDomain(h)}`); }
  return [...out];
}

function model(owner) {
  const t = db.prepare('SELECT spam, ham FROM spam_totals WHERE owner = ?').get(owner) || { spam: 0, ham: 0 };
  return t;
}

export function bayesProbability(owner, toks) {
  const mine = model(owner);
  const all = model('');
  const use = mine.spam >= 10 && mine.ham >= 10 ? owner : all.spam >= 20 && all.ham >= 20 ? '' : null;
  if (use === null || !toks.length) return null;
  const tot = use === owner ? mine : all;
  const get = db.prepare('SELECT spam, ham FROM spam_tokens WHERE owner = ? AND token = ?');
  const scored = [];
  for (const t of toks) {
    const r = get.get(use, t);
    if (!r) continue;
    const n = r.spam + r.ham;
    const ps = (r.spam / Math.max(tot.spam, 1)) / ((r.spam / Math.max(tot.spam, 1)) + (r.ham / Math.max(tot.ham, 1)) || 1);
    const f = (0.5 + n * ps) / (1 + n); // Robinson smoothing
    scored.push(f);
  }
  if (scored.length < 3) return null;
  scored.sort((a, b) => Math.abs(b - 0.5) - Math.abs(a - 0.5));
  const top = scored.slice(0, 15).map((f) => Math.min(0.99, Math.max(0.01, f)));
  const ln = top.reduce((s, f) => s + Math.log(1 - f) - Math.log(f), 0);
  return 1 / (1 + Math.exp(ln));
}

/** Learn from a message the user marked spam / not spam. Re-training the same message flips its earlier verdict. */
export function train(owner, messageRow, verdict) {
  const prev = db.prepare('SELECT verdict FROM spam_trained WHERE message_id = ?').get(messageRow.id);
  if (prev?.verdict === verdict) return;
  const toks = tokens({ subject: messageRow.subject, text: messageRow.text_body, from: messageRow.from_addr, html: messageRow.html_body || '' });
  const upTok = db.prepare(`INSERT INTO spam_tokens (owner, token, spam, ham) VALUES (?,?,?,?)
    ON CONFLICT(owner, token) DO UPDATE SET spam = MAX(0, spam + excluded.spam), ham = MAX(0, ham + excluded.ham)`);
  const upTot = db.prepare(`INSERT INTO spam_totals (owner, spam, ham) VALUES (?,?,?)
    ON CONFLICT(owner) DO UPDATE SET spam = MAX(0, spam + excluded.spam), ham = MAX(0, ham + excluded.ham)`);
  const s = verdict === 'spam' ? 1 : 0;
  const h = verdict === 'ham' ? 1 : 0;
  db.transaction(() => {
    for (const o of [owner, '']) {
      for (const t of toks) upTok.run(o, t, s - (prev ? h : 0), h - (prev ? s : 0));
      upTot.run(o, s - (prev ? h : 0), h - (prev ? s : 0));
    }
    db.prepare('INSERT OR REPLACE INTO spam_trained (message_id, verdict) VALUES (?,?)').run(messageRow.id, verdict);
  })();
}

// ---------------------------------------------------------------- DNS blocklists
async function dnsblHits(ip) {
  const v4 = String(ip || '').replace(/^::ffff:/, '');
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(v4) || /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v4)) return [];
  const rev = v4.split('.').reverse().join('.');
  const hits = await Promise.all(config.dnsbl.map(async (zone) => {
    try {
      const addrs = await Promise.race([dns.resolve4(`${rev}.${zone}`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 4000))]);
      // 127.255.255.x means "query refused" (e.g. public resolvers at Spamhaus), not a listing.
      return addrs.some((a) => a.startsWith('127.') && !a.startsWith('127.255.255.')) ? zone : null;
    } catch { return null; }
  }));
  return hits.filter(Boolean);
}

// ---------------------------------------------------------------- scoring
/**
 * parsed: mailparser result. ctx: { owner, auth: {spf,dkim,dmarc,dmarcPolicy}|null, ip, local }
 * Returns { score, spam, reasons: [{points, text}] }
 */
export async function scoreMessage(parsed, ctx) {
  const reasons = [];
  const add = (points, text) => reasons.push({ points, text });
  const from = parsed.from?.value?.[0] || {};
  const fromAddr = String(from.address || '').toLowerCase();
  const fromName = String(from.name || '');
  const subject = parsed.subject || '';
  const text = parsed.text || '';
  const html = parsed.html ? String(parsed.html) : '';
  const headers = parsed.headers;

  if (!ctx.local) {
    const a = ctx.auth;
    if (a) {
      if (a.dmarc === 'fail') add(['reject', 'quarantine'].includes(a.dmarcPolicy) ? 6 : 2, `It failed DMARC: ${domainOf(fromAddr)} says unauthenticated mail like this should be ${a.dmarcPolicy === 'reject' ? 'rejected' : a.dmarcPolicy === 'quarantine' ? 'quarantined' : 'monitored'}.`);
      if (a.spf === 'fail' && a.dkim !== 'pass') add(2.5, "The sending server isn't allowed to send mail for this domain (SPF fail).");
      else if (a.spf === 'softfail' && a.dkim !== 'pass') add(1, 'The sending server is probably not authorized for this domain (SPF softfail).');
      if (a.dkim === 'fail') add(1, 'Its DKIM signature is broken.');
      if (a.spf === 'none' && a.dkim === 'none' && a.dmarc === 'none') add(1, "The sender's domain doesn't authenticate its mail at all.");
      if (a.dmarc === 'pass') add(-1, 'Sender authentication passed (DMARC).');
    }
    const listed = await dnsblHits(ctx.ip);
    if (listed.length) add(Math.min(7, 5 * listed.length), `It came from a server on a spam blocklist (${listed.join(', ')}).`);
  }

  if (!headers.get('message-id')) add(1, 'It has no Message-ID header.');
  if (!headers.get('date')) add(1, 'It has no Date header.');
  else if (parsed.date && parsed.date.getTime() > Date.now() + 864e5) add(1.5, 'It is dated in the future.');

  const letters = subject.replace(/[^A-Za-z]/g, '');
  if (letters.length > 10 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) add(1.5, 'The subject is mostly capital letters.');
  if ((subject.match(/!/g) || []).length >= 3) add(1, 'The subject has lots of exclamation marks.');

  const hay = `${subject}\n${text.slice(0, 20000)}`.toLowerCase();
  const found = PHRASES.filter((p) => hay.includes(p));
  if (found.length) add(Math.min(3, found.length * 0.7), `It uses phrases common in spam (${found.slice(0, 3).map((f) => `"${f}"`).join(', ')}).`);

  const nameEmail = fromName.match(/[^\s<>@"]+@[^\s<>@"]+\.[a-z]{2,}/i)?.[0]?.toLowerCase();
  if (nameEmail && nameEmail !== fromAddr) add(2.5, `The sender's name shows a different address (${nameEmail}) than the one it was really sent from.`);
  const replyTo = parsed.replyTo?.value?.[0]?.address?.toLowerCase();
  if (replyTo && domainOf(replyTo) && baseDomain(domainOf(replyTo)) !== baseDomain(domainOf(fromAddr))) add(1, 'Replies would go to a different domain than the sender.');

  let mismatch = 0;
  let ipLinks = 0;
  let shorteners = 0;
  for (const m of html.matchAll(/<a\b[^>]*href=["']?(https?:\/\/[^"'\s>]+)[^>]*>([\s\S]*?)<\/a>/gi)) {
    const host = hostOf(m[1]);
    const label = m[2].replace(/<[^>]+>/g, '').trim();
    const shown = label.match(/(?:https?:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i)?.[1]?.toLowerCase().replace(/^www\./, '');
    if (shown && host && /\.[a-z]{2,}$/i.test(shown) && baseDomain(shown) !== baseDomain(host)) mismatch++;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) ipLinks++;
    if (SHORTENERS.test(host)) shorteners++;
  }
  if (mismatch) add(2.5, 'A link shows one address but goes to a different site.');
  if (ipLinks) add(2, 'It links to a bare IP address instead of a website name.');
  if (shorteners) add(0.5, 'It hides links behind URL shorteners.');
  if (html && text.replace(/\s+/g, '').length < 30 && /<img/i.test(html)) add(1.5, "It's mostly images with almost no text.");

  const atts = parsed.attachments || [];
  const bad = atts.find((a) => DANGEROUS.test(a.filename || ''));
  if (bad) add(6, `It has a potentially harmful attachment (${bad.filename}).`);
  const macro = atts.find((a) => MACRO.test(a.filename || ''));
  if (macro) add(2, `It has an Office file that can run macros (${macro.filename}).`);

  if (ctx.owner && fromAddr && db.prepare('SELECT 1 FROM contacts WHERE owner = ? AND address = ?').get(ctx.owner, fromAddr)) add(-3, "You've emailed this sender before.");
  if (domainOf(fromAddr) === config.domain && (ctx.local || ctx.auth?.dmarc === 'pass' || ctx.auth?.spf === 'pass')) add(-2, `It's from your own domain (${config.domain}).`);

  const p = ctx.owner ? bayesProbability(ctx.owner, tokens({ subject, text, from: fromAddr, html })) : null;
  if (p !== null) {
    if (p > 0.95) add(4.5, "It's similar to messages you've marked as spam.");
    else if (p > 0.8) add(2.5, 'It looks somewhat like messages you\'ve marked as spam.');
    else if (p < 0.1) add(-2, "It's similar to messages you've said aren't spam.");
  }

  const score = Math.round(reasons.reduce((s, r) => s + r.points, 0) * 10) / 10;
  return { score, spam: score >= config.spamThreshold, threshold: config.spamThreshold, reasons: reasons.sort((a, b) => b.points - a.points) };
}
