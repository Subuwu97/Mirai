// Mirai Mail's notifications: a new message in the Inbox (not spam, not filtered away). Kept by Mirai Account
// for the bell in every app, and pushed to devices with notifications on. Messages in the same conversation
// replace each other, so a busy thread is one notification.
import { config } from './config.js';
import { db } from './db.js';
import { makeNotifier } from '../../../shared/notify.js';

export const notifier = makeNotifier({ accountsUrl: config.accountsInternalUrl, clientId: config.clientId, clientSecret: config.clientSecret });

export function newMail(mailbox, messageId) {
  const m = db.prepare('SELECT thread_id, from_name, from_addr, subject, snippet FROM messages WHERE id = ?').get(messageId);
  if (!m) return;
  notifier.notify(mailbox.sub, {
    kind: 'new_mail',
    title: m.from_name || m.from_addr || 'New message',
    body: [m.subject || '(no subject)', m.snippet].filter(Boolean).join(' — ').slice(0, 300),
    url: `${config.publicUrl}/mail/inbox/${encodeURIComponent(m.thread_id)}`,
    tag: `thread:${m.thread_id}`,
  });
}
