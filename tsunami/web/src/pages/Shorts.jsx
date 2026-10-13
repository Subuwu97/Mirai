import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import Hls from 'hls.js';
import Icon from '../components/Icons.jsx';
import { Avatar, IconButton, Empty, Spinner } from '../components/ui.jsx';
import { SubscribeButton, Comments, ShareDialog } from '../components/Social.jsx';
import { close as closeMiniPlayer } from '../lib/miniplayer.js';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { compact } from '../lib/format.js';

function ShortVideo({ v, active, muted, setMuted }) {
  const ref = useRef(null);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const counted = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || !active) return;
    let hls;
    if (Hls.isSupported()) { hls = new Hls({ startLevel: -1, capLevelToPlayerSize: true }); hls.loadSource(v.hls); hls.attachMedia(el); }
    else el.src = v.hls;
    el.play().catch(() => { el.muted = true; setMuted(true); el.play().catch(() => {}); });
    setPaused(false);
    const t = setTimeout(() => { if (!counted.current) { counted.current = true; api.post(`/videos/${v.id}/view`).catch(() => {}); } }, 3000);
    return () => { clearTimeout(t); el.pause(); hls?.destroy(); el.removeAttribute('src'); el.load(); };
  }, [active, v.hls, v.id, setMuted]);

  useEffect(() => { if (ref.current) ref.current.muted = muted; }, [muted]);

  const toggle = () => {
    const el = ref.current;
    if (el.paused) { el.play(); setPaused(false); } else { el.pause(); setPaused(true); }
  };

  return (
    <div className="relative h-full aspect-[9/16] max-w-full bg-black rounded-xl overflow-hidden">
      <video ref={ref} poster={v.thumb} loop playsInline className="w-full h-full object-cover" onClick={toggle}
        onTimeUpdate={(e) => setProgress(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)} />
      <div className="absolute top-0 inset-x-0 p-3 flex justify-between bg-gradient-to-b from-black/50 to-transparent">
        <IconButton icon={paused ? 'play' : 'pause'} label={paused ? 'Play' : 'Pause'} onClick={toggle} className="text-white hover:bg-white/10" />
        <IconButton icon={muted ? 'mute' : 'volume'} label={muted ? 'Unmute' : 'Mute'} onClick={() => setMuted(!muted)} className="text-white hover:bg-white/10" />
      </div>
      {paused && <div className="absolute inset-0 grid place-items-center pointer-events-none"><span className="w-16 h-16 rounded-full bg-black/50 grid place-items-center"><Icon name="play" size={40} className="text-white" /></span></div>}
      <div className="absolute bottom-0 inset-x-0 p-4 pb-5 text-white bg-gradient-to-t from-black/70 to-transparent">
        <div className="flex items-center gap-2 mb-2">
          <Link to={`/@${v.channel.handle}`} className="flex items-center gap-2 font-medium text-sm"><Avatar src={v.channel.avatar} name={v.channel.name} size={32} />@{v.channel.handle}</Link>
          <SubscribeButton channel={v.channel} className="!h-8 !px-3 !text-xs" />
        </div>
        <p className="text-sm line-clamp-2">{v.title}</p>
      </div>
      <div className="absolute bottom-0 left-0 h-[3px] bg-accent" style={{ width: `${progress * 100}%` }} />
    </div>
  );
}

function SideActions({ v, setV, onComments }) {
  const { requireLogin } = useApp();
  const [share, setShare] = useState(false);
  const rate = requireLogin(async (value) => {
    const next = v.me.rating === value ? 0 : value;
    const r = await api.post(`/videos/${v.id}/rate`, { value: next });
    setV({ ...v, likes: r.likes, me: { ...v.me, rating: next } });
  });
  const B = ({ icon, label, onClick, filled }) => (
    <button type="button" onClick={onClick} className="flex flex-col items-center gap-1 text-xs font-medium">
      <span className="w-12 h-12 rounded-full bg-chip hover:bg-chip-hover grid place-items-center"><Icon name={icon} filled={filled} /></span>{label}
    </button>
  );
  return (
    <div className="flex flex-col items-center gap-4 self-end pb-2">
      <B icon="like" filled={v.me.rating === 1} label={compact(v.likes)} onClick={() => rate(1)} />
      <B icon="dislike" filled={v.me.rating === -1} label="Dislike" onClick={() => rate(-1)} />
      <B icon="comment" label={compact(v.comment_count)} onClick={onComments} />
      <B icon="share" label="Share" onClick={() => setShare(true)} />
      <Link to={`/@${v.channel.handle}`} className="mt-1"><Avatar src={v.channel.avatar} name={v.channel.name} size={40} className="rounded-lg" /></Link>
      <ShareDialog open={share} onClose={() => setShare(false)} url={`${location.origin}/shorts/${v.id}`} title={v.title} />
    </div>
  );
}

export default function Shorts() {
  useEffect(() => { closeMiniPlayer(); }, []); // only one video plays at a time
  const { id } = useParams();
  const nav = useNavigate();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(0);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(false);
  const [commentsFor, setCommentsFor] = useState(null);
  const seed = useRef(Math.floor(Math.random() * 1e6));
  const scroller = useRef(null);
  const firstId = useRef(id);

  useEffect(() => {
    if (done) return;
    setLoading(true);
    api.get(`/shorts?page=${page}&seed=${seed.current}${firstId.current ? `&first=${firstId.current}` : ''}`).then((d) => {
      setItems((xs) => [...xs, ...d.items.filter((x) => !xs.some((y) => y.id === x.id))]);
      if (d.next === null) setDone(true);
    }).finally(() => setLoading(false));
  }, [page, done]);

  // Track which short is in view.
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) setActive(Number(e.target.dataset.i)); }), { root, threshold: 0.6 });
    root.querySelectorAll('[data-i]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length]);

  useEffect(() => {
    const cur = items[active];
    if (cur) window.history.replaceState(null, '', `/shorts/${cur.id}`);
    if (active >= items.length - 3 && !loading && !done) setPage((p) => p + 1);
  }, [active, items, loading, done]);

  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const i = Math.max(0, Math.min(items.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
        scroller.current?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ behavior: 'smooth' });
      }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [active, items.length]);

  if (!loading && !items.length) return <Empty icon="shorts" title="No Shorts yet">Upload a vertical video under {Math.round(180 / 60)} minutes and it becomes a Short automatically.</Empty>;

  const setItem = (i, v) => setItems((xs) => xs.map((x, j) => (j === i ? v : x)));
  const scrollTo = (d) => scroller.current?.querySelector(`[data-i="${active + d}"]`)?.scrollIntoView({ behavior: 'smooth' });

  return (
    <div className="relative flex h-[calc(100vh-56px)]">
      <div ref={scroller} className="flex-1 overflow-y-scroll snap-y-mandatory no-scrollbar">
        {items.map((v, i) => (
          <section key={v.id} data-i={i} className="snap-start-always h-[calc(100vh-56px)] flex justify-center items-center gap-3 py-4 px-2">
            <ShortVideo v={v} active={i === active} muted={muted} setMuted={setMuted} />
            <SideActions v={v} setV={(nv) => setItem(i, nv)} onComments={() => setCommentsFor(v)} />
          </section>
        ))}
        {loading && <div className="h-40 grid place-items-center"><Spinner /></div>}
      </div>
      <div className="hidden md:flex flex-col justify-center gap-4 pr-6">
        <IconButton icon="arrowUp" label="Previous" size={56} className="bg-chip" onClick={() => scrollTo(-1)} disabled={active === 0} />
        <IconButton icon="arrowDown" label="Next" size={56} className="bg-chip" onClick={() => scrollTo(1)} />
      </div>
      {commentsFor && (
        <div className="absolute right-0 top-0 bottom-0 w-full sm:w-[440px] bg-bg border-l border-line shadow-2xl z-30 flex flex-col">
          <div className="flex items-center justify-between px-4 h-14 border-b border-line">
            <span className="font-bold">Comments</span>
            <IconButton icon="close" label="Close" onClick={() => setCommentsFor(null)} />
          </div>
          <div className="flex-1 overflow-y-auto scroll-thin px-4 -mt-4"><Comments video={commentsFor} compactHeader /></div>
          <button type="button" onClick={() => nav(`/watch?v=${commentsFor.id}`)} className="text-sm text-accent p-3 border-t border-line">Open full video page</button>
        </div>
      )}
    </div>
  );
}
