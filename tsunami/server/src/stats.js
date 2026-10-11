// Live counters on the watch page: likes, dislikes, views, comments, subscribers and members update for
// everyone watching as they change (Server-Sent Events). Watchers subscribe to a video and its channel.
import { db } from './db.js';

const watchers = new Map(); // key ('v:<id>' | 'c:<id>') -> Set<res>

export function watchStats(videoId, channelId, req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const keys = [`v:${videoId}`, `c:${channelId}`];
  for (const k of keys) { if (!watchers.has(k)) watchers.set(k, new Set()); watchers.get(k).add(res); }
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    for (const k of keys) { watchers.get(k)?.delete(res); if (!watchers.get(k)?.size) watchers.delete(k); }
  });
}

const send = (key, data) => {
  for (const res of watchers.get(key) || []) res.write(`event: stats\ndata: ${JSON.stringify(data)}\n\n`);
};

// Coalesce bursts (e.g. many likes in a second) into one update per key.
const pending = new Map();
function soon(key, compute) {
  if (!watchers.has(key) || pending.has(key)) return;
  pending.set(key, setTimeout(() => { pending.delete(key); try { send(key, compute()); } catch { /* row gone */ } }, 300));
}

export function videoChanged(videoId) {
  soon(`v:${videoId}`, () => {
    const v = db.prepare('SELECT views, likes, dislikes, comment_count FROM videos WHERE id = ?').get(videoId);
    return { video_id: videoId, views: v.views, likes: v.likes, dislikes: v.dislikes, comment_count: v.comment_count };
  });
}

export function channelChanged(channelId) {
  soon(`c:${channelId}`, () => ({
    channel_id: channelId,
    subscribers: db.prepare('SELECT COUNT(*) n FROM subscriptions WHERE channel_id = ?').get(channelId).n,
    members: db.prepare('SELECT COUNT(*) n FROM memberships WHERE channel_id = ?').get(channelId).n,
  }));
}

export const watcherCount = () => [...watchers.values()].reduce((n, s) => n + s.size, 0);
