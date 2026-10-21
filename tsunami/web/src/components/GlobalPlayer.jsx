import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Player from './Player.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { usePlayer, getPlayer, registerVideo, close, play, setNext } from '../lib/miniplayer.js';

/**
 * The app's single video player. On the watch page it covers the page's placeholder (and scrolls with it);
 * anywhere else it's the mini player in the bottom-right corner. It's always the same <video> element, so
 * playback carries on without a hiccup when you browse, and picks up exactly where it was when you go back.
 */
export default function GlobalPlayer({ rootRef }) {
  const nav = useNavigate();
  const { me } = useApp();
  const { video, startAt, slot, handlers, next } = usePlayer();
  const [box, setBox] = useState(null);
  const viewed = useRef(null);

  // Follow the placeholder's position and size (theater mode, window resizes, content loading above it).
  useLayoutEffect(() => {
    if (!slot) { setBox(null); return undefined; }
    let raf;
    const tick = () => {
      const r = slot.getBoundingClientRect();
      const root = rootRef.current?.getBoundingClientRect() || { top: 0, left: 0 };
      const b = { top: r.top - root.top, left: r.left - root.left, width: r.width, height: r.height };
      setBox((p) => (p && p.top === b.top && p.left === b.left && p.width === b.width && p.height === b.height ? p : b));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [slot, rootRef]);

  const inPage = !!slot;

  // "i" or the miniplayer button on the watch page: go back to browsing with the video in the corner.
  useEffect(() => {
    const go = () => { if (getPlayer().slot) nav(window.history.state?.idx > 0 ? -1 : '/'); };
    document.addEventListener('tsu-miniplayer', go);
    return () => document.removeEventListener('tsu-miniplayer', go);
  }, [nav]);

  const onProgress = useCallback((t, d) => {
    const v = getPlayer().video;
    if (v && me.user) api.post(`/videos/${v.id}/progress`, { t }).catch(() => {});
    getPlayer().handlers.onProgress?.(t, d);
  }, [me.user]);

  const onPlay = useCallback(() => {
    const id = getPlayer().video?.id;
    if (!id || viewed.current === id) return;
    viewed.current = id;
    setTimeout(() => api.post(`/videos/${id}/view`).catch(() => {}), 5000);
  }, []);

  /** In the mini player, autoplay continues with what the watch page had queued up next. */
  const playNext = useCallback(async () => {
    const n = getPlayer().next;
    if (!n) return;
    try {
      const v = await api.get(`/videos/${n.id}`);
      if (v.status !== 'ready') return;
      play(v);
      const rel = n.list ? null : await api.get(`/videos/${n.id}/related`).catch(() => []);
      const after = n.list ? null : rel?.[0];
      // Keep the queue going (related videos; playlists continue when you expand back to the watch page).
      setNext(after ? { id: after.id } : null);
    } catch { /* stay on the finished video */ }
  }, []);

  const onEnded = useCallback(() => {
    const s = getPlayer();
    if (s.slot) s.handlers.onEnded?.();
    else if (s.autoplay) playNext();
  }, [playNext]);
  const onNext = inPage ? handlers.onNext : next ? playNext : undefined;
  const expand = useCallback(() => {
    const s = getPlayer();
    if (s.video) nav(`/watch?v=${s.video.id}${s.list ? `&list=${s.list}` : ''}`);
  }, [nav]);

  if (!video) return null;
  const theater = inPage && handlers.theater;
  const style = inPage
    ? (box ? { position: 'absolute', top: box.top, left: box.left, width: box.width, height: box.height } : { position: 'absolute', top: 0, left: 0, width: 1, height: 1, visibility: 'hidden' })
    : undefined;

  return (
    <div style={style} className={inPage ? 'z-20' : 'fixed z-[45] right-3 bottom-3 w-[min(400px,calc(100vw-24px))] rounded-xl overflow-hidden bg-menu shadow-[0_8px_32px_rgba(0,0,0,.45)] tsu-mini-in'}>
      <Player key={video.id} src={video.hls} poster={video.thumb} subtitles={video.subtitles} enhanced={video.enhanced} startAt={startAt}
        onVideo={registerVideo} onProgress={onProgress} onPlay={onPlay} onEnded={onEnded} onNext={onNext}
        theater={theater} onTheater={inPage ? handlers.onTheater : undefined}
        mini={!inPage} onExpand={expand} onClose={close}
        className={inPage ? `w-full h-full ${theater ? '' : 'sm:rounded-xl'}` : 'w-full aspect-video'} />
      {!inPage && (
        <div className="px-3 py-2 min-w-0">
          <button type="button" onClick={expand} className="block w-full text-left text-sm font-medium truncate hover:underline">{video.title}</button>
          <Link to={`/@${video.channel?.handle}`} className="block text-xs text-fg2 truncate hover:text-fg">{video.channel?.name}</Link>
        </div>
      )}
    </div>
  );
}

