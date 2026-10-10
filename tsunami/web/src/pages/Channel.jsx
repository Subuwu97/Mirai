import { useEffect, useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import VideoCard, { Grid, ShortCard } from '../components/VideoCard.jsx';
import { Avatar, Pill, Spinner, Empty, Modal } from '../components/ui.jsx';
import { SubscribeButton, RichText } from '../components/Social.jsx';
import { JoinButton, Verified } from '../components/Membership.jsx';
import Icon from '../components/Icons.jsx';
import { useFetch, usePaged } from '../lib/app.jsx';
import { compact, subs, fullDate } from '../lib/format.js';
import NotFound from './NotFound.jsx';

const TABS = [['', 'Home'], ['videos', 'Videos'], ['shorts', 'Shorts'], ['streams', 'Live'], ['playlists', 'Playlists']];

function VideosTab({ handle, tab }) {
  const [sort, setSort] = useState('latest');
  const list = usePaged(`/channels/${handle}/videos?tab=${tab}&sort=${sort}`);
  return (
    <>
      <div className="flex gap-3 my-4">{[['latest', 'Latest'], ['popular', 'Popular'], ['oldest', 'Oldest']].map(([k, l]) => <Pill key={k} active={sort === k} onClick={() => setSort(k)}>{l}</Pill>)}</div>
      {tab === 'shorts'
        ? <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{list.items.map((v) => <ShortCard key={v.id} v={v} />)}</div>
        : <Grid>{list.items.map((v) => <VideoCard key={v.id} v={v} showChannel={false} />)}</Grid>}
      {!list.loading && !list.items.length && <p className="text-fg2 py-12 text-center">This channel has no {tab === 'live' ? 'past live streams' : tab === 'members' ? 'members-only videos' : tab} yet.</p>}
      <div ref={list.sentinel} className="h-10 grid place-items-center">{list.loading && <Spinner />}</div>
    </>
  );
}

function HomeTab({ c, handle }) {
  const latest = useFetch(`/channels/${handle}/videos?tab=videos&limit=8`);
  const popular = useFetch(`/channels/${handle}/videos?tab=videos&sort=popular&limit=4`);
  const shorts = useFetch(`/channels/${handle}/videos?tab=shorts&limit=6`);
  const feature = latest.data?.items[0];
  if (latest.data && !latest.data.items.length && !shorts.data?.items.length && !c.live) {
    return <Empty icon="upload" title="This channel doesn't have any content">{c.is_owner ? 'Upload a video from Tsunami Studio to get started.' : 'Check back later.'}</Empty>;
  }
  return (
    <div className="py-6 space-y-8">
      {c.live && (
        <Link to={`/live/${c.live.id}`} className="flex flex-col md:flex-row gap-6 pb-8 border-b border-line">
          <div className="md:w-[424px] aspect-video rounded-xl bg-gradient-to-br from-accent-2 to-accent grid place-items-center overflow-hidden relative">
            {c.live.thumb ? <img src={c.live.thumb} alt="" className="absolute inset-0 w-full h-full object-cover" /> : <Icon name="live" size={64} className="text-white" />}
            <span className="absolute right-2 bottom-2 rounded bg-live text-white text-xs px-1.5 py-0.5 font-medium">LIVE</span>
          </div>
          <div><h3 className="text-lg font-medium">{c.live.title}</h3><p className="text-sm text-live mt-1">{compact(c.live.viewers)} watching now</p></div>
        </Link>
      )}
      {feature && (
        <Link to={`/watch?v=${feature.id}`} className="flex flex-col md:flex-row gap-6 pb-8 border-b border-line">
          <img src={feature.thumb} alt="" className="md:w-[424px] aspect-video rounded-xl object-cover bg-chip" />
          <div><h3 className="text-lg font-medium">{feature.title}</h3><p className="text-xs text-fg2 mt-2">{compact(feature.views)} views</p></div>
        </Link>
      )}
      {latest.data?.items.length > 1 && <section><h3 className="text-xl font-bold mb-4">Videos</h3><Grid>{latest.data.items.slice(1, 9).map((v) => <VideoCard key={v.id} v={v} showChannel={false} />)}</Grid></section>}
      {shorts.data?.items.length > 0 && <section className="border-t border-line pt-6"><h3 className="flex items-center gap-2 text-xl font-bold mb-4"><Icon name="shorts" />Shorts</h3>
        <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">{shorts.data.items.map((v) => <ShortCard key={v.id} v={v} />)}</div></section>}
      {popular.data?.items.length > 3 && <section className="border-t border-line pt-6"><h3 className="text-xl font-bold mb-4">Popular videos</h3><Grid>{popular.data.items.map((v) => <VideoCard key={v.id} v={v} showChannel={false} />)}</Grid></section>}
    </div>
  );
}

function PlaylistsTab({ handle }) {
  const pl = useFetch(`/channels/${handle}/playlists`);
  if (pl.data && !pl.data.length) return <p className="text-fg2 py-12 text-center">This channel has no public playlists.</p>;
  return <Grid className="py-6">{(pl.data || []).map((p) => <PlaylistCard key={p.id} p={p} />)}</Grid>;
}

export function PlaylistCard({ p }) {
  const href = p.first_video ? `/watch?v=${p.first_video}&list=${p.id}` : `/playlist?list=${p.id}`;
  return (
    <div className="flex flex-col gap-3">
      <Link to={href} className="relative block aspect-video">
        <span className="absolute inset-x-3 -top-1.5 h-full rounded-xl bg-chip-hover" />
        <span className="absolute inset-x-1.5 -top-0.5 h-full rounded-xl bg-fg2/40" />
        <span className="absolute inset-0 rounded-xl overflow-hidden bg-chip">
          {p.thumb ? <img src={p.thumb} alt="" className="w-full h-full object-cover" /> : <span className="grid place-items-center h-full text-fg2"><Icon name="playlists" size={48} /></span>}
          <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 text-white text-xs font-medium px-1.5 py-0.5 flex items-center gap-1"><Icon name="playlists" size={16} />{p.count} video{p.count === 1 ? '' : 's'}</span>
        </span>
      </Link>
      <div>
        <Link to={href} className="font-medium line-clamp-2">{p.title}</Link>
        <div className="text-sm text-fg2 flex items-center gap-1">{p.kind === 'liked' || p.kind === 'watch_later' || p.visibility === 'private' ? <><Icon name="lock" size={14} />Private</> : p.visibility === 'unlisted' ? 'Unlisted' : 'Public'} · Playlist</div>
        <Link to={`/playlist?list=${p.id}`} className="text-sm text-fg2 hover:text-fg">View full playlist</Link>
      </div>
    </div>
  );
}

export default function Channel() {
  const { atHandle, tab = '' } = useParams();
  const nav = useNavigate();
  const handle = atHandle?.startsWith('@') ? atHandle.slice(1) : null;
  const { data: c, loading, setData } = useFetch(handle ? `/channels/${encodeURIComponent(handle)}` : null);
  const [about, setAbout] = useState(false);
  useEffect(() => { if (c) document.title = `${c.name} - Tsunami`; return () => { document.title = 'Tsunami'; }; }, [c]);
  useEffect(() => { if (c && handle && c.handle !== handle && handle.toLowerCase() === c.handle.toLowerCase()) nav(`/@${c.handle}${tab ? `/${tab}` : ''}`, { replace: true }); }, [c, handle, tab, nav]);

  if (!handle) return <NotFound />;
  if (loading && !c) return <div className="grid place-items-center h-[50vh]"><Spinner size={48} /></div>;
  if (!c) return <NotFound />;
  if (c.suspended && !c.is_owner) {
    return <Empty icon="block" title="This channel is unavailable">It was suspended by a Tsunami admin{c.status_reason ? `: ${c.status_reason}` : '.'}</Empty>;
  }
  const tabs = c.memberships || c.members_videos ? [...TABS.slice(0, 4), ['membership', 'Membership'], TABS[4]] : TABS;

  return (
    <div className="max-w-[1284px] mx-auto px-4 sm:px-6">
      {c.banner && <div className="mt-2 aspect-[6.2/1] rounded-xl overflow-hidden bg-chip"><img src={c.banner} alt="" className="w-full h-full object-cover" /></div>}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 py-4">
        <Avatar src={c.avatar} name={c.name} size={160} className="hidden sm:block" />
        <div className="flex sm:block items-center gap-4">
          <Avatar src={c.avatar} name={c.name} size={72} className="sm:hidden" />
          <div className="min-w-0">
            <h1 className="text-3xl sm:text-4xl font-bold flex items-center gap-2">{c.name}{c.verified && <Verified size={22} />}</h1>
            {c.suspended && <p className="mt-2 text-sm text-red-500 flex items-center gap-1.5"><Icon name="block" size={18} />Suspended by an admin{c.status_reason ? `: ${c.status_reason}` : ''}. Only you can see this channel.</p>}
            <div className="text-sm text-fg2 mt-2"><span className="text-fg font-medium">@{c.handle}</span> · {subs(c.subscribers)} · {c.video_count} video{c.video_count === 1 ? '' : 's'}</div>
            <button type="button" onClick={() => setAbout(true)} className="text-sm text-fg2 mt-2 line-clamp-1 text-left max-w-xl">{c.description || 'More about this channel'} <span className="text-fg font-medium">...more</span></button>
            <div className="mt-3 flex gap-2">
              {c.is_owner ? (
                <><Link to="/studio/customize" className="h-9 px-4 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium grid place-items-center">Customize channel</Link>
                  <Link to="/studio/content" className="h-9 px-4 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium grid place-items-center">Manage videos</Link></>
              ) : <>
                <SubscribeButton channel={c} onChange={(r) => setData((x) => ({ ...x, subscribed: r.subscribed, subscribers: r.subscribers }))} />
                <JoinButton channel={c} onChange={(r) => setData((x) => ({ ...x, ...r }))} />
              </>}
            </div>
          </div>
        </div>
      </div>
      <nav className="flex gap-6 border-b border-line overflow-x-auto no-scrollbar">
        {tabs.map(([k, l]) => (
          <NavLink key={k} to={`/@${c.handle}${k ? `/${k}` : ''}`} end
            className={({ isActive }) => `h-12 grid place-items-center text-base font-medium whitespace-nowrap border-b-2 ${isActive ? 'border-fg' : 'border-transparent text-fg2 hover:border-fg2'}`}>{l}</NavLink>
        ))}
      </nav>
      {tab === '' && <HomeTab c={c} handle={c.handle} />}
      {tab === 'videos' && <VideosTab handle={c.handle} tab="videos" />}
      {tab === 'shorts' && <VideosTab handle={c.handle} tab="shorts" />}
      {tab === 'streams' && <VideosTab handle={c.handle} tab="live" />}
      {tab === 'playlists' && <PlaylistsTab handle={c.handle} />}
      {tab === 'membership' && (
        <>
          {!c.member_level && !c.is_owner && c.memberships && (
            <div className="mt-6 rounded-xl bg-chip p-5 flex flex-wrap items-center gap-4">
              <Icon name="star" size={32} className="text-accent" />
              <div className="flex-1 min-w-[200px]"><div className="font-medium">Join to unlock members-only videos</div><div className="text-sm text-fg2">{c.members.toLocaleString()} member{c.members === 1 ? '' : 's'} so far</div></div>
              <JoinButton channel={c} onChange={(r) => setData((x) => ({ ...x, ...r }))} />
            </div>
          )}
          <VideosTab handle={c.handle} tab="members" />
        </>
      )}
      <Modal open={about} onClose={() => setAbout(false)} title="About" width={560}>
        {c.description && <p className="whitespace-pre-wrap text-sm mb-6"><RichText text={c.description} /></p>}
        <h3 className="font-bold mb-3">Channel details</h3>
        <ul className="space-y-3 text-sm">
          <li className="flex gap-4"><Icon name="globe" />{location.origin}/@{c.handle}</li>
          <li className="flex gap-4"><Icon name="subs" />{c.subscribers.toLocaleString()} subscribers</li>
          {c.memberships && <li className="flex gap-4"><Icon name="star" />{c.members.toLocaleString()} members</li>}
          <li className="flex gap-4"><Icon name="play" />{c.video_count.toLocaleString()} videos</li>
          <li className="flex gap-4"><Icon name="eye" />{c.total_views.toLocaleString()} views</li>
          <li className="flex gap-4"><Icon name="info" />Joined {fullDate(c.created_at)}</li>
        </ul>
      </Modal>
    </div>
  );
}
