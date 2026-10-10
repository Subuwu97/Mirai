// Search, Subscriptions, channel list, You, History, Playlists, Playlist, Live directory.
import { useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import VideoCard, { Grid, VideoRow } from '../components/VideoCard.jsx';
import { Avatar, Button, Empty, Spinner, Modal, Field, Select } from '../components/ui.jsx';
import { SubscribeButton } from '../components/Social.jsx';
import { PlaylistCard } from './Channel.jsx';
import Icon from '../components/Icons.jsx';
import { api, loginUrl } from '../lib/api.js';
import { useApp, useFetch, usePaged } from '../lib/app.jsx';
import { subs, timeAgo } from '../lib/format.js';

function SignInWall({ icon, title, text }) {
  return (
    <Empty icon={icon} title={title}>
      <p>{text}</p>
      <a href={loginUrl()} className="inline-flex items-center gap-1.5 h-9 pl-2 pr-3 mt-5 rounded-full border border-line text-accent font-medium hover:bg-accent/10"><Icon name="account" />Sign in</a>
    </Empty>
  );
}

export function Search() {
  const [params] = useSearchParams();
  const q = params.get('search_query') || '';
  const res = usePaged(q ? `/search?q=${encodeURIComponent(q)}` : null);
  const channels = res.extra?.channels || [];
  return (
    <div className="max-w-[1096px] mx-auto px-4 sm:px-6 py-4">
      {channels.map((c) => (
        <div key={c.id} className="flex items-center gap-4 sm:gap-8 py-4 border-b border-line mb-4">
          <Link to={`/@${c.handle}`} className="sm:w-[360px] flex justify-center shrink-0"><Avatar src={c.avatar} name={c.name} size={136} className="hidden sm:block" /><Avatar src={c.avatar} name={c.name} size={72} className="sm:hidden" /></Link>
          <div className="flex-1 min-w-0">
            <Link to={`/@${c.handle}`} className="text-lg">{c.name}</Link>
            <div className="text-xs text-fg2">@{c.handle} · {subs(c.subscribers)} · {c.videos} videos</div>
            <p className="text-xs text-fg2 mt-1 line-clamp-2">{c.description}</p>
          </div>
          <SubscribeButton channel={c} />
        </div>
      ))}
      <div className="flex flex-col gap-4">{res.items.map((v) => <VideoRow key={v.id} v={v} large />)}</div>
      {!res.loading && !res.items.length && !channels.length && <Empty icon="search" title="No results found">Try different keywords or remove search filters.</Empty>}
      <div ref={res.sentinel} className="h-10 grid place-items-center">{res.loading && <Spinner />}</div>
    </div>
  );
}

export function Subscriptions() {
  const { me } = useApp();
  const feed = usePaged(me.user ? '/feed/subscriptions' : null);
  if (!me.loading && !me.user) return <SignInWall icon="subs" title="Don't miss new videos" text="Sign in to see updates from your favorite Tsunami channels." />;
  const live = feed.extra?.live || [];
  return (
    <div className="px-4 sm:px-6 py-6">
      <div className="flex items-center justify-between mb-6"><h1 className="text-xl font-bold">Latest</h1><Link to="/feed/channels" className="text-sm font-medium text-accent">Manage</Link></div>
      {live.length > 0 && <Grid className="mb-10">{live.map((s) => <VideoCard key={s.id} v={s} />)}</Grid>}
      <Grid>{feed.items.map((v) => <VideoCard key={v.id} v={v} />)}</Grid>
      {!feed.loading && !feed.items.length && !live.length && <Empty icon="subs" title="No videos yet">Subscribe to channels and their new uploads will land here.</Empty>}
      <div ref={feed.sentinel} className="h-10 grid place-items-center">{feed.loading && <Spinner />}</div>
    </div>
  );
}

export function Channels() {
  const { me } = useApp();
  const list = useFetch(me.user ? '/subscriptions' : null);
  if (!me.loading && !me.user) return <SignInWall icon="subs" title="Your subscriptions" text="Sign in to manage the channels you follow." />;
  return (
    <div className="max-w-[1096px] mx-auto px-4 sm:px-6 py-6">
      <h1 className="text-3xl font-bold mb-6">All subscriptions</h1>
      {(list.data || []).map((c) => (
        <div key={c.id} className="flex items-center gap-6 py-4">
          <Link to={`/@${c.handle}`}><Avatar src={c.avatar} name={c.name} size={96} /></Link>
          <div className="flex-1 min-w-0"><Link to={`/@${c.handle}`} className="text-lg">{c.name}</Link><div className="text-xs text-fg2">@{c.handle}{c.last_upload ? ` · last upload ${timeAgo(c.last_upload)}` : ''}</div></div>
          <SubscribeButton channel={{ ...c, subscribed: true }} />
        </div>
      ))}
      {list.data?.length === 0 && <p className="text-fg2">You haven't subscribed to any channels yet.</p>}
    </div>
  );
}

function Shelf({ title, to, children }) {
  return (
    <section className="py-6 border-b border-line">
      <div className="flex items-center justify-between mb-4"><h2 className="text-xl font-bold">{title}</h2>{to && <Link to={to} className="h-9 px-4 rounded-full border border-line text-sm font-medium grid place-items-center hover:bg-hover">View all</Link>}</div>
      {children}
    </section>
  );
}

export function You() {
  const { me, cfg } = useApp();
  const history = useFetch(me.user ? '/library/history?limit=12' : null);
  const playlists = useFetch(me.user ? '/playlists' : null);
  if (!me.loading && !me.user) return <SignInWall icon="you" title="Enjoy your favorite videos" text="Sign in to access videos that you've liked or saved." />;
  if (!me.user) return null;
  const wl = playlists.data?.find((p) => p.kind === 'watch_later');
  const ll = playlists.data?.find((p) => p.kind === 'liked');
  const row = 'flex gap-4 overflow-x-auto no-scrollbar pb-2';
  return (
    <div className="px-4 sm:px-6 py-6 max-w-[1700px]">
      <div className="flex items-center gap-4 pb-4">
        <Avatar src={me.channel?.avatar || me.user.picture} name={me.user.name} size={120} />
        <div>
          <h1 className="text-4xl font-bold">{me.user.name}</h1>
          <div className="text-sm text-fg2 mt-1">@{me.channel?.handle} · <Link to={`/@${me.channel?.handle}`} className="text-fg">View channel</Link></div>
          <div className="flex gap-2 mt-3">
            <a href={`/auth/login?switch=1&return=/feed/you`} className="h-8 px-3 rounded-full bg-chip hover:bg-chip-hover text-xs font-medium inline-flex items-center gap-1.5"><Icon name="switch" size={18} />Switch account</a>
            <a href={`${cfg.accountsUrl}/myaccount`} className="h-8 px-3 rounded-full bg-chip hover:bg-chip-hover text-xs font-medium inline-flex items-center gap-1.5"><Icon name="manage" size={18} />Mirai Account</a>
          </div>
        </div>
      </div>
      <Shelf title="History" to="/feed/history">
        <div className={row}>{(history.data?.items || []).map((v) => <div key={v.id} className="w-[250px] shrink-0"><VideoCard v={v} showChannel={false} /></div>)}</div>
        {history.data?.items.length === 0 && <p className="text-sm text-fg2">Videos you watch will show up here.</p>}
      </Shelf>
      <Shelf title="Playlists" to="/feed/playlists">
        <div className={row}>{(playlists.data || []).filter((p) => p.kind === 'user').map((p) => <div key={p.id} className="w-[250px] shrink-0"><PlaylistCard p={p} /></div>)}</div>
        {playlists.data && !playlists.data.some((p) => p.kind === 'user') && <p className="text-sm text-fg2">Create playlists with the Save button under any video.</p>}
      </Shelf>
      {wl && <Shelf title="Watch later" to="/playlist?list=WL"><div className={row}><div className="w-[250px] shrink-0"><PlaylistCard p={{ ...wl, id: 'WL' }} /></div></div></Shelf>}
      {ll && <Shelf title="Liked videos" to="/playlist?list=LL"><div className={row}><div className="w-[250px] shrink-0"><PlaylistCard p={ll} /></div></div></Shelf>}
    </div>
  );
}

export function History() {
  const { me, notify } = useApp();
  const list = usePaged(me.user ? '/library/history' : null);
  if (!me.loading && !me.user) return <SignInWall icon="history" title="Keep track of what you watch" text="Watch history isn't viewable when signed out." />;
  const clear = async () => { if (!confirm('Clear all watch history?')) return; await api.del('/library/history'); list.setItems([]); notify('Watch history cleared'); };
  const remove = async (v) => { await api.del(`/library/history?video=${v.id}`); list.setItems((xs) => xs.filter((x) => x.id !== v.id)); };
  let lastDay = '';
  return (
    <div className="max-w-[1096px] mx-auto px-4 sm:px-6 py-6 flex gap-10">
      <div className="flex-1 min-w-0">
        <h1 className="text-4xl font-bold mb-6">Watch history</h1>
        <div className="flex flex-col gap-4">
          {list.items.map((v) => {
            const d = new Date(v.watched_at).toDateString();
            const head = d !== lastDay ? (lastDay = d, <h2 key={`h${d}`} className="text-xl font-bold mt-4">{d === new Date().toDateString() ? 'Today' : d === new Date(Date.now() - 864e5).toDateString() ? 'Yesterday' : new Date(v.watched_at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</h2>) : null;
            return [head, <VideoRow key={v.id} v={v} large onRemove={() => remove(v)} removeLabel="Remove from watch history" />];
          })}
        </div>
        {!list.loading && !list.items.length && <p className="text-fg2">This list has no videos.</p>}
        <div ref={list.sentinel} className="h-10 grid place-items-center">{list.loading && <Spinner />}</div>
      </div>
      <aside className="hidden lg:block w-[300px] pt-20"><Button variant="tonal" onClick={clear}><Icon name="trash" />Clear all watch history</Button></aside>
    </div>
  );
}

export function Playlists() {
  const { me } = useApp();
  const pl = useFetch(me.user ? '/playlists' : null);
  if (!me.loading && !me.user) return <SignInWall icon="playlists" title="Your playlists" text="Sign in to see playlists you've created or saved." />;
  return (
    <div className="px-4 sm:px-6 py-6">
      <h1 className="text-4xl font-bold mb-6">Playlists</h1>
      <Grid>{(pl.data || []).map((p) => <PlaylistCard key={p.id} p={p.kind === 'watch_later' ? { ...p, id: 'WL' } : p} />)}</Grid>
    </div>
  );
}

export function Playlist() {
  const [params] = useSearchParams();
  const id = params.get('list');
  const nav = useNavigate();
  const { me, notify } = useApp();
  const { data: p, loading, error, setData, reload } = useFetch(id ? `/playlists/${id}` : null);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState({});
  if (loading && !p) return <div className="grid place-items-center h-[50vh]"><Spinner size={48} /></div>;
  if (error?.status === 401) return <SignInWall icon="playlists" title="Sign in to see this list" text="Watch later and Liked videos are private to your account." />;
  if (!p) return <Empty title="This playlist doesn't exist or is private" />;
  const editable = p.is_owner && p.kind !== 'liked';
  const remove = async (v) => {
    if (p.kind === 'liked') await api.post(`/videos/${v.id}/rate`, { value: 0 });
    else await api.del(`/playlists/${id}/items/${v.id}`);
    setData((x) => ({ ...x, items: x.items.filter((i) => i.id !== v.id), count: x.count - 1 }));
    notify(`Removed from ${p.title}`);
  };
  const playAll = (shuffle) => {
    if (!p.items.length) return;
    const v = shuffle ? p.items[Math.floor(Math.random() * p.items.length)] : p.items[0];
    nav(`/watch?v=${v.id}&list=${id}`);
  };
  return (
    <div className="flex flex-col lg:flex-row gap-6 px-4 sm:px-6 py-6 max-w-[1700px]">
      <aside className="lg:w-[360px] shrink-0 lg:sticky lg:top-20 self-start rounded-2xl p-6 bg-gradient-to-b from-accent/50 via-accent/15 to-transparent">
        {p.thumb ? <img src={p.thumb} alt="" className="w-full aspect-video object-cover rounded-xl" /> : <div className="w-full aspect-video rounded-xl bg-chip grid place-items-center"><Icon name="playlists" size={48} /></div>}
        <h1 className="text-3xl font-bold mt-6 break-words">{p.title}</h1>
        <div className="text-sm font-medium mt-3">{p.owner.name}</div>
        <div className="text-xs text-fg2 mt-1 flex items-center gap-1">Playlist · {p.visibility === 'public' ? 'Public' : p.visibility === 'unlisted' ? 'Unlisted' : <><Icon name="lock" size={14} />Private</>} · {p.count} video{p.count === 1 ? '' : 's'}</div>
        {p.description && <p className="text-sm mt-3 whitespace-pre-wrap">{p.description}</p>}
        <div className="flex gap-2 mt-5">
          <Button className="flex-1" onClick={() => playAll(false)} disabled={!p.items.length}><Icon name="play" />Play all</Button>
          <Button variant="tonal" className="flex-1" onClick={() => playAll(true)} disabled={!p.items.length}><Icon name="shuffle" />Shuffle</Button>
        </div>
        {editable && p.kind === 'user' && (
          <div className="flex gap-2 mt-3">
            <Button variant="tonal" onClick={() => { setForm({ title: p.title, description: p.description, visibility: p.visibility }); setEditOpen(true); }}><Icon name="edit" size={18} />Edit</Button>
            <Button variant="tonal" onClick={async () => { if (confirm('Delete this playlist?')) { await api.del(`/playlists/${id}`); nav('/feed/playlists'); } }}><Icon name="trash" size={18} />Delete</Button>
          </div>
        )}
      </aside>
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        {p.items.map((v, i) => <VideoRow key={v.id} v={v} index={i} playlistId={id} onRemove={me.user && p.is_owner ? () => remove(v) : undefined} removeLabel={`Remove from ${p.title}`} />)}
        {!p.items.length && <p className="text-fg2 py-10">No videos in this playlist yet.</p>}
      </div>
      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit playlist" footer={<><Button variant="tonal" onClick={() => setEditOpen(false)}>Cancel</Button><Button variant="accent" onClick={async () => { await api.patch(`/playlists/${id}`, form); setEditOpen(false); reload(); }}>Save</Button></>}>
        <div className="space-y-4">
          <Field label="Title" value={form.title || ''} onChange={(title) => setForm((f) => ({ ...f, title }))} max={150} />
          <Field label="Description" multiline value={form.description || ''} onChange={(description) => setForm((f) => ({ ...f, description }))} max={2000} />
          <Select label="Visibility" value={form.visibility || 'private'} onChange={(visibility) => setForm((f) => ({ ...f, visibility }))} options={[{ value: 'public', label: 'Public' }, { value: 'unlisted', label: 'Unlisted' }, { value: 'private', label: 'Private' }]} />
        </div>
      </Modal>
    </div>
  );
}

export function LiveDirectory() {
  const live = useFetch('/live');
  return (
    <div className="px-4 sm:px-6 py-6">
      <h1 className="flex items-center gap-3 text-4xl font-bold mb-6"><span className="w-14 h-14 rounded-full bg-live/15 text-live grid place-items-center"><Icon name="live" size={32} /></span>Live</h1>
      <Grid>{(live.data || []).map((s) => <VideoCard key={s.id} v={s} />)}</Grid>
      {live.data?.length === 0 && <Empty icon="live" title="Nobody is live right now">Streams from OBS or any RTMP encoder show up here the moment they start.</Empty>}
    </div>
  );
}

