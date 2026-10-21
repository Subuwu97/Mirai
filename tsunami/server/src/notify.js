// Tsunami's notifications (shown under the bell in every app, and as push notifications on devices that
// turned them on): new uploads and live streams from subscriptions, comments, replies, hearts, new members,
// admin actions on your channel and videos (takedowns, 18+ restrictions), and Tsunami roles given or taken away.
import { config } from './config.js';
import { db } from './db.js';
import { makeNotifier } from '../../../shared/notify.js';

export const notifier = makeNotifier({ accountsUrl: config.accountsInternalUrl, clientId: config.clientId, clientSecret: config.clientSecret });

if (!db.prepare('PRAGMA table_info(videos)').all().some((c) => c.name === 'announced')) {
  db.exec('ALTER TABLE videos ADD COLUMN announced INTEGER NOT NULL DEFAULT 0');
  // Videos that were already out before notifications existed shouldn't announce themselves now.
  db.exec(`UPDATE videos SET announced = 1 WHERE status = 'ready' AND visibility IN ('public', 'members')`);
}

const abs = (u) => (!u ? undefined : /^https?:/i.test(u) ? u : `${config.publicUrl}${u}`);
const subOfUser = db.prepare('SELECT sub FROM users WHERE id = ?');
const channelInfo = db.prepare(`SELECT c.*, u.sub AS owner_sub, COALESCE(c.avatar, CASE WHEN c.is_primary = 1 THEN u.picture END) AS av
  FROM channels c JOIN users u ON u.id = c.user_id WHERE c.id = ?`);
const subscriberSubs = (channelId) => db.prepare('SELECT u.sub FROM subscriptions s JOIN users u ON u.id = s.user_id WHERE s.channel_id = ?').all(channelId).map((r) => r.sub);
const memberSubs = (channelId, minLevel) => db.prepare(`SELECT u.sub FROM memberships m JOIN membership_tiers t ON t.id = m.tier_id JOIN users u ON u.id = m.user_id
  WHERE m.channel_id = ? AND t.position >= ?`).all(channelId, minLevel || 1).map((r) => r.sub);
const short = (s, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Tells subscribers about a video once it's ready and public (members, for members-only videos). Safe to call repeatedly. */
export function announceVideo(videoId) {
  const v = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
  if (!v || v.announced || v.status !== 'ready' || !['public', 'members'].includes(v.visibility) || v.live_stream_id) return;
  const c = channelInfo.get(v.channel_id);
  if (!c || c.status === 'suspended') return;
  db.prepare('UPDATE videos SET announced = 1 WHERE id = ?').run(v.id);
  const members = v.visibility === 'members';
  notifier.notify(members ? memberSubs(c.id, v.members_tier) : subscriberSubs(c.id), {
    kind: members ? 'members_video' : 'new_video',
    title: members ? `New members-only video from ${c.name}` : `${c.name} uploaded: ${short(v.title, 90)}`,
    body: members ? v.title : v.is_short ? 'New Short' : '',
    url: `${config.publicUrl}${v.is_short ? `/shorts/${v.id}` : `/watch?v=${v.id}`}`,
    icon: abs(c.av), image: v.age_restricted ? undefined : abs(v.thumb),
  });
}

export function announceLive(channelId, streamId, title) {
  const c = channelInfo.get(channelId);
  if (!c) return;
  notifier.notify(subscriberSubs(c.id), {
    kind: 'live', title: `${c.name} is live now`, body: title, tag: `live:${c.id}`,
    url: `${config.publicUrl}/live/${streamId}`, icon: abs(c.av),
  });
}

/** New comment → video owner; reply → the person replied to. Nobody is told about their own comment. */
export function commentPosted(v, commenterUserId, commenterName, text, replyTo) {
  const me = subOfUser.get(commenterUserId)?.sub;
  const url = `${config.publicUrl}/watch?v=${v.id}`;
  if (replyTo) {
    const to = subOfUser.get(replyTo.user_id)?.sub;
    if (to && to !== me) notifier.notify(to, { kind: 'comment_reply', title: `${commenterName} replied to your comment`, body: short(text), url, image: abs(v.thumb) });
  }
  const owner = subOfUser.get(v.ch_user)?.sub;
  if (owner && owner !== me && (!replyTo || subOfUser.get(replyTo.user_id)?.sub !== owner)) {
    notifier.notify(owner, { kind: 'comment', title: `${commenterName} commented on "${short(v.title, 60)}"`, body: short(text), url, image: abs(v.thumb) });
  }
}

export function commentHearted(v, comment) {
  const to = subOfUser.get(comment.user_id)?.sub;
  if (!to || comment.user_id === v.ch_user) return;
  notifier.notify(to, { kind: 'comment_heart', title: `❤ ${v.ch_name} loved your comment`, body: short(comment.text), url: `${config.publicUrl}/watch?v=${v.id}`, icon: abs(v.ch_avatar) });
}

export function memberJoined(channelId, userId, tierName) {
  const c = channelInfo.get(channelId);
  const who = db.prepare(`SELECT COALESCE(pc.name, u.name) AS name FROM users u LEFT JOIN channels pc ON pc.user_id = u.id AND pc.is_primary = 1 WHERE u.id = ?`).get(userId);
  if (c && who) notifier.notify(c.owner_sub, { kind: 'new_member', title: `${who.name} joined ${c.name}`, body: `${tierName} membership`, url: `${config.publicUrl}/studio/memberships` });
}

export function videoRemoved(videoId, reason) {
  const v = db.prepare('SELECT v.title, u.sub FROM videos v JOIN channels c ON c.id = v.channel_id JOIN users u ON u.id = c.user_id WHERE v.id = ?').get(videoId);
  if (v) notifier.notify(v.sub, { kind: 'video_removed', title: `Your video "${short(v.title, 60)}" was removed`, body: reason, url: `${config.publicUrl}/studio/content` });
}

export function channelStatusChanged(channelId, status, reason) {
  const c = channelInfo.get(channelId);
  if (!c) return;
  notifier.notify(c.owner_sub, status === 'suspended'
    ? { kind: 'channel_suspended', title: `${c.name} was suspended`, body: reason || 'Contact the server admin for details.', url: `${config.publicUrl}/studio` }
    : { kind: 'channel_reinstated', title: `${c.name} was reinstated`, body: 'You can upload and go live again.', url: `${config.publicUrl}/studio` });
}

const videoOwner = (videoId) => db.prepare('SELECT v.id, v.title, u.sub FROM videos v JOIN channels c ON c.id = v.channel_id JOIN users u ON u.id = c.user_id WHERE v.id = ?').get(videoId);

/** The automatic check age-restricted a video: the creator learns why and that they can ask for a review. */
export function ageRestricted(videoId, why) {
  const v = videoOwner(videoId);
  if (v) notifier.notify(v.sub, { kind: 'age_restricted', title: `"${short(v.title, 60)}" is now age-restricted (18+)`,
    body: `${why} Only signed-in viewers aged 18 or over can watch it. If this is wrong, ask for a review in Studio.`, url: `${config.publicUrl}/studio/content?edit=${v.id}` });
}

/** A moderator or admin set or cleared the 18+ restriction, or (kept) looked at the creator's review request and left it. */
export function ageDecision(videoId, restricted, note, kept = false) {
  const v = videoOwner(videoId);
  const t = short(v?.title || '', 60);
  if (v) notifier.notify(v.sub, { kind: 'age_decision', title: kept ? `A moderator reviewed "${t}": the age restriction stays` : restricted ? `"${t}" was age-restricted (18+) by a moderator` : `The age restriction on "${t}" was removed`,
    body: note || (restricted ? 'Only signed-in viewers aged 18 or over can watch it.' : 'Everyone can watch it again.'), url: `${config.publicUrl}/studio/content?edit=${v.id}` });
}

const ROLE_NAMES = { admin: 'an admin', moderator: 'a moderator' };
/** Someone was given a Tsunami role, or lost one. */
export function roleChanged(userId, role, oldRole, byName) {
  const to = subOfUser.get(userId)?.sub;
  if (!to) return;
  notifier.notify(to, role
    ? { kind: 'role_granted', title: `You're now ${ROLE_NAMES[role]} on Tsunami`, body: `${byName} gave you this role. The admin panel is in your account menu.`, url: `${config.publicUrl}/admin` }
    : { kind: 'role_removed', title: `You're no longer ${ROLE_NAMES[oldRole] || 'staff'} on Tsunami`, body: `${byName} removed your role.`, url: `${config.publicUrl}/` });
}
