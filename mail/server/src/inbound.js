// Everything that happens when a message arrives for a local mailbox:
// blocklist → spam scoring → filters → store → un-snooze the conversation → vacation auto-reply.
import { simpleParser } from 'mailparser';
import { db, now } from './db.js';
import { storeMessage, notify } from './store.js';
import { scoreMessage } from './spam.js';
import { runFilters, messageInfo, forwardCopy, maybeAutoReply } from './filters.js';
import { newMail } from './notify.js';

export async function deliverInbound(mailbox, raw, ctx = {}) {
  const parsed = await simpleParser(raw, { skipTextToHtml: true, skipImageLinks: true, keepCidLinks: true });
  parsed.size = raw.length;
  const fromAddr = String(parsed.from?.value?.[0]?.address || '').toLowerCase();
  const info = messageInfo(parsed);

  // 1. Blocked senders go straight to Spam.
  const blocked = fromAddr && db.prepare('SELECT 1 FROM blocked_senders WHERE owner = ? AND (address = ? OR address = ?)').get(mailbox.sub, fromAddr, '@' + fromAddr.split('@')[1]);

  // 2. Spam score (internal mail between local accounts is trusted unless blocked).
  const spam = blocked
    ? { score: 100, spam: true, reasons: [{ points: 100, text: 'You blocked this sender.' }] }
    : await scoreMessage(parsed, { owner: mailbox.sub, auth: ctx.auth, ip: ctx.ip, local: !!ctx.local });

  // 3. Filters
  const f = runFilters(mailbox.sub, info);
  let isSpam = spam.spam;
  if (f.never_spam && !blocked) isSpam = false;
  if (f.spam) isSpam = true;
  let folder = isSpam ? 'spam' : f.delete ? 'trash' : f.skip_inbox ? 'archive' : 'inbox';

  const id = await storeMessage(mailbox, raw, {
    folder, parsed, unread: !f.mark_read, quiet: folder !== 'inbox',
    authResults: ctx.auth ? JSON.stringify({ spf: ctx.auth.spf, dkim: ctx.auth.dkim, dmarc: ctx.auth.dmarc }) : null,
  });
  db.prepare('UPDATE messages SET spam_json = ?, starred = ?, important = ? WHERE id = ?')
    .run(JSON.stringify({ score: spam.score, threshold: spam.threshold, reasons: spam.reasons.slice(0, 6), filters: f.matched || 0 }),
      f.star ? 1 : 0, f.always_important ? 1 : 0, id);
  if (folder === 'trash') db.prepare('UPDATE messages SET trashed_at = ?, prev_folder = ? WHERE id = ?').run(now(), 'inbox', id);
  for (const labelId of f.labels) {
    if (db.prepare('SELECT 1 FROM labels WHERE id = ? AND owner = ?').get(labelId, mailbox.sub)) db.prepare('INSERT OR IGNORE INTO message_labels (message_id, label_id) VALUES (?,?)').run(id, labelId);
  }

  // 4. A new reply brings a snoozed conversation back, like Gmail.
  if (folder === 'inbox') {
    const t = db.prepare('SELECT thread_id FROM messages WHERE id = ?').get(id).thread_id;
    db.prepare(`UPDATE messages SET folder = 'inbox', snoozed_until = NULL, bumped_at = ? WHERE owner = ? AND thread_id = ? AND folder = 'snoozed'`).run(now(), mailbox.sub, t);
  }

  // 5. Forwarding and vacation replies (never for spam).
  if (!isSpam && !ctx.forwarded) {
    for (const to of f.forwards) await forwardCopy(mailbox, raw, to).catch((e) => console.error('[filters] forward failed', e.message));
    // Auto-reply only to mail that lands in the inbox (not filtered away, archived or deleted).
    if (folder === 'inbox') await maybeAutoReply(mailbox, parsed, { storeSent: (r) => storeMessage(mailbox, r, { folder: 'sent', unread: false, quiet: true }) }).catch((e) => console.error('[vacation]', e.message));
  }
  notify(mailbox.sub, 'changed');
  if (folder === 'inbox') newMail(mailbox, id);
  return { id, folder, spam };
}
