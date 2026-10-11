import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { Avatar, Button, Field, IconButton, Menu, Modal, Select, Spinner, Empty } from '../components/ui.jsx';
import { Verified } from '../components/Membership.jsx';
import Icon from '../components/Icons.jsx';
import { api, loginUrl } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, duration, fullDate, timeAgo } from '../lib/format.js';

const NAV = [['', 'Overview', 'dashboard'], ['channels', 'Channels', 'people'], ['videos', 'Videos', 'content'], ['reports', 'Reports', 'flag'], ['live', 'Live', 'live'], ['users', 'Users', 'account']];

const bytes = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; };
const Stat = ({ label, value, sub, to }) => {
  const body = <><div className="text-sm text-fg2">{label}</div><div className="text-3xl font-medium mt-1">{value}</div>{sub && <div className="text-xs text-fg2 mt-1">{sub}</div>}</>;
  return to ? <Link to={to} className="rounded-xl border border-line p-5 hover:bg-hover">{body}</Link> : <div className="rounded-xl border border-line p-5">{body}</div>;
};
const StatusChip = ({ s }) => {
  const c = { ready: 'bg-green-500/15 text-green-700 dark:text-green-400', processing: 'bg-accent/15 text-accent', failed: 'bg-red-500/15 text-red-600 dark:text-red-400', removed: 'bg-red-500/15 text-red-600 dark:text-red-400', active: 'bg-green-500/15 text-green-700 dark:text-green-400', suspended: 'bg-red-500/15 text-red-600 dark:text-red-400' }[s] || 'bg-chip';
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${c}`}>{s}</span>;
};

/** Paged admin list with search box: returns { items, total, next } pages. */
function usePagedList(base, query) {
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [base, query]);
  const sep = base.includes('?') ? '&' : '?';
  const r = useFetch(`${base}${sep}${query}&page=${page}`);
  return { ...r, page, setPage };
}
function Pager({ list }) {
  if (!list.data) return null;
  return (
    <div className="flex items-center justify-between text-sm text-fg2 mt-3">
      <span>{list.data.total.toLocaleString()} total</span>
      <div className="flex gap-1">
        <IconButton icon="chevronLeft" label="Previous page" size={36} disabled={!list.page} onClick={() => list.setPage(list.page - 1)} className="disabled:opacity-30" />
        <span className="px-2 self-center">Page {list.page + 1}</span>
        <IconButton icon="chevronRight" label="Next page" size={36} disabled={list.data.next === null} onClick={() => list.setPage(list.page + 1)} className="disabled:opacity-30" />
      </div>
    </div>
  );
}
function SearchBox({ value, onChange, placeholder }) {
  return (
    <label className="flex items-center gap-2 h-10 px-3 rounded-full border border-line focus-within:border-accent flex-1 min-w-[220px] max-w-md">
      <Icon name="search" size={20} className="text-fg2" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="bg-transparent outline-none text-sm flex-1" />
    </label>
  );
}
function useDebounced(v, ms = 300) {
  const [d, setD] = useState(v);
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

// ---------------------------------------------------------------- overview

function Overview() {
  const { data, reload } = useFetch('/admin/overview');
  useEffect(() => { const t = setInterval(reload, 10000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <Spinner />;
  const v = data.videos;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-medium">Overview</h1>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat label="Users" value={compact(data.users)} sub={`${data.new_users_24h} new today`} to="/admin/users" />
        <Stat label="Channels" value={compact(data.channels)} sub={data.suspended_channels ? `${data.suspended_channels} suspended` : 'none suspended'} to="/admin/channels" />
        <Stat label="Videos" value={compact((v.ready || 0) + (v.processing || 0) + (v.failed || 0) + (v.removed || 0))} sub={`${data.uploads_24h} uploaded today`} to="/admin/videos" />
        <Stat label="Total views" value={compact(data.views)} sub={`${compact(data.views_24h)} in the last 6 hours`} />
        <Stat label="Open reports" value={data.open_reports} to="/admin/reports" />
        <Stat label="Live now" value={data.live_now} sub={`${data.watching_now} people on watch pages`} to="/admin/live" />
        <Stat label="Processing queue" value={data.queue.active + data.queue.waiting} sub={`${data.queue.active} running · ${data.queue.waiting} waiting · ${v.failed || 0} failed${data.encoder ? ` · ${data.encoder.gpu ? '⚡ ' : ''}${data.encoder.label}` : ''}`} to="/admin/videos?status=processing" />
        <Stat label="Media storage" value={bytes(data.storage_bytes)} />
      </div>
      <div className="rounded-xl border border-line p-5">
        <h2 className="font-medium mb-3">Latest uploads</h2>
        {data.recent_uploads.map((x) => <VideoLine key={x.id} v={x} />)}
        {!data.recent_uploads.length && <p className="text-sm text-fg2">Nothing uploaded yet.</p>}
      </div>
    </div>
  );
}

function VideoLine({ v, actions }) {
  return (
    <div className="flex items-center gap-3 py-2 border-b border-line last:border-0">
      <Link to={`/watch?v=${v.id}`} className="relative w-[120px] aspect-video rounded overflow-hidden bg-chip shrink-0">
        {v.thumb && <img src={v.thumb} alt="" className="w-full h-full object-cover" />}
        {v.duration > 0 && <span className="absolute right-1 bottom-1 bg-black/80 text-white text-[10px] px-1 rounded">{duration(v.duration)}</span>}
      </Link>
      <div className="flex-1 min-w-0 text-sm">
        <Link to={`/watch?v=${v.id}`} className="font-medium line-clamp-1">{v.title}</Link>
        <div className="text-xs text-fg2 truncate"><Link to={`/@${v.channel.handle}`} className="hover:text-fg">{v.channel.name}</Link> · {timeAgo(v.created_at)} · {v.visibility}{v.height ? ` · ${v.height >= 2160 ? '4K' : `${Math.min(v.width, v.height)}p`}` : ''}</div>
        <div className="flex items-center gap-2 mt-1">
          <StatusChip s={v.status} />
          {v.status === 'processing' && <span className="text-xs text-fg2">{Math.round(v.progress)}%</span>}
          {v.open_reports > 0 && <span className="text-xs text-red-500 inline-flex items-center gap-1"><Icon name="flag" size={14} />{v.open_reports} report{v.open_reports === 1 ? '' : 's'}</span>}
          {v.channel_suspended && <span className="text-xs text-red-500">channel suspended</span>}
          {(v.error || v.removed_reason) && <span className="text-xs text-fg2 truncate" title={v.error || v.removed_reason}>{v.error || v.removed_reason}</span>}
        </div>
      </div>
      <div className="hidden sm:block text-right text-xs text-fg2 w-24">{compact(v.views)} views<br />{compact(v.likes)} likes</div>
      {actions}
    </div>
  );
}

// ---------------------------------------------------------------- channels

function ChannelDialog({ channel, onClose, onSaved }) {
  const { notify } = useApp();
  const isNew = !channel;
  const [f, setF] = useState(() => ({ name: channel?.name || '', handle: channel?.handle || '', description: channel?.description || '', owner: '', verified: !!channel?.verified,
    status: channel?.status || 'active', status_reason: channel?.status_reason || '' }));
  const set = (k) => (x) => setF((s) => ({ ...s, [k]: x }));
  const save = async () => {
    try {
      const body = { ...f };
      if (!isNew && !body.owner) delete body.owner;
      if (isNew && !body.handle) delete body.handle;
      onSaved(isNew ? await api.post('/admin/channels', body) : await api.patch(`/admin/channels/${channel.id}`, body));
      notify(isNew ? 'Channel created' : 'Channel updated');
      onClose();
    } catch (e) { notify(e.message); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Create channel' : `Manage ${channel.name}`} width={560}
      footer={<><Button variant="tonal" onClick={onClose}>Cancel</Button><Button variant="accent" disabled={!f.name.trim()} onClick={save}>{isNew ? 'Create' : 'Save'}</Button></>}>
      <div className="space-y-4 pt-1">
        {isNew && <p className="text-sm text-fg2">Creates a brand channel with its own name, handle, videos and subscribers. The owner manages it from Tsunami Studio after choosing it under <b>Switch channel</b> in the account menu.</p>}
        <Field label="Channel name" value={f.name} onChange={set('name')} max={60} />
        <Field label={isNew ? 'Handle (optional, generated from the name)' : 'Handle'} value={f.handle} onChange={(x) => set('handle')(x.replace(/^@/, ''))} max={30} />
        <Field label="Description" multiline rows={3} value={f.description} onChange={set('description')} max={1000} />
        {(isNew || !channel.is_primary) && (
          <Field label={isNew ? 'Owner: email or @handle (empty = you)' : `Transfer to (email or @handle) — now ${channel.owner.name}`} value={f.owner} onChange={set('owner')} max={200} />
        )}
        <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={f.verified} onChange={(e) => set('verified')(e.target.checked)} className="w-4 h-4 accent-accent" />Verified <Verified /></label>
        {!isNew && (
          <div className="rounded-lg border border-line p-3 space-y-3">
            <Select label="Status" value={f.status} onChange={set('status')} options={[{ value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended — hidden, can’t upload or stream' }]} />
            {f.status === 'suspended' && <Field label="Reason shown to the owner" value={f.status_reason} onChange={set('status_reason')} max={300} />}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Channels() {
  const { notify } = useApp();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [sort, setSort] = useState('');
  const [editing, setEditing] = useState(null); // null | 'new' | channel
  const dq = useDebounced(q);
  const list = usePagedList('/admin/channels', `q=${encodeURIComponent(dq)}&status=${status}&kind=${kind}&sort=${sort}`);
  const patch = async (c, body, msg) => {
    try { await api.patch(`/admin/channels/${c.id}`, body); notify(msg); list.reload(); } catch (e) { notify(e.message); }
  };
  const del = async (c) => {
    if (!confirm(`Delete ${c.name} and its ${c.videos} video(s)? This can't be undone.`)) return;
    try { await api.del(`/admin/channels/${c.id}`); notify('Channel deleted'); list.reload(); } catch (e) { notify(e.message); }
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-4"><h1 className="text-2xl font-medium">Channels</h1><Button variant="accent" onClick={() => setEditing('new')}><Icon name="add" size={20} />Create channel</Button></div>
      <div className="flex flex-wrap gap-3 mb-4">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, handle, owner or email" />
        <Select label="Status" value={status} onChange={setStatus} options={[{ value: '', label: 'Any' }, { value: 'active', label: 'Active' }, { value: 'suspended', label: 'Suspended' }]} className="w-36" />
        <Select label="Kind" value={kind} onChange={setKind} options={[{ value: '', label: 'All channels' }, { value: 'brand', label: 'Brand channels' }]} className="w-40" />
        <Select label="Sort" value={sort} onChange={setSort} options={[{ value: '', label: 'Newest' }, { value: 'subscribers', label: 'Subscribers' }, { value: 'views', label: 'Views' }, { value: 'videos', label: 'Videos' }, { value: 'name', label: 'Name' }]} className="w-36" />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[860px]">
          <thead className="text-left text-fg2 text-xs border-b border-line">
            <tr><th className="py-3 font-medium">Channel</th><th className="font-medium">Owner</th><th className="font-medium">Status</th><th className="font-medium text-right">Subscribers</th><th className="font-medium text-right">Videos</th><th className="font-medium text-right">Views</th><th /></tr>
          </thead>
          <tbody>
            {(list.data?.items || []).map((c) => (
              <tr key={c.id} className="border-b border-line hover:bg-hover">
                <td className="py-2.5 pr-4">
                  <Link to={`/@${c.handle}`} className="flex items-center gap-3">
                    <Avatar src={c.avatar} name={c.name} size={36} />
                    <span className="min-w-0"><span className="font-medium flex items-center gap-1">{c.name}{c.verified && <Verified />}{c.live_id && <span className="ml-1 rounded bg-live text-white text-[10px] px-1">LIVE</span>}</span>
                      <span className="block text-xs text-fg2">@{c.handle}{!c.is_primary && ' · brand'}</span></span>
                  </Link>
                </td>
                <td className="text-xs"><div>{c.owner.name}</div><div className="text-fg2">{c.owner.email}</div></td>
                <td><StatusChip s={c.status} />{c.status_reason && <div className="text-[11px] text-fg2 max-w-[160px] truncate" title={c.status_reason}>{c.status_reason}</div>}</td>
                <td className="text-right">{c.subscribers.toLocaleString()}</td>
                <td className="text-right">{c.videos.toLocaleString()}</td>
                <td className="text-right">{compact(c.views)}</td>
                <td>
                  <div className="flex justify-end">
                    <Menu width={220} trigger={({ toggle }) => <IconButton icon="more" label="Actions" size={36} iconSize={20} onClick={toggle} />}
                      items={[
                        { label: 'Manage…', icon: 'edit', onClick: () => setEditing(c) },
                        { label: 'Videos', icon: 'content', onClick: () => { window.location.href = `/admin/videos?channel=${c.id}`; } },
                        { label: c.verified ? 'Remove verification' : 'Verify', icon: 'verified', onClick: () => patch(c, { verified: !c.verified }, c.verified ? 'Verification removed' : 'Channel verified') },
                        c.status === 'suspended'
                          ? { label: 'Reinstate', icon: 'refresh', onClick: () => patch(c, { status: 'active' }, 'Channel reinstated') }
                          : { label: 'Suspend…', icon: 'block', onClick: () => { const r = prompt(`Suspend ${c.name}? Reason shown to the owner:`, ''); if (r !== null) patch(c, { status: 'suspended', status_reason: r }, 'Channel suspended'); } },
                        !c.is_primary && { divider: true },
                        !c.is_primary && { label: 'Delete channel', icon: 'trash', danger: true, onClick: () => del(c) },
                      ]} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.loading && !list.data && <div className="py-10 grid place-items-center"><Spinner /></div>}
        {list.data && !list.data.items.length && <p className="text-center text-fg2 py-12">No channels match.</p>}
      </div>
      <Pager list={list} />
      {editing && <ChannelDialog channel={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => list.reload()} />}
    </div>
  );
}

// ---------------------------------------------------------------- videos

function useVideoActions(onDone) {
  const { notify } = useApp();
  const act = async (fn, msg) => { try { await fn(); notify(msg); onDone(); } catch (e) { notify(e.message); } };
  return (v) => [
    v.status !== 'removed' && { label: 'Take down…', icon: 'block', onClick: () => { const r = prompt(`Take down "${v.title}"? Reason shown to the creator:`, 'Removed for violating the community guidelines'); if (r !== null) act(() => api.post(`/admin/videos/${v.id}/remove`, { reason: r }), 'Video taken down'); } },
    v.status === 'removed' && { label: 'Restore', icon: 'refresh', onClick: () => act(() => api.post(`/admin/videos/${v.id}/restore`), 'Video restored') },
    v.status === 'failed' && { label: 'Retry processing', icon: 'refresh', onClick: () => act(() => api.post(`/admin/videos/${v.id}/retry`), 'Processing again') },
    { label: 'Open', icon: 'play', onClick: () => window.open(`/watch?v=${v.id}`, '_blank') },
    { divider: true },
    { label: 'Delete permanently', icon: 'trash', danger: true, onClick: () => confirm(`Delete "${v.title}" permanently?`) && act(() => api.del(`/admin/videos/${v.id}`), 'Video deleted') },
  ];
}

function Videos() {
  const params = new URLSearchParams(location.search);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(params.get('status') || '');
  const [visibility, setVisibility] = useState('');
  const [reported, setReported] = useState(params.get('reported') === '1');
  const [sort, setSort] = useState('');
  const channel = params.get('channel') || '';
  const dq = useDebounced(q);
  const list = usePagedList('/admin/videos', `q=${encodeURIComponent(dq)}&status=${status}&visibility=${visibility}&reported=${reported ? 1 : ''}&sort=${sort}&channel=${channel}`);
  const actions = useVideoActions(() => list.reload());
  // Keep processing progress fresh.
  useEffect(() => {
    if (!list.data?.items.some((v) => v.status === 'processing')) return;
    const t = setTimeout(list.reload, 3000);
    return () => clearTimeout(t);
  }, [list.data]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <h1 className="text-2xl font-medium mb-4">Videos{channel && list.data?.items[0] ? ` — ${list.data.items[0].channel.name}` : ''}</h1>
      <div className="flex flex-wrap gap-3 mb-4 items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search title, video id or @handle" />
        <Select label="Status" value={status} onChange={setStatus} options={[{ value: '', label: 'Any' }, 'ready', 'processing', 'failed', 'removed']} className="w-36" />
        <Select label="Visibility" value={visibility} onChange={setVisibility} options={[{ value: '', label: 'Any' }, 'public', 'unlisted', 'private', 'members']} className="w-36" />
        <Select label="Sort" value={sort} onChange={setSort} options={[{ value: '', label: 'Newest' }, { value: 'views', label: 'Most viewed' }, { value: 'likes', label: 'Most liked' }, { value: 'reports', label: 'Most reported' }]} className="w-40" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={reported} onChange={(e) => setReported(e.target.checked)} className="w-4 h-4 accent-accent" />Reported only</label>
      </div>
      <div className="rounded-xl border border-line px-4">
        {(list.data?.items || []).map((v) => (
          <VideoLine key={v.id} v={v} actions={<Menu width={220} trigger={({ toggle }) => <IconButton icon="more" label="Actions" size={36} iconSize={20} onClick={toggle} />} items={actions(v)} />} />
        ))}
        {list.loading && !list.data && <div className="py-10 grid place-items-center"><Spinner /></div>}
        {list.data && !list.data.items.length && <p className="text-center text-fg2 py-12">No videos match.</p>}
      </div>
      <Pager list={list} />
    </div>
  );
}

// ---------------------------------------------------------------- reports

function Reports() {
  const { notify } = useApp();
  const [status, setStatus] = useState('open');
  const { data, reload } = useFetch(`/admin/reports?status=${status}`);
  const act = async (r, action) => {
    let reason;
    if (action === 'remove') { reason = prompt('Reason shown to the creator:', `Removed after a report: ${r.reason}`); if (reason === null) return; }
    await api.post(`/admin/reports/${r.id}`, { action, reason });
    notify({ remove: 'Video taken down', dismiss: 'Report dismissed', resolve: 'Marked as resolved' }[action]);
    reload();
  };
  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-2xl font-medium">Reports</h1>
        <div className="flex gap-2">{['open', 'resolved', 'dismissed'].map((s) => <button key={s} type="button" onClick={() => setStatus(s)} className={`h-8 px-3 rounded-full text-sm ${status === s ? 'bg-fg text-bg' : 'bg-chip'}`}>{s}</button>)}</div>
      </div>
      {!data ? <Spinner /> : !data.length ? <Empty icon="flag" title={status === 'open' ? 'No open reports' : `No ${status} reports`}>Reports from viewers show up here.</Empty> : (
        <div className="space-y-3">
          {data.map((r) => (
            <div key={r.id} className="rounded-xl border border-line p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm mb-2">
                <span className="inline-flex items-center gap-1 font-medium text-red-500"><Icon name="flag" size={16} />{r.reason}</span>
                <span className="text-fg2">· {r.reporter ? `${r.reporter.name} (${r.reporter.email})` : 'deleted user'} · {timeAgo(r.created_at)}</span>
              </div>
              {r.details && <p className="text-sm whitespace-pre-wrap mb-2 rounded-lg bg-chip p-3">{r.details}</p>}
              {r.video ? <VideoLine v={r.video} /> : <p className="text-sm text-fg2">The video has been deleted.</p>}
              {r.status === 'open' && (
                <div className="flex gap-2 justify-end mt-2">
                  <Button variant="tonal" onClick={() => act(r, 'dismiss')}>Dismiss</Button>
                  <Button variant="tonal" onClick={() => act(r, 'resolve')}>Mark resolved</Button>
                  {r.video && r.video.status !== 'removed' && <Button variant="accent" className="!bg-red-600" onClick={() => act(r, 'remove')}>Take down video</Button>}
                </div>
              )}
              {r.status !== 'open' && r.resolved_at && <p className="text-xs text-fg2 text-right mt-2">{r.status} {timeAgo(r.resolved_at)}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- live

function Live() {
  const { notify } = useApp();
  const { data, reload } = useFetch('/admin/live');
  useEffect(() => { const t = setInterval(reload, 5000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const end = async (s) => {
    if (!confirm(`End "${s.title}" now? The streamer's encoder is disconnected.`)) return;
    await api.post(`/admin/live/${s.id}/end`); notify('Stream ended'); reload();
  };
  if (!data) return <Spinner />;
  return (
    <div>
      <h1 className="text-2xl font-medium mb-4">Live streams</h1>
      {!data.length && <Empty icon="live" title="No streams this week" />}
      <div className="rounded-xl border border-line divide-y divide-line">
        {data.map((s) => (
          <div key={s.id} className="flex items-center gap-4 px-4 py-3 text-sm">
            {s.status === 'live' ? <span className="rounded bg-live text-white text-xs px-1.5 py-0.5 font-medium">LIVE</span> : <span className="text-xs text-fg2 w-10">ended</span>}
            <div className="flex-1 min-w-0">
              <Link to={s.status === 'live' ? `/live/${s.id}` : s.vod_video_id ? `/watch?v=${s.vod_video_id}` : '#'} className="font-medium truncate block">{s.title}</Link>
              <div className="text-xs text-fg2"><Link to={`/@${s.channel.handle}`}>{s.channel.name}</Link> · started {timeAgo(s.started_at)}{s.ended_at ? ` · ${duration((s.ended_at - s.started_at) / 1000)}` : ''}</div>
            </div>
            <div className="text-xs text-fg2 text-right">{s.status === 'live' ? `${s.viewers} watching` : ''}<br />peak {s.peak_viewers}</div>
            {s.status === 'live' && <Button variant="tonal" onClick={() => end(s)}>End stream</Button>}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- users

function Users() {
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const list = usePagedList('/admin/users', `q=${encodeURIComponent(dq)}`);
  return (
    <div>
      <h1 className="text-2xl font-medium mb-4">Users</h1>
      <div className="flex gap-3 mb-4"><SearchBox value={q} onChange={setQ} placeholder="Search name or email" /></div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[720px]">
          <thead className="text-left text-fg2 text-xs border-b border-line"><tr><th className="py-3 font-medium">User</th><th className="font-medium">Channel</th><th className="font-medium text-right">Channels</th><th className="font-medium text-right">Videos</th><th className="font-medium text-right">Comments</th><th className="font-medium text-right">Joined</th></tr></thead>
          <tbody>
            {(list.data?.items || []).map((u) => (
              <tr key={u.id} className="border-b border-line">
                <td className="py-2.5"><div className="flex items-center gap-3"><Avatar src={u.picture} name={u.name} size={32} /><div><div className="font-medium flex items-center gap-1.5">{u.name}{u.is_admin && <span className="rounded-full bg-accent/15 text-accent text-[10px] px-1.5">admin</span>}</div><div className="text-xs text-fg2">{u.email}</div></div></div></td>
                <td>{u.handle && <Link to={`/@${u.handle}`} className="text-accent">@{u.handle}</Link>}</td>
                <td className="text-right">{u.channels}</td>
                <td className="text-right">{u.videos}</td>
                <td className="text-right">{u.comments}</td>
                <td className="text-right text-fg2">{fullDate(u.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager list={list} />
      <p className="text-xs text-fg2 mt-6">Admins are managed in Mirai Account: <code className="bg-chip px-1 rounded">node accounts/scripts/admin.js make-admin &lt;username&gt;</code>. They sign out and back in to Tsunami for it to take effect.</p>
    </div>
  );
}

export default function Admin() {
  const { section = '' } = useParams();
  const { me } = useApp();
  const counts = useFetch(me.user?.is_admin ? '/admin/overview' : null);
  if (me.loading) return null;
  if (!me.user) return <Empty icon="shield" title="Admin panel"><a href={loginUrl()} className="text-accent">Sign in</a> with an admin account.</Empty>;
  if (!me.user.is_admin) return <Empty icon="shield" title="Admins only">Your account isn't a Tsunami admin.</Empty>;
  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      <aside className="hidden md:flex flex-col w-[240px] shrink-0 border-r border-line py-6">
        <div className="flex items-center gap-3 px-6 pb-6"><Icon name="shield" size={32} className="text-accent" /><div><div className="font-medium">Admin panel</div><div className="text-xs text-fg2">Tsunami</div></div></div>
        {NAV.map(([k, l, icon]) => (
          <NavLink key={k} to={`/admin${k ? `/${k}` : ''}`} end
            className={({ isActive }) => `flex items-center gap-6 h-12 px-6 text-[15px] ${isActive ? 'bg-chip text-accent border-l-4 border-accent pl-5' : 'hover:bg-hover'}`}>
            <Icon name={icon} /><span className="flex-1">{l}</span>
            {k === 'reports' && counts.data?.open_reports > 0 && <span className="rounded-full bg-red-500 text-white text-xs px-1.5 min-w-5 text-center">{counts.data.open_reports}</span>}
          </NavLink>
        ))}
      </aside>
      <div className="flex-1 min-w-0 p-4 sm:p-8">
        <div className="md:hidden flex gap-2 mb-6 overflow-x-auto no-scrollbar">
          {NAV.map(([k, l]) => <NavLink key={k} to={`/admin${k ? `/${k}` : ''}`} end className={({ isActive }) => `h-9 px-4 rounded-full text-sm font-medium grid place-items-center whitespace-nowrap ${isActive ? 'bg-fg text-bg' : 'bg-chip'}`}>{l}</NavLink>)}
        </div>
        {section === '' && <Overview />}
        {section === 'channels' && <Channels />}
        {section === 'videos' && <Videos />}
        {section === 'reports' && <Reports />}
        {section === 'live' && <Live />}
        {section === 'users' && <Users />}
      </div>
    </div>
  );
}
