import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Player from '../components/Player.jsx';
import { Avatar, Spinner, Empty, Button } from '../components/ui.jsx';
import { SubscribeButton, RichText } from '../components/Social.jsx';
import { MemberBadge } from '../components/Membership.jsx';
import Icon from '../components/Icons.jsx';
import { close as closeMiniPlayer } from '../lib/miniplayer.js';
import { api, loginUrl } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, subs, timeAgo } from '../lib/format.js';

function Chat({ stream, live }) {
  const { me } = useApp();
  const [msgs, setMsgs] = useState([]);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const box = useRef(null);
  const stick = useRef(true);

  useEffect(() => { api.get(`/live/${stream.id}/chat`).then(setMsgs).catch(() => {}); }, [stream.id]);
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  // live updates arrive through the page's EventSource (see LiveWatch)
  useEffect(() => {
    const on = (e) => setMsgs((m) => (m.some((x) => x.id === e.detail.id) ? m : [...m.slice(-300), e.detail]));
    window.addEventListener('tsu-chat', on);
    return () => window.removeEventListener('tsu-chat', on);
  }, []);

  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    try { const m = await api.post(`/live/${stream.id}/chat`, { text }); setText(''); setErr(''); setMsgs((xs) => (xs.some((x) => x.id === m.id) ? xs : [...xs, m])); }
    catch (ex) { setErr(ex.message); }
  };

  return (
    <div className="flex flex-col h-full rounded-xl border border-line overflow-hidden">
      <div className="h-12 px-4 flex items-center justify-between border-b border-line font-medium">{live ? 'Live chat' : 'Chat replay'}
        {stream.members_chat && <span className="flex items-center gap-1 text-xs text-fg2 font-normal"><Icon name="star" size={14} />Members-only mode</span>}</div>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}
        className="flex-1 overflow-y-auto scroll-thin px-4 py-2 space-y-2 text-[13px]">
        {msgs.length === 0 && <p className="text-fg2 text-center py-8">Say hi in the chat 👋</p>}
        {msgs.map((m) => (
          <div key={m.id} className="flex gap-3 items-start">
            <Avatar src={m.author.avatar} name={m.author.name} size={24} />
            <p className="min-w-0 break-words"><span className={`font-medium mr-1 ${m.author.is_owner ? 'bg-yellow-400 text-black rounded px-1' : m.author.member ? 'text-[#2ba640]' : 'text-fg2'}`}>{m.author.name}</span>{m.author.member && <span className="mr-1 align-middle"><MemberBadge m={m.author.member} small /></span>}<span className="ml-1">{m.text}</span></p>
          </div>
        ))}
      </div>
      {live && stream.chat_enabled === false ? (
        <div className="border-t border-line p-3 text-center text-sm text-fg2">Chat is turned off for this stream.</div>
      ) : live ? (
        me.user && !stream.can_chat ? (
          <div className="border-t border-line p-3 text-center text-sm text-fg2">Only members can chat right now. <Link to={`/@${stream.channel.handle}`} className="text-accent">Join this channel</Link></div>
        ) : me.user ? (
          <form onSubmit={send} className="border-t border-line p-3 flex gap-2 items-center">
            <Avatar src={me.channel?.avatar || me.user.picture} name={me.user.name} size={24} />
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="Chat…" className="flex-1 bg-chip rounded-full px-4 h-9 outline-none text-sm" />
            <button type="submit" className="w-9 h-9 grid place-items-center rounded-full hover:bg-hover text-fg2" aria-label="Send"><Icon name="send" size={20} /></button>
            {err && <span className="absolute text-xs text-red-500 -mt-12">{err}</span>}
          </form>
        ) : <a href={loginUrl()} className="border-t border-line p-3 text-center text-sm text-accent">Sign in to chat</a>
      ) : <div className="border-t border-line p-3 text-center text-xs text-fg2">Chat is closed.</div>}
    </div>
  );
}

export default function LiveWatch() {
  useEffect(() => { closeMiniPlayer(); }, []); // only one video plays at a time
  const { id } = useParams();
  const { data: s, setData, loading } = useFetch(`/live/${id}`);
  const [viewers, setViewers] = useState(0);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!s || s.status !== 'live') return;
    const es = new EventSource(`/api/live/${id}/events`);
    es.addEventListener('viewers', (e) => setViewers(JSON.parse(e.data).count));
    es.addEventListener('chat', (e) => window.dispatchEvent(new CustomEvent('tsu-chat', { detail: JSON.parse(e.data) })));
    es.addEventListener('meta', (e) => setData((x) => ({ ...x, ...JSON.parse(e.data) })));
    es.addEventListener('status', (e) => setData((x) => ({ ...x, ...JSON.parse(e.data), status: 'ended' })));
    return () => es.close();
  }, [id, s?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  useEffect(() => { if (s) document.title = `${s.title} - Tsunami`; }, [s]);

  if (loading && !s) return <div className="grid place-items-center h-[60vh]"><Spinner size={48} /></div>;
  if (!s) return <Empty icon="live" title="This stream doesn't exist" />;
  const live = s.status === 'live';

  return (
    <div className="max-w-[1754px] mx-auto px-0 sm:px-6 sm:pt-6 flex flex-col lg:flex-row gap-6">
      <div className="flex-1 min-w-0">
        {live ? (
          <Player key={s.id} src={s.hls} live className="w-full aspect-video sm:rounded-xl" />
        ) : (
          <div className="aspect-video sm:rounded-xl bg-black text-white grid place-items-center text-center p-6">
            <div>
              <Icon name="live" size={56} className="mx-auto text-white/60" />
              <p className="text-xl mt-3">This live stream has ended</p>
              {s.vod_video_id ? <Link to={`/watch?v=${s.vod_video_id}`} className="inline-block mt-4"><Button variant="accent">Watch the recording</Button></Link>
                : <p className="text-sm text-white/60 mt-2">Streamed {timeAgo(s.started_at)}</p>}
            </div>
          </div>
        )}
        <div className="px-4 sm:px-0">
          <h1 className="text-xl font-bold mt-3">{s.title}</h1>
          <div className="flex flex-wrap items-center gap-3 mt-3">
            <Link to={`/@${s.channel.handle}`}><Avatar src={s.channel.avatar} name={s.channel.name} size={40} /></Link>
            <div className="mr-3"><Link to={`/@${s.channel.handle}`} className="font-medium">{s.channel.name}</Link><div className="text-xs text-fg2">{subs(s.channel.subscribers)}</div></div>
            {s.is_owner ? <Link to="/studio/live" className="h-9 px-4 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium grid place-items-center">Stream settings</Link>
              : <SubscribeButton channel={s.channel} />}
          </div>
          <div className="mt-3 rounded-xl bg-chip p-3 text-sm">
            <div className="font-medium">
              {live ? <span className="text-live">{compact(viewers || s.viewers)} watching now</span> : `${compact(s.peak_viewers)} peak viewers`} · Started streaming {timeAgo(s.started_at)} · #{s.category.replace(/\s|&/g, '')}
            </div>
            {s.description && <p className="whitespace-pre-wrap mt-2"><RichText text={s.description} /></p>}
          </div>
        </div>
      </div>
      <aside className="lg:w-[402px] shrink-0 h-[600px] lg:h-[calc(100vh-100px)] px-4 sm:px-0 pb-6"><Chat stream={s} live={live} /></aside>
    </div>
  );
}
