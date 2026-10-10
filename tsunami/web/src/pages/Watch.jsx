import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Player from '../components/Player.jsx';
import { VideoRow } from '../components/VideoCard.jsx';
import { Avatar, Pill, Spinner, Empty, IconButton } from '../components/ui.jsx';
import { SubscribeButton, Comments, RichText, ShareDialog } from '../components/Social.jsx';
import SaveDialog from '../components/SaveDialog.jsx';
import Icon from '../components/Icons.jsx';
import { api } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, subs, views, fullDate, timeAgo } from '../lib/format.js';

function Actions({ v, setV, time }) {
  const { requireLogin, notify } = useApp();
  const [saveOpen, setSaveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const rate = requireLogin(async (value) => {
    const next = v.me.rating === value ? 0 : value;
    setV((x) => ({ ...x, me: { ...x.me, rating: next }, likes: x.likes + (next === 1) - (x.me.rating === 1) }));
    const r = await api.post(`/videos/${v.id}/rate`, { value: next });
    setV((x) => ({ ...x, likes: r.likes }));
    if (next === 1) notify('Added to Liked videos');
  });
  return (
    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
      <div className="flex items-center h-9 rounded-full bg-chip shrink-0">
        <button type="button" onClick={() => rate(1)} className="flex items-center gap-2 h-full pl-3 pr-4 rounded-l-full hover:bg-chip-hover text-sm font-medium" title="I like this">
          <Icon name="like" filled={v.me.rating === 1} />{compact(v.likes)}
        </button>
        <span className="w-px h-6 bg-line" />
        <button type="button" onClick={() => rate(-1)} className="h-full px-4 rounded-r-full hover:bg-chip-hover" title="I dislike this"><Icon name="dislike" filled={v.me.rating === -1} /></button>
      </div>
      <Pill icon="share" onClick={() => setShareOpen(true)}>Share</Pill>
      <Pill icon="save" onClick={requireLogin(() => setSaveOpen(true))}>Save</Pill>
      <SaveDialog open={saveOpen} onClose={() => setSaveOpen(false)} videoId={v.id} />
      <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} url={`${location.origin}/watch?v=${v.id}`} title={v.title} startAt={time} />
    </div>
  );
}

function Description({ v, onSeek }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`mt-3 rounded-xl bg-chip p-3 text-sm ${open ? '' : 'cursor-pointer hover:bg-chip-hover'}`} onClick={() => !open && setOpen(true)}>
      <div className="font-medium">
        {open ? `${v.views.toLocaleString()} views` : views(v.views)} &nbsp;{open ? fullDate(v.published_at) : timeAgo(v.published_at)}
        &nbsp;<Link to={`/results?search_query=${encodeURIComponent(v.category)}`} className="text-fg2">#{v.category.replace(/\s|&/g, '')}</Link>
        {v.visibility !== 'public' && <span className="ml-2 inline-flex items-center gap-1 text-fg2"><Icon name={v.visibility === 'private' ? 'lock' : 'link'} size={16} />{v.visibility}</span>}
      </div>
      <div className={`whitespace-pre-wrap break-words mt-1 ${open ? '' : 'line-clamp-2'}`}>
        {v.description ? <RichText text={v.description} onSeek={onSeek} /> : <span className="text-fg2">No description has been added to this video.</span>}
      </div>
      {open && (
        <div className="flex items-center gap-3 mt-6 mb-2">
          <Link to={`/@${v.channel.handle}`}><Avatar src={v.channel.avatar} name={v.channel.name} size={48} /></Link>
          <div><Link to={`/@${v.channel.handle}`} className="font-medium text-base">{v.channel.name}</Link><div className="text-xs text-fg2">{subs(v.channel.subscribers)}</div></div>
        </div>
      )}
      <button type="button" className="font-medium mt-1" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>{open ? 'Show less' : '...more'}</button>
    </div>
  );
}

function PlaylistPanel({ list, current }) {
  const pl = useFetch(`/playlists/${list}`);
  const ref = useRef(null);
  const idx = pl.data?.items.findIndex((x) => x.id === current) ?? -1;
  useEffect(() => { ref.current?.querySelector('[data-active=true]')?.scrollIntoView({ block: 'nearest' }); }, [idx]);
  if (!pl.data) return null;
  return (
    <div className="rounded-xl border border-line overflow-hidden mb-4">
      <div className="px-4 py-3 bg-chip">
        <Link to={`/playlist?list=${list}`} className="font-bold text-lg line-clamp-1">{pl.data.title}</Link>
        <div className="text-xs text-fg2">{pl.data.owner.name} · {idx + 1} / {pl.data.items.length}</div>
      </div>
      <div ref={ref} className="max-h-[400px] overflow-y-auto scroll-thin py-2 pr-2">
        {pl.data.items.map((x, i) => <div key={x.id} data-active={x.id === current} className="py-1"><VideoRow v={x} index={i} active={x.id === current} playlistId={list} /></div>)}
      </div>
    </div>
  );
}

export default function Watch() {
  const [params] = useSearchParams();
  const id = params.get('v');
  const list = params.get('list');
  const tParam = Number(params.get('t')) || 0;
  const nav = useNavigate();
  const { me } = useApp();
  const { data, loading, error, setData: setV } = useFetch(id ? `/videos/${id}` : null);
  const related = useFetch(id ? `/videos/${id}/related` : null);
  const plData = useFetch(list ? `/playlists/${list}` : null);
  const [theater, setTheater] = useState(() => localStorage.getItem('tsu-theater') === '1');
  const [autoplay, setAutoplay] = useState(() => localStorage.getItem('tsu-autoplay') !== '0');
  const [time, setTime] = useState(0);
  const playerBox = useRef(null);
  const viewed = useRef(null);
  const v = data;

  useEffect(() => { localStorage.setItem('tsu-theater', theater ? '1' : '0'); }, [theater]);
  useEffect(() => { localStorage.setItem('tsu-autoplay', autoplay ? '1' : '0'); }, [autoplay]);
  useEffect(() => { if (v) document.title = `${v.title} - Tsunami`; return () => { document.title = 'Tsunami'; }; }, [v]);
  useEffect(() => { window.scrollTo(0, 0); }, [id]);

  const nextVideo = useMemo(() => {
    if (plData.data) {
      const i = plData.data.items.findIndex((x) => x.id === id);
      const n = plData.data.items[i + 1];
      if (n) return { id: n.id, list };
    }
    const r = related.data?.[0];
    return r ? { id: r.id } : null;
  }, [plData.data, related.data, id, list]);

  const goNext = useCallback(() => { if (nextVideo) nav(`/watch?v=${nextVideo.id}${nextVideo.list ? `&list=${nextVideo.list}` : ''}`); }, [nextVideo, nav]);

  const onProgress = useCallback((t) => { setTime(t); if (me.user) api.post(`/videos/${id}/progress`, { t }).catch(() => {}); }, [id, me.user]);
  const onPlay = useCallback(() => {
    if (viewed.current === id) return;
    viewed.current = id;
    setTimeout(() => api.post(`/videos/${id}/view`).catch(() => {}), 5000);
  }, [id]);
  const seek = (s) => { const el = playerBox.current?.querySelector('video'); if (el) { el.currentTime = s; el.play(); window.scrollTo({ top: 0, behavior: 'smooth' }); } };

  if (!id) return <Empty title="No video selected" />;
  if (loading && !v) return <div className="grid place-items-center h-[60vh]"><Spinner size={48} /></div>;
  if (error || !v) return <Empty icon="eyeOff" title="This video isn't available anymore">It may have been removed, or set to private by its owner.</Empty>;

  const resume = tParam || (v.me.resume_at > 10 && v.me.resume_at < v.duration - 15 ? v.me.resume_at : 0);

  const player = v.status === 'ready' ? (
    <Player key={v.id} src={v.hls} poster={v.thumb} startAt={resume} onProgress={onProgress} onPlay={onPlay}
      onEnded={() => autoplay && goNext()} onNext={nextVideo ? goNext : undefined}
      theater={theater} onTheater={() => setTheater((t) => !t)}
      className={theater ? 'w-full h-[min(56.25vw,calc(100vh-169px))] max-h-[calc(100vh-169px)] min-h-[480px]' : 'w-full aspect-video sm:rounded-xl'} />
  ) : (
    <div className="aspect-video sm:rounded-xl bg-black text-white grid place-items-center text-center p-6">
      {v.status === 'failed' ? <div><p className="text-lg">Processing failed</p><p className="text-sm text-white/60 mt-2">{v.error}</p></div>
        : <div><Spinner size={48} /><p className="mt-4">Processing… {Math.round(v.progress)}%</p><p className="text-sm text-white/60">This video will be playable soon.</p></div>}
    </div>
  );

  const side = (
    <>
      {list && <PlaylistPanel list={list} current={v.id} />}
      <div className="flex items-center justify-between mb-3">
        <span className="font-medium">Up next</span>
        <label className="flex items-center gap-2 text-sm text-fg2 cursor-pointer">Autoplay
          <button type="button" role="switch" aria-checked={autoplay} onClick={() => setAutoplay((a) => !a)} className={`w-9 h-5 rounded-full relative transition-colors ${autoplay ? 'bg-accent' : 'bg-chip-hover'}`}>
            <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${autoplay ? 'left-[18px]' : 'left-0.5'}`} />
          </button>
        </label>
      </div>
      <div className="flex flex-col gap-2">
        {(related.data || []).map((r) => <VideoRow key={r.id} v={r} />)}
        {related.data?.length === 0 && <p className="text-sm text-fg2">No other videos yet.</p>}
      </div>
    </>
  );

  return (
    <div className={theater ? '' : 'max-w-[1754px] mx-auto px-0 sm:px-6 pt-0 sm:pt-6'}>
      {theater && <div ref={playerBox} className="bg-black">{player}</div>}
      <div className={`flex flex-col lg:flex-row gap-6 ${theater ? 'max-w-[1754px] mx-auto px-4 sm:px-6 pt-6' : ''}`}>
        <div className="flex-1 min-w-0">
          {!theater && <div ref={playerBox} className="sm:rounded-xl overflow-hidden">{player}</div>}
          <div className="px-4 sm:px-0">
            <h1 className="text-xl font-bold mt-3 leading-7 break-words">{v.title}</h1>
            <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
              <div className="flex items-center gap-3 min-w-0">
                <Link to={`/@${v.channel.handle}`}><Avatar src={v.channel.avatar} name={v.channel.name} size={40} /></Link>
                <div className="min-w-0 mr-3">
                  <Link to={`/@${v.channel.handle}`} className="block font-medium truncate">{v.channel.name}</Link>
                  <div className="text-xs text-fg2">{subs(v.channel.subscribers)}</div>
                </div>
                {v.is_owner
                  ? <Link to={`/studio/content?edit=${v.id}`} className="h-9 px-4 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium grid place-items-center">Edit video</Link>
                  : <SubscribeButton channel={v.channel} onChange={(r) => setV((x) => ({ ...x, channel: { ...x.channel, subscribed: r.subscribed, subscribers: r.subscribers } }))} />}
              </div>
              <Actions v={v} setV={setV} time={time} />
            </div>
            <Description v={v} onSeek={seek} />
            <div className="lg:hidden mt-6">{side}</div>
            <Comments video={v} onSeek={seek} />
          </div>
        </div>
        <aside className="hidden lg:block w-[402px] shrink-0">{side}</aside>
      </div>
    </div>
  );
}
