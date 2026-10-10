// SMTP listeners:
//  - inbound (SMTP_PORT, 25 in production): mail for @domain from anywhere on the internet
//  - submission (SUBMISSION_PORT 587-style with STARTTLS, SUBMISSIONS_PORT 465-style implicit TLS):
//    authenticated sending for mail apps (app passwords) and your own services (system account)
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SMTPServer } from 'smtp-server';
import { authenticate } from 'mailauth';
import { config } from './config.js';
import { db } from './db.js';
import { isLocal, resolveLocal, ensureMailbox, addressOf } from './directory.js';
import { storeMessage, rememberContacts } from './store.js';
import { enqueueOutbound, outboundMode } from './outbound.js';
import { authenticateApp } from './appauth.js';
import { deliverInbound } from './inbound.js';

const tls = config.tlsKey && config.tlsCert ? { key: fs.readFileSync(config.tlsKey), cert: fs.readFileSync(config.tlsCert) } : null;
const maxBytes = config.maxMessageMb * 1024 * 1024;
const smtpError = (code, msg) => Object.assign(new Error(msg), { responseCode: code });
const isPrivate = (ip = '') => {
  const v = ip.replace(/^::ffff:/, '');
  return v === '::1' || v.startsWith('127.') || v.startsWith('10.') || v.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(v) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(v) || /^f[cd]/i.test(v);
};

function readStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function receivedHeader(session, rcpt) {
  const from = session.hostNameAppearsAs || 'unknown';
  return `Received: from ${from} (${session.clientHostname || 'unknown'} [${session.remoteAddress}])\r\n\tby ${config.hostname} (Mirai Mail) with ${session.transmissionType}\r\n\tid ${session.id}\r\n\tfor <${rcpt}>; ${new Date().toUTCString()}\r\n`;
}

async function checkAuth(raw, session) {
  if (!config.verifyInbound) return { headers: '', results: null };
  try {
    const res = await Promise.race([
      authenticate(raw, { ip: session.remoteAddress, helo: session.hostNameAppearsAs, mta: config.hostname, sender: session.envelope.mailFrom?.address || '' }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000)),
    ]);
    return {
      headers: res.headers || '',
      results: {
        spf: res.spf?.status?.result || 'none',
        dkim: res.dkim?.results?.some((r) => r.status?.result === 'pass') ? 'pass' : (res.dkim?.results?.length ? 'fail' : 'none'),
        dmarc: res.dmarc?.status?.result || 'none',
        dmarcPolicy: res.dmarc?.policy || null,
      },
    };
  } catch {
    return { headers: '', results: null };
  }
}

function makeSubmission(implicitTls) {
  const server = new SMTPServer({
    name: config.hostname,
    banner: 'Mirai Mail submission',
    size: maxBytes,
    authMethods: ['PLAIN', 'LOGIN'],
    allowInsecureAuth: true, // checked per-connection in onAuth
    secure: implicitTls,
    ...(tls || { hideSTARTTLS: true }),
    logger: false,
    async onAuth(auth, session, cb) {
      if (!session.secure && !isPrivate(session.remoteAddress) && !config.imapAllowInsecure) return cb(smtpError(538, '5.7.11 Encryption required: use STARTTLS or the TLS port'));
      const a = Buffer.from(crypto.createHash('sha256').update(String(auth.password || '')).digest('hex'));
      const b = Buffer.from(crypto.createHash('sha256').update(config.systemPass).digest('hex'));
      if (auth.username === config.systemUser) return crypto.timingSafeEqual(a, b) ? cb(null, { user: { system: true } }) : cb(smtpError(535, '5.7.8 Authentication failed'));
      const acct = await authenticateApp(auth.username, auth.password, session.remoteAddress);
      if (!acct) return cb(smtpError(535, '5.7.8 Authentication failed. Use your full address and an app password.'));
      cb(null, { user: { mailbox: ensureMailbox(acct) } });
    },
    onMailFrom(address, session, cb) {
      const from = address.address.toLowerCase();
      if (!isLocal(from)) return cb(smtpError(553, `5.7.1 Sender must be an @${config.domain} address`));
      const mb = session.user?.mailbox;
      if (mb) {
        const own = addressOf(mb).toLowerCase();
        const [l] = from.split('@');
        if (from !== own && l.split('+')[0] !== mb.username.toLowerCase()) return cb(smtpError(553, `5.7.1 You can only send as ${own}`));
      }
      cb();
    },
    onRcptTo(address, session, cb) {
      const a = address.address.toLowerCase();
      if (!isLocal(a)) {
        if (outboundMode() === 'off') return cb(smtpError(550, '5.7.1 This server only delivers to its own domain'));
        (session.external ||= []).push(a);
        return cb();
      }
      resolveLocal(a).then((mb) => {
        if (!mb) return cb(smtpError(mb === undefined ? 451 : 550, mb === undefined ? '4.4.3 Try again later' : `5.1.1 <${a}>: user unknown`));
        (session.targets ||= new Map()).set(mb.sub, { mb, rcpt: a });
        cb();
      }).catch(() => cb(smtpError(451, '4.3.0 Temporary failure')));
    },
    onData(stream, session, cb) {
      readStream(stream).then(async (raw) => {
        if (stream.sizeExceeded) return cb(smtpError(552, '5.3.4 Message too big'));
        const sender = session.user?.mailbox;
        let deliverRaw = raw;
        if (sender) {
          // Keep a copy in the sender's Sent folder (mail apps that also upload one are de-duplicated by Message-ID).
          if (!/^message-id:/im.test(raw.toString('latin1', 0, Math.min(raw.length, 65536)).split(/\r?\n\r?\n/)[0])) {
            deliverRaw = Buffer.concat([Buffer.from(`Message-ID: <${crypto.randomBytes(16).toString('base64url')}@${config.domain}>\r\n`), raw]);
          }
          await storeMessage(sender, deliverRaw, { folder: 'sent', unread: false, quiet: true });
          const rcpts = [...(session.envelope.rcptTo || [])].map((r) => ({ address: r.address.toLowerCase(), name: '' }));
          rememberContacts(sender.sub, rcpts);
        }
        for (const { mb, rcpt } of session.targets?.values() || []) {
          await deliverInbound(mb, Buffer.concat([Buffer.from(receivedHeader(session, rcpt)), deliverRaw]), { local: true, envelopeFrom: session.envelope.mailFrom?.address });
        }
        if (session.external?.length) {
          const subject = deliverRaw.toString('utf8', 0, 16384).match(/^subject:\s*(.*)$/im)?.[1] || '';
          enqueueOutbound({ owner: sender?.sub || null, sender: session.envelope.mailFrom.address, recipients: session.external, raw: deliverRaw, subject });
        }
        cb(null, 'Queued');
      }).catch((e) => { console.error('[smtp] submission error:', e.message); cb(smtpError(451, '4.3.0 Error')); });
    },
  });
  server.on('error', (e) => console.error(`[smtp] submission${implicitTls ? 's' : ''}:`, e.message));
  return server;
}

export function startSmtp() {
  // ---------------------------------------------------------------- inbound
  const inbound = new SMTPServer({
    name: config.hostname,
    banner: 'Mirai Mail ESMTP',
    size: maxBytes,
    authOptional: true,
    disabledCommands: tls ? ['AUTH'] : ['AUTH', 'STARTTLS'],
    ...(tls || {}),
    logger: false,
    onRcptTo(address, session, cb) {
      const a = address.address.toLowerCase();
      if (!isLocal(a)) return cb(smtpError(550, '5.7.1 Relaying denied'));
      resolveLocal(a).then((mb) => {
        if (mb === undefined) return cb(smtpError(451, '4.4.3 Directory unavailable, try again later'));
        if (!mb) return cb(smtpError(550, `5.1.1 <${a}>: user unknown`));
        (session.targets ||= new Map()).set(mb.sub, { mb, rcpt: a });
        cb();
      }).catch(() => cb(smtpError(451, '4.3.0 Temporary failure')));
    },
    onData(stream, session, cb) {
      readStream(stream).then(async (raw) => {
        if (stream.sizeExceeded) return cb(smtpError(552, `5.3.4 Message exceeds ${config.maxMessageMb} MB`));
        const auth = await checkAuth(raw, session);
        for (const { mb, rcpt } of session.targets?.values() || []) {
          const full = Buffer.concat([Buffer.from(receivedHeader(session, rcpt) + auth.headers), raw]);
          await deliverInbound(mb, full, { auth: auth.results, ip: session.remoteAddress, helo: session.hostNameAppearsAs, envelopeFrom: session.envelope.mailFrom?.address });
        }
        cb(null, 'Message accepted');
      }).catch((e) => { console.error('[smtp] inbound error:', e.message); cb(smtpError(451, '4.3.0 Could not store message')); });
    },
  });
  inbound.on('error', (e) => console.error('[smtp] inbound:', e.message));
  inbound.listen(config.smtpPort, config.smtpBind, () => console.log(`[smtp] inbound on :${config.smtpPort} for @${config.domain}`));

  makeSubmission(false).listen(config.submissionPort, config.smtpBind, () => console.log(`[smtp] submission on :${config.submissionPort}${tls ? ' (STARTTLS)' : ''}`));
  if (tls) makeSubmission(true).listen(config.submissionsPort, config.smtpBind, () => console.log(`[smtp] submission (TLS) on :${config.submissionsPort}`));
}

