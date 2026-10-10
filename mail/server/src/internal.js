// Server-to-server API for the rest of the suite. Mirai Calendar sends meeting invitations, updates,
// cancellations and RSVPs through here, from the person's own address (JWT signed with SUITE_SECRET, audience "mail").
import express from 'express';
import { verifySuiteToken } from './suite.js';
import { ensureMailbox } from './directory.js';
import { sendMessage, SendError } from './compose.js';

export const internal = express.Router();

internal.use(async (req, res, next) => {
  const h = req.get('authorization') || '';
  try {
    const p = await verifySuiteToken(h.startsWith('Bearer ') ? h.slice(7) : '');
    if (!p.sub || !p.username) throw new Error('claims');
    req.mailbox = ensureMailbox({ sub: p.sub, username: p.username, name: p.name, picture: p.picture });
    next();
  } catch { res.status(401).json({ error: 'unauthorized' }); }
});

/** { to: [{email, name}], subject, text, ics, method } */
internal.post('/calendar-mail', async (req, res) => {
  const b = req.body || {};
  if (!['REQUEST', 'CANCEL', 'REPLY', 'PUBLISH'].includes(String(b.method).toUpperCase()) || !b.ics) return res.status(400).json({ error: 'bad_request' });
  try {
    const r = await sendMessage(req.mailbox, {
      to: [].concat(b.to || []).map((t) => ({ address: t.email, name: t.name || '' })),
      subject: String(b.subject || '').slice(0, 300), text: String(b.text || ''),
      icalEvent: { method: String(b.method).toUpperCase(), content: String(b.ics) },
    });
    res.json({ sent: [].concat(b.to || []).length, ...r });
  } catch (e) {
    if (e instanceof SendError) return res.status(e.status).json({ error: 'send_failed', message: e.message });
    console.error('[mail internal]', e);
    res.status(500).json({ error: 'server_error', message: e.message });
  }
});
