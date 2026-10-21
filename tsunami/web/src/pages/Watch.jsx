import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { play as playVideo, attach, detach, updateHandlers, seek as seekTo, currentTime, videoElement } from '../lib/miniplayer.js';
import { localResume, resumePoint, parseT } from '../lib/prefs.js';
import { chapterAt } from '../../../../shared/chapters.js';
import { StoryboardFrame } from '../components/PlayerParts.jsx';
import { VideoRow } from '../components/VideoCard.jsx';
import { Avatar, Pill, Spinner, Empty, IconButton, Menu } from '../components/ui.jsx';
import { SubscribeButton, Comments, RichText, ShareDialog } from '../components/Social.jsx';
import SaveDialog from '../components/SaveDialog.jsx';
import { JoinButton, ReportDialog, Verified } from '../components/Membership.jsx';
import Icon from '../components/Icons.jsx';
import { api, loginUrl } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, subs, views, fullDate, timeAgo, duration as fmtDur } from '../lib/format.js';

function Actions({ v, setV }) {
  const { requireLogin, notify } = useApp();
  const [saveOpen, setSaveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareAt, setShareAt] = useState(0); // where the video was when Share was clicked ("Start at")
  const [reportOpen, setReportOpen] = useState(false);
  const rate = requireLogin(async (value) => {
    const next = v.me.rating === value ? 0 : value;
    setV((x) => ({ ...x, me: { ...x.me, rating: next }, likes: x.likes + (next === 1) - (x.me.rating === 1) }));
    const r = await api.post(`/videos/${v.id}/rate`, { value: next });
    setV((x) => ({ ...x, likes: r.likes, dislikes: r.dislikes }));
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
      <Pill icon="share" onClick={() => { setShareAt(currentTime()); setShareOpen(true); }}>Share</Pill>
      <Pill icon="save" onClick={requireLogin(() => setSaveOpen(true))}>Save</Pill>
      {!v.is_owner && (
        <Menu width={200} trigger={({ toggle }) => <IconButton icon="more" label="More actions" size={36} className="bg-chip hover:bg-chip-hover shrink-0" onClick={toggle} />}
          items={[{ label: 'Report', icon: 'flag', onClick: requireLogin(() => setReportOpen(true)) }]} />
      )}
      <ReportDialog open={reportOpen} onClose={() => setReportOpen(false)} videoId={v.id} />
      <SaveDialog open={saveOpen} onClose={() => setSaveOpen(false)} videoId={v.id} />
      <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} url={`${location.origin}/watch?v=${v.id}`} title={v.title} startAt={shareAt} />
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
        {v.visibility !== 'public' && <span className="ml-2 inline-flex items-center gap-1 text-fg2"><Icon name={v.visibility === 'private' ? 'lock' : v.visibility === 'members' ? 'star' : 'link'} size={16} />{v.visibility === 'members' ? 'Members only' : v.visibility}</span>}
      </div>
      <div className={`whitespace-pre-wrap break-words mt-1 ${open ? '' : 'line-clamp-2'}`}>
        {v.description ? <RichText text={v.description} onSeek={onSeek} /> : <span className="text-fg2">No description has been added to this video.</span>}
      </div>
      {open && v.music?.length > 0 && <MusicSection music={v.music} onSeek={onSeek} />}
      {open && v.subtitles?.length > 0 && <p className="mt-4 text-xs text-fg2 flex items-center gap-1.5"><Icon name="cc" size={16} />Subtitles: {v.subtitles.map((t) => t.label).join(', ')}</p>}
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

/** "Music" section, like YouTube's: song, artist, album — from the file's tags, added by the creator, or recognized automatically. */
function MusicSection({ music, onSeek }) {
  const recognized = music.some((m) => m.source === 'recognized');
  return (
    <div className="mt-6" onClick={(e) => e.stopPropagation()}>
      <h3 className="font-bold text-base">Music</h3>
      <p className="text-xs text-fg2 mb-3">{music.length} song{music.length === 1 ? '' : 's'}</p>
      <div className="flex flex-col gap-3">
        {music.map((m, i) => (
          <div key={i} className="flex items-center gap-3">
            <span className="w-14 h-14 rounded-lg bg-gradient-to-br from-accent to-accent-2 grid place-items-center text-white shrink-0"><Icon name="music" size={28} /></span>
            <div className="min-w-0 text-sm">
              <div className="font-medium truncate">{m.title}</div>
              {m.artist && <Link to={`/results?search_query=${encodeURIComponent(m.artist)}`} className="block text-fg2 truncate hover:text-fg">{m.artist}</Link>}
              {(m.album || m.year) && <div className="text-xs text-fg2 truncate">{[m.album, m.year].filter(Boolean).join(' · ')}</div>}
            </div>
            {m.at_seconds > 0 && <button type="button" onClick={() => onSeek?.(m.at_seconds)} className="ml-auto shrink-0 text-xs text-accent hover:underline tabular-nums" title="Play from here">{fmtTime(m.at_seconds)}</button>}
          </div>
        ))}
      </div>
      {recognized && <p className="text-xs text-fg2 mt-3 flex items-center gap-1"><Icon name="info" size={14} />Music identified automatically</p>}
    </div>
  );
}
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Live likes / views / comments / subscribers for everyone on the page (Server-Sent Events). */
function useLiveStats(id, ready, setV) {
  useEffect(() => {
    if (!id || !ready || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/videos/${id}/live-stats`);
    es.addEventListener('stats', (e) => {
      const d = JSON.parse(e.data);
      setV((x) => {
        if (!x || x.id !== id) return x;
        if (d.video_id) return { ...x, views: d.views, likes: d.likes, dislikes: d.dislikes, comment_count: d.comment_count };
        if (d.channel_id === x.channel.id) return { ...x, channel: { ...x.channel, subscribers: d.subscribers, members: d.members } };
        return x;
      });
    });
    return () => es.close();
  }, [id, ready]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Members-only video the viewer hasn't joined for: what it is and how to get access. */
function MembersOnly({ body, onJoined }) {
  const { video, channel, tier } = body;
  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 pt-6">
      <div className="relative aspect-video rounded-xl overflow-hidden bg-black">
        {video.thumb && <img src={video.thumb} alt="" className="absolute inset-0 w-full h-full object-cover blur-md opacity-50 scale-110" />}
        <div className="absolute inset-0 grid place-items-center text-center text-white p-6">
          <div className="flex flex-col items-center gap-3">
            <span className="w-16 h-16 rounded-full bg-white/15 grid place-items-center"><Icon name="lock" size={34} /></span>
            <h2 className="text-xl font-medium">Members-only content</h2>
            <p className="text-sm text-white/75 max-w-md">Join {channel.name}{tier > 1 ? ` at level ${tier} or higher` : ''} to watch this video and get access to other members-only perks.</p>
            <JoinButton channel={{ ...channel, memberships: true }} onChange={onJoined} className="bg-white text-black border-0 hover:bg-white/85" />
          </div>
        </div>
      </div>
      <h1 className="text-xl font-bold mt-3">{video.title}</h1>
      <Link to={`/@${channel.handle}`} className="flex items-center gap-3 mt-3"><Avatar src={channel.avatar} name={channel.name} size={40} /><span className="font-medium">{channel.name}</span></Link>
      {video.description && <p className="mt-3 text-sm text-fg2 whitespace-pre-wrap line-clamp-4">{video.description}</p>}
    </div>
  );
}

/**
 * Age-restricted (18+) video the viewer can't watch yet: signed out → sign in; no birthday → add it in Mirai Account
 * (checked again when they come back to this tab); under 18 → not available. The server refuses the media regardless.
 */
function AgeGate({ body, onVerified }) {
  const { refreshMe } = useApp();
  const { video, channel, reason, accountsUrl } = body;
  const [checking, setChecking] = useState(false);
  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      const r = await api.post('/me/age-check');
      if (r.age_block !== reason) { refreshMe(); onVerified(); }
    } catch { /* stay */ } finally { setChecking(false); }
  }, [reason, onVerified, refreshMe]);
  useEffect(() => {
    if (reason !== 'no_birthday') return undefined;
    const on = () => document.visibilityState === 'visible' && recheck();
    document.addEventListener('visibilitychange', on);
    window.addEventListener('focus', on);
    return () => { document.removeEventListener('visibilitychange', on); window.removeEventListener('focus', on); };
  }, [reason, recheck]);
  const text = {
    signed_out: ['Sign in to confirm your age', 'This video may be inappropriate for some viewers. Sign in with your Mirai Account to confirm you’re 18 or older.'],
    no_birthday: ['Add your birthday to confirm your age', 'This video is only for viewers aged 18 or over. Add your birthday in Mirai Account, then come back to this page.'],
    under_18: ['This video is age-restricted', 'It’s only available to viewers aged 18 or over.'],
  }[reason] || ['This video is age-restricted', ''];
  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 pt-6">
      <div className="relative aspect-video rounded-xl overflow-hidden bg-black">
        {video.thumb && <img src={video.thumb} alt="" className="absolute inset-0 w-full h-full object-cover opacity-40" />}
        <div className="absolute inset-0 grid place-items-center text-center text-white p-6">
          <div className="flex flex-col items-center gap-3" data-age-gate={reason}>
            <span className="w-16 h-16 rounded-full bg-white/15 grid place-items-center text-xl font-bold">18+</span>
            <h2 className="text-xl font-medium">{text[0]}</h2>
            <p className="text-sm text-white/75 max-w-md">{text[1]}</p>
            {reason === 'signed_out' && <a href={loginUrl()} className="h-9 px-4 rounded-full bg-white text-black text-sm font-medium grid place-items-center">Sign in</a>}
            {reason === 'no_birthday' && (
              <div className="flex flex-wrap justify-center gap-2">
                <a href={`${accountsUrl}/myaccount/personal-info`} target="_blank" rel="noreferrer" className="h-9 px-4 rounded-full bg-white text-black text-sm font-medium grid place-items-center">Add birthday in Mirai Account</a>
                <button type="button" onClick={recheck} disabled={checking} className="h-9 px-4 rounded-full bg-white/15 hover:bg-white/25 text-sm font-medium">{checking ? 'Checking…' : 'I’ve added it'}</button>
              </div>
            )}
          </div>
        </div>
      </div>
      <h1 className="text-xl font-bold mt-3">{video.title}</h1>
      <Link to={`/@${channel.handle}`} className="flex items-center gap-3 mt-3"><Avatar src={channel.avatar} name={channel.name} size={40} /><span className="font-medium">{channel.name}</span></Link>
    </div>
  );
}

/** Chapters panel: every chapter with its frame and start time; the one playing is highlighted. Click to jump. */
function ChaptersPanel({ v, onSeek, onClose, panelRef }) {
  const [now, setNow] = useState(0);
  useEffect(() => { const t = setInterval(() => setNow(videoElement()?.currentTime || 0), 500); return () => clearInterval(t); }, []);
  const cur = chapterAt(v.chapters, now);
  return (
    <div ref={panelRef} className="rounded-xl border border-line overflow-hidden mb-4" data-chapters-panel>
      <div className="flex items-center justify-between pl-4 pr-1 py-2 border-b border-line">
        <span className="font-bold">Chapters</span>
        {onClose && <IconButton icon="close" label="Close chapters" size={36} onClick={onClose} />}
      </div>
      <div className="max-h-[420px] overflow-y-auto scroll-thin py-1">
        {v.chapters.map((c, i) => (
          <button key={c.start} type="button" onClick={() => onSeek(c.start)} data-chapter={i} aria-current={i === cur}
            className={`w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-hover ${i === cur ? 'bg-chip' : ''}`}>
            {v.storyboard
              ? <span className="shrink-0 rounded overflow-hidden" style={{ width: 88, height: Math.round((88 * v.storyboard.h) / v.storyboard.w) }}><span className="block origin-top-left" style={{ transform: `scale(${88 / v.storyboard.w})` }}><StoryboardFrame sb={v.storyboard} t={c.start + 1} /></span></span>
              : <span className="w-[88px] aspect-video rounded bg-chip shrink-0 grid place-items-center text-fg2"><Icon name="play" size={20} /></span>}
            <span className="min-w-0"><span className="block text-sm font-medium line-clamp-2">{c.title}</span><span className="text-xs text-accent tabular-nums">{fmtDur(c.start)}</span></span>
          </button>
        ))}
      </div>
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
  const tParam = parseT(params.get('t'));
  const nav = useNavigate();
  const { me } = useApp();
  const { data, loading, error, setData: setV, reload } = useFetch(id ? `/videos/${id}` : null);
  const related = useFetch(id ? `/videos/${id}/related` : null);
  const plData = useFetch(list ? `/playlists/${list}` : null);
  const [theater, setTheater] = useState(() => localStorage.getItem('tsu-theater') === '1');
  const [autoplay, setAutoplay] = useState(() => localStorage.getItem('tsu-autoplay') !== '0');
  const [time, setTime] = useState(0);
  const [slot, setSlot] = useState(null);
  const v = data;

  useEffect(() => { localStorage.setItem('tsu-theater', theater ? '1' : '0'); }, [theater]);
  useEffect(() => { localStorage.setItem('tsu-autoplay', autoplay ? '1' : '0'); }, [autoplay]);
  useEffect(() => { if (v) document.title = `${v.title} - Tsunami`; return () => { document.title = 'Tsunami'; }; }, [v]);
  useEffect(() => { window.scrollTo(0, 0); }, [id]);
  useLiveStats(v?.id, v?.status === 'ready', setV);

  // Up next: the next video in the playlist, else the top related video (with what the countdown card shows).
  const brief = (x) => x && { id: x.id, title: x.title, thumb: x.thumb, duration: x.duration, channel: x.channel };
  const nextVideo = useMemo(() => {
    if (plData.data) {
      const i = plData.data.items.findIndex((x) => x.id === id);
      const n = plData.data.items[i + 1];
      if (n) return { ...brief(n), list };
    }
    const r = related.data?.[0];
    return r ? brief(r) : null;
  }, [plData.data, related.data, id, list]);
  const prevVideo = useMemo(() => {
    const i = plData.data?.items.findIndex((x) => x.id === id) ?? -1;
    return i > 0 ? { id: plData.data.items[i - 1].id, list } : null;
  }, [plData.data, id, list]);
  const suggestions = useMemo(() => (related.data || []).slice(0, 4).map(brief), [related.data]);

  const goNext = useCallback(() => { if (nextVideo) nav(`/watch?v=${nextVideo.id}${nextVideo.list ? `&list=${nextVideo.list}` : ''}`); }, [nextVideo, nav]);
  const goPrev = useCallback(() => { if (prevVideo) nav(`/watch?v=${prevVideo.id}&list=${prevVideo.list}`); }, [prevVideo, nav]);
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const chaptersRef = useRef(null);
  useEffect(() => setChaptersOpen(false), [id]);
  const openChapters = useCallback(() => { setChaptersOpen(true); setTimeout(() => chaptersRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50); }, []);

  const ready = v?.status === 'ready' && v.id === id;
  // ?t= wins; otherwise pick up where the viewer stopped (the server knows for signed-in viewers, this browser otherwise).
  // (The video says whether the viewer is signed in, so this never waits on, or races, loading the account.)
  const resumeFrom = v ? resumePoint(v.me.signed_in ? v.me.resume_at : localResume(v.id), v.duration) : 0;
  const resumeAt = tParam || resumeFrom;
  // The app's shared player plays this video on top of the placeholder below; leaving the page keeps it going
  // in the mini player. (Progress saving and view counting happen in the shared player; the end screen in the player.)
  const handlers = useMemo(() => ({
    onProgress: (t) => setTime(t), onNext: nextVideo ? goNext : undefined, onPrev: prevVideo ? goPrev : undefined,
    nextVideo, suggestions, autoplay, onAutoplay: setAutoplay, onChapters: v?.chapters ? openChapters : undefined,
    theater, onTheater: () => setTheater((x) => !x),
  }), [autoplay, goNext, goPrev, nextVideo, prevVideo, suggestions, theater, openChapters, v?.chapters]);
  useEffect(() => {
    if (!slot || !ready) return undefined;
    playVideo(v, { startAt: resumeAt, resumed: !tParam && resumeFrom > 0 });
    attach(slot, handlers, { next: nextVideo, list, autoplay });
    return () => detach(slot);
  }, [slot, ready, v?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (slot && ready) updateHandlers(handlers, { next: nextVideo, list, autoplay }); }, [handlers]); // eslint-disable-line react-hooks/exhaustive-deps
  const seek = (s) => { seekTo(s); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  if (!id) return <Empty title="No video selected" />;
  if (loading && !v) return <div className="grid place-items-center h-[60vh]"><Spinner size={48} /></div>;
  if (error?.body?.error === 'members_only') return <MembersOnly body={error.body} onJoined={reload} />;
  if (error?.body?.error === 'age_restricted') return <AgeGate body={error.body} onVerified={reload} />;
  if (error || !v) return <Empty icon="eyeOff" title="This video isn't available anymore">It may have been removed, or set to private by its owner.</Empty>;

  const player = v.status === 'ready' ? (
    <div ref={setSlot} className={`bg-black ${theater ? 'w-full h-[min(56.25vw,calc(100vh-169px))] max-h-[calc(100vh-169px)] min-h-[480px]' : 'w-full aspect-video sm:rounded-xl'}`} />
  ) : (
    <div className="aspect-video sm:rounded-xl bg-black text-white grid place-items-center text-center p-6">
      {v.status === 'removed' ? <div><Icon name="block" size={48} className="mx-auto text-white/70" /><p className="text-lg mt-3">This video was removed by a Tsunami admin</p><p className="text-sm text-white/60 mt-2">{v.removed_reason}</p><p className="text-xs text-white/40 mt-4">Only you{v.me.is_staff ? ' and moderators' : ''} can see this page.</p></div>
        : v.status === 'failed' ? <div><p className="text-lg">Processing failed</p><p className="text-sm text-white/60 mt-2">{v.error}</p></div>
        : <div><Spinner size={48} /><p className="mt-4">Processing… {Math.round(v.progress)}%</p><p className="text-sm text-white/60">This video will be playable soon.</p></div>}
    </div>
  );

  // The side column is rendered twice (under the video on small screens, beside it on large ones).
  const side = (wide) => (
    <>
      {wide && v.chapters && chaptersOpen && <ChaptersPanel v={v} onSeek={seek} panelRef={chaptersRef} onClose={() => setChaptersOpen(false)} />}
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
      {theater && <div className="bg-black">{player}</div>}
      <div className={`flex flex-col lg:flex-row gap-6 ${theater ? 'max-w-[1754px] mx-auto px-4 sm:px-6 pt-6' : ''}`}>
        <div className="flex-1 min-w-0">
          {!theater && <div className="sm:rounded-xl overflow-hidden">{player}</div>}
          <div className="px-4 sm:px-0">
            <h1 className="text-xl font-bold mt-3 leading-7 break-words">{v.age_restricted && <span className="align-middle mr-2 rounded bg-red-600 text-white text-xs px-1.5 py-0.5" title="Age-restricted: only for viewers aged 18 or over">18+</span>}{v.title}</h1>
            <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
              <div className="flex items-center gap-3 min-w-0">
                <Link to={`/@${v.channel.handle}`}><Avatar src={v.channel.avatar} name={v.channel.name} size={40} /></Link>
                <div className="min-w-0 mr-3">
                  <Link to={`/@${v.channel.handle}`} className="flex items-center gap-1 font-medium truncate">{v.channel.name}{v.channel.verified && <Verified />}</Link>
                  <div className="text-xs text-fg2">{subs(v.channel.subscribers)}</div>
                </div>
                {v.is_owner
                  ? <Link to={`/studio/content?edit=${v.id}`} className="h-9 px-4 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium grid place-items-center">Edit video</Link>
                  : <div className="flex items-center gap-2">
                    <JoinButton channel={v.channel} onChange={(r) => setV((x) => ({ ...x, channel: { ...x.channel, ...r } }))} />
                    <SubscribeButton channel={v.channel} onChange={(r) => setV((x) => ({ ...x, channel: { ...x.channel, subscribed: r.subscribed, subscribers: r.subscribers } }))} />
                  </div>}
              </div>
              <Actions v={v} setV={setV} />
            </div>
            <Description v={v} onSeek={seek} />
            {v.chapters && !chaptersOpen && (
              <button type="button" onClick={openChapters} className="hidden lg:flex w-full items-center justify-between mt-3 rounded-xl bg-chip hover:bg-chip-hover px-4 h-12 text-sm" data-open-chapters>
                <span className="font-medium">Chapters <span className="text-fg2 font-normal">· {v.chapters.length}</span></span><span className="text-accent font-medium">View all</span>
              </button>
            )}
            {v.chapters && <div className="lg:hidden mt-4"><ChaptersPanel v={v} onSeek={seek} /></div>}
            <div className="lg:hidden mt-6">{side(false)}</div>
            <Comments video={v} onSeek={seek} />
          </div>
        </div>
        <aside className="hidden lg:block w-[402px] shrink-0">{side(true)}</aside>
      </div>
    </div>
  );
}
