import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { Avatar, Button, Field, IconButton, Menu, Modal, Select, Spinner, Empty } from '../components/ui.jsx';
import { Verified } from '../components/Membership.jsx';
import Icon from '../components/Icons.jsx';
import { api, loginUrl } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, duration, fullDate, timeAgo } from '../lib/format.js';

// [path, label, icon, who]: moderators see the moderation sections; admins (and server owners) see everything.
const NAV = [['', 'Overview', 'dashboard', 'admin'], ['reports', 'Reports', 'flag', 'moderator'], ['age', '18+ review', 'eyeOff', 'moderator'],
  ['videos', 'Videos', 'content', 'moderator'], ['comments', 'Comments', 'comment', 'moderator'], ['channels', 'Channels', 'people', 'moderator'],
  ['live', 'Live', 'live', 'admin'], ['users', 'Users', 'account', 'admin'], ['roles', 'Roles', 'shield', 'admin'], ['settings', 'Settings', 'settings', 'admin']];
const isAdminRole = (role) => role === 'admin' || role === 'owner';
const ROLE_LABEL = { owner: 'Server owner', admin: 'Admin', moderator: 'Moderator' };
const RoleChip = ({ role }) => (role ? <span className={`rounded-full text-[10px] px-1.5 ${role === 'moderator' ? 'bg-green-500/15 text-green-700 dark:text-green-400' : 'bg-accent/15 text-accent'}`}>{ROLE_LABEL[role]}</span> : null);
const AgeChip = ({ age }) => (age?.restricted ? <span className="rounded bg-red-600 text-white text-[10px] px-1" title={age.note || ''}>18+{age.source ? ` · ${age.source}` : ''}</span> : null);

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
        <Stat label="Media storage" value={bytes(data.storage_bytes)} sub={data.enhanced?.videos ? `${bytes(data.enhanced.bytes)} is Enhanced bitrate (${data.enhanced.videos} video${data.enhanced.videos === 1 ? '' : 's'})` : 'no Enhanced bitrate copies yet'} to="/admin/settings" />
        <Stat label="18+ review queue" value={data.age_reviews} sub={`${data.age_restricted} age-restricted video${data.age_restricted === 1 ? '' : 's'}`} to="/admin/age" />
        <Stat label="18+ check" value={data.scan.waiting ? `${data.scan.waiting} waiting` : 'Idle'} sub={`${data.scan.unscanned} not checked yet · ${data.scan.model.name}${data.scan.model.backend ? ` (${data.scan.model.backend})` : ''}`} to="/admin/settings" />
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
          <AgeChip age={v.age} />
          {v.age?.review && <span className="text-xs text-amber-600">{v.age.review === 'appeal' ? 'creator asked for a review' : 'borderline: waiting for review'}</span>}
          {v.enhanced?.length > 0 && <span className="text-xs text-fg2">Enhanced {v.enhanced.join('/')}p</span>}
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
  const { notify, me } = useApp();
  const admin = isAdminRole(me.user.role);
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
      <div className="flex items-center justify-between mb-4"><h1 className="text-2xl font-medium">Channels</h1>{admin && <Button variant="accent" onClick={() => setEditing('new')}><Icon name="add" size={20} />Create channel</Button>}</div>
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
                        admin && { label: 'Manage…', icon: 'edit', onClick: () => setEditing(c) },
                        { label: 'Videos', icon: 'content', onClick: () => { window.location.href = `/admin/videos?channel=${c.id}`; } },
                        admin && { label: c.verified ? 'Remove verification' : 'Verify', icon: 'verified', onClick: () => patch(c, { verified: !c.verified }, c.verified ? 'Verification removed' : 'Channel verified') },
                        c.status === 'suspended'
                          ? { label: 'Reinstate', icon: 'refresh', onClick: () => patch(c, { status: 'active' }, 'Channel reinstated') }
                          : { label: 'Suspend…', icon: 'block', onClick: () => { const r = prompt(`Suspend ${c.name}? Reason shown to the owner:`, ''); if (r !== null) patch(c, { status: 'suspended', status_reason: r }, 'Channel suspended'); } },
                        admin && !c.is_primary && { divider: true },
                        admin && !c.is_primary && { label: 'Delete channel', icon: 'trash', danger: true, onClick: () => del(c) },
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
  const { notify, me } = useApp();
  const admin = isAdminRole(me.user.role);
  const act = async (fn, msg) => { try { await fn(); notify(msg); onDone(); } catch (e) { notify(e.message); } };
  const age = (v, on) => { const note = prompt(on ? `Age-restrict "${v.title}"? Note for the creator:` : `Remove the age restriction on "${v.title}"? Note for the creator:`, ''); if (note !== null) act(() => api.post(`/admin/videos/${v.id}/age`, { restricted: on, note }), on ? 'Video age-restricted' : 'Age restriction removed'); };
  return (v) => [
    v.age?.restricted ? { label: 'Remove 18+ restriction…', icon: 'eye', onClick: () => age(v, false) } : { label: 'Age-restrict (18+)…', icon: 'eyeOff', onClick: () => age(v, true) },
    { label: 'Run the 18+ check again', icon: 'refresh', onClick: () => act(() => api.post(`/admin/videos/${v.id}/scan`), 'Checked') },
    v.status !== 'removed' && { label: 'Take down…', icon: 'block', onClick: () => { const r = prompt(`Take down "${v.title}"? Reason shown to the creator:`, 'Removed for violating the community guidelines'); if (r !== null) act(() => api.post(`/admin/videos/${v.id}/remove`, { reason: r }), 'Video taken down'); } },
    v.status === 'removed' && { label: 'Restore', icon: 'refresh', onClick: () => act(() => api.post(`/admin/videos/${v.id}/restore`), 'Video restored') },
    admin && v.status === 'failed' && { label: 'Retry processing', icon: 'refresh', onClick: () => act(() => api.post(`/admin/videos/${v.id}/retry`), 'Processing again') },
    { label: 'Open', icon: 'play', onClick: () => window.open(`/watch?v=${v.id}`, '_blank') },
    admin && { divider: true },
    admin && { label: 'Delete permanently', icon: 'trash', danger: true, onClick: () => confirm(`Delete "${v.title}" permanently?`) && act(() => api.del(`/admin/videos/${v.id}`), 'Video deleted') },
  ];
}

function Videos() {
  const params = new URLSearchParams(location.search);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(params.get('status') || '');
  const [visibility, setVisibility] = useState('');
  const [reported, setReported] = useState(params.get('reported') === '1');
  const [ageOnly, setAgeOnly] = useState(false);
  const [sort, setSort] = useState('');
  const channel = params.get('channel') || '';
  const dq = useDebounced(q);
  const list = usePagedList('/admin/videos', `q=${encodeURIComponent(dq)}&status=${status}&visibility=${visibility}&reported=${reported ? 1 : ''}&age=${ageOnly ? 1 : ''}&sort=${sort}&channel=${channel}`);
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
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ageOnly} onChange={(e) => setAgeOnly(e.target.checked)} className="w-4 h-4 accent-accent" />18+ only</label>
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
                <td className="py-2.5"><div className="flex items-center gap-3"><Avatar src={u.picture} name={u.name} size={32} /><div><div className="font-medium flex items-center gap-1.5">{u.name}<RoleChip role={u.role} /></div><div className="text-xs text-fg2">{u.email}</div></div></div></td>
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
      <p className="text-xs text-fg2 mt-6">Give people the Admin or Moderator role under <Link to="/admin/roles" className="text-accent">Roles</Link>. Server owners are admins in Mirai Account (<code className="bg-chip px-1 rounded">node accounts/scripts/admin.js make-admin &lt;username&gt;</code>).</p>
    </div>
  );
}

// ---------------------------------------------------------------- 18+ review

/** Borderline scans and creators' review requests. Restrict or clear (with a note for the creator), or keep as is. */
function AgeReviews() {
  const { notify } = useApp();
  const { data, reload } = useFetch('/admin/age-reviews');
  const act = async (v, kind) => {
    const q = { restrict: 'Age-restrict this video? Note for the creator:', clear: 'Mark it suitable for everyone? Note for the creator:', keep: v.age.restricted ? 'Keep the restriction? Note for the creator:' : 'Leave it unrestricted?' }[kind];
    const note = prompt(q, '');
    if (note === null) return;
    try {
      if (kind === 'keep') await api.post(`/admin/videos/${v.id}/age/dismiss`, { note });
      else await api.post(`/admin/videos/${v.id}/age`, { restricted: kind === 'restrict', note });
      notify({ restrict: 'Video age-restricted', clear: 'Age restriction cleared', keep: 'Review closed' }[kind]);
      reload();
    } catch (e) { notify(e.message); }
  };
  const pct = (x) => `${Math.round(x * 100)}%`;
  return (
    <div>
      <h1 className="text-2xl font-medium mb-1">18+ review</h1>
      <p className="text-sm text-fg2 mb-4">Videos the automatic check found borderline, and age restrictions the creator asked you to look at again.</p>
      {!data ? <Spinner /> : !data.length ? <Empty icon="eyeOff" title="Nothing to review">Borderline videos and review requests show up here.</Empty> : (
        <div className="space-y-3">
          {data.map((v) => (
            <div key={v.id} className="rounded-xl border border-line p-4" data-age-review={v.id}>
              <div className="text-sm mb-2 font-medium">{v.age.review === 'appeal' ? 'The creator asked for a review' : 'Borderline result from the automatic check'} · <span className="text-fg2 font-normal">{v.age.review_at ? timeAgo(v.age.review_at) : ''}</span></div>
              {v.age.review_note && <p className="text-sm whitespace-pre-wrap mb-2 rounded-lg bg-chip p-3">“{v.age.review_note}”</p>}
              <VideoLine v={v} />
              <p className="text-xs text-fg2 mt-2">Highest score {v.age.score != null ? pct(v.age.score) : 'not checked'}{v.top_frames.length ? ` · top frames: ${v.top_frames.map((f) => `${f.at < 0 ? 'thumbnail' : `${Math.floor(f.at / 60)}:${String(Math.floor(f.at % 60)).padStart(2, '0')}`} ${pct(f.porn + f.hentai)}`).join(', ')}` : ''}{v.age.restricted ? ` · restricted by ${v.age.source}: ${v.age.note || ''}` : ''}</p>
              <div className="flex flex-wrap gap-2 justify-end mt-2">
                <Button variant="tonal" onClick={() => act(v, 'keep')}>{v.age.restricted ? 'Keep restriction' : 'Leave as is'}</Button>
                {v.age.restricted ? <Button variant="accent" onClick={() => act(v, 'clear')}>Remove restriction</Button> : <Button variant="accent" className="!bg-red-600" onClick={() => act(v, 'restrict')}>Age-restrict (18+)</Button>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- comments

function Comments() {
  const { notify } = useApp();
  const [q, setQ] = useState('');
  const [hidden, setHidden] = useState(false);
  const dq = useDebounced(q);
  const list = usePagedList('/admin/comments', `q=${encodeURIComponent(dq)}&hidden=${hidden ? 1 : ''}`);
  const act = async (c, action) => {
    try {
      if (action === 'delete') { if (!confirm('Delete this comment and its replies?')) return; await api.del(`/admin/comments/${c.id}`); }
      else await api.post(`/admin/comments/${c.id}`, { action });
      notify({ hide: 'Comment hidden', restore: 'Comment restored', delete: 'Comment deleted' }[action]); list.reload();
    } catch (e) { notify(e.message); }
  };
  return (
    <div>
      <h1 className="text-2xl font-medium mb-4">Comments</h1>
      <div className="flex flex-wrap gap-3 mb-4 items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Search text, author, video title or id" />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="w-4 h-4 accent-accent" />Hidden only</label>
      </div>
      <div className="rounded-xl border border-line divide-y divide-line">
        {(list.data?.items || []).map((c) => (
          <div key={c.id} className="flex gap-3 px-4 py-3 text-sm" data-admin-comment={c.id}>
            <div className="flex-1 min-w-0">
              <div className="text-xs text-fg2">{c.author.name} · {timeAgo(c.created_at)} · on <Link to={`/watch?v=${c.video.id}`} className="text-accent">{c.video.title}</Link>{c.parent_id ? ' · reply' : ''}{c.hidden && <span className="ml-2 text-red-500">hidden</span>}</div>
              <p className={`whitespace-pre-wrap break-words mt-0.5 ${c.hidden ? 'text-fg2 line-through' : ''}`}>{c.text}</p>
            </div>
            <div className="flex gap-1 items-start">
              <Button variant="tonal" onClick={() => act(c, c.hidden ? 'restore' : 'hide')}>{c.hidden ? 'Restore' : 'Hide'}</Button>
              <IconButton icon="trash" label="Delete" size={36} iconSize={20} onClick={() => act(c, 'delete')} />
            </div>
          </div>
        ))}
        {list.data && !list.data.items.length && <p className="text-center text-fg2 py-12">No comments match.</p>}
      </div>
      <Pager list={list} />
    </div>
  );
}

// ---------------------------------------------------------------- roles

const AUDIT_TEXT = { role_grant: 'gave a role to', role_remove: 'removed the role of', age_restrict: 'age-restricted', age_clear: 'cleared the age restriction on', age_keep: 'kept the age restriction on',
  age_ok: 'reviewed (no restriction)', video_remove: 'took down', video_restore: 'restored', video_delete: 'deleted', comment_hide: 'hid a comment by', comment_restore: 'restored a comment by',
  comment_delete: 'deleted a comment by', channel_suspend: 'suspended', channel_reinstate: 'reinstated', settings: 'changed', job_scan: 'started', job_enhance: 'started', job_subtitles: 'ran', job_storyboard: 'started' };

function Roles() {
  const { notify, me } = useApp();
  const staff = useFetch('/admin/roles');
  const [kind, setKind] = useState('roles');
  const audit = usePagedList('/admin/audit', `kind=${kind}`);
  const [q, setQ] = useState('');
  const dq = useDebounced(q);
  const found = useFetch(dq.trim() ? `/admin/users?q=${encodeURIComponent(dq.trim())}&limit=8` : null);
  const setRole = async (u, role) => {
    if (u.id === me.user.id && !role && !confirm('Remove your own role? You’ll lose access to the admin panel.')) return;
    try { await api.put(`/admin/roles/${u.id}`, { role }); notify(role ? `${u.name} is now ${role === 'admin' ? 'an admin' : 'a moderator'}` : `Removed ${u.name}’s role`); staff.reload(); found.reload(); audit.reload(); } catch (e) { notify(e.message); }
  };
  const RolePicker = ({ u }) => (u.role === 'owner'
    ? <span className="text-xs text-fg2" title="Admins in Mirai Account are always Tsunami admins">Server owner</span>
    : <select aria-label={`Role for ${u.name}`} value={u.role || ''} onChange={(e) => setRole(u, e.target.value || null)} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm [&>option]:bg-menu">
      <option value="">No role</option><option value="moderator">Moderator</option><option value="admin">Admin</option>
    </select>);
  const Person = ({ u }) => (
    <div className="flex items-center gap-3 px-4 py-2.5 text-sm" data-person={u.email || u.id}>
      <Avatar src={u.picture} name={u.name} size={32} />
      <div className="flex-1 min-w-0"><div className="font-medium flex items-center gap-1.5">{u.name}<RoleChip role={u.role} /></div><div className="text-xs text-fg2 truncate">{u.email}{u.handle ? ` · @${u.handle}` : ''}</div></div>
      <RolePicker u={u} />
    </div>
  );
  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-medium">Roles</h1>
        <p className="text-sm text-fg2 mt-1"><b>Moderators</b> handle reports and the 18+ queue, take down and restore videos, hide comments and suspend channels. <b>Admins</b> can do everything, including settings and roles. Server owners are admins in Mirai Account and can’t be changed here.</p>
      </div>
      <section>
        <h2 className="font-medium mb-2">Add someone</h2>
        <SearchBox value={q} onChange={setQ} placeholder="Search people by name or email" />
        {found.data && <div className="rounded-xl border border-line divide-y divide-line mt-2">{found.data.items.map((u) => <Person key={u.id} u={u} />)}{!found.data.items.length && <p className="text-sm text-fg2 p-4">Nobody matches. People appear here after they sign in to Tsunami once.</p>}</div>}
      </section>
      <section>
        <h2 className="font-medium mb-2">People with a role</h2>
        <div className="rounded-xl border border-line divide-y divide-line">{(staff.data || []).map((u) => <Person key={u.id} u={u} />)}</div>
      </section>
      <section>
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-medium">Activity</h2>
          <Select label="Show" value={kind} onChange={setKind} options={[{ value: 'roles', label: 'Role changes' }, { value: '', label: 'Everything' }]} className="w-44" />
        </div>
        <div className="rounded-xl border border-line divide-y divide-line" data-audit>
          {(audit.data?.items || []).map((a) => (
            <div key={a.id} className="px-4 py-2.5 text-sm" data-audit-row={a.action}>
              <b>{a.actor_name}</b> {AUDIT_TEXT[a.action] || a.action} <b>{a.target_name || a.target_id}</b>{a.detail && <span className="text-fg2"> · {a.detail}</span>}
              <div className="text-xs text-fg2">{fullDate(a.at)} · {new Date(a.at).toLocaleTimeString()}</div>
            </div>
          ))}
          {audit.data && !audit.data.items.length && <p className="text-sm text-fg2 p-4">Nothing yet.</p>}
        </div>
        <Pager list={audit} />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- settings

function Settings() {
  const { notify } = useApp();
  const { data, reload } = useFetch('/admin/settings');
  const [f, setF] = useState(null);
  useEffect(() => { if (data && !f) setF(data.settings); }, [data, f]);
  if (!data || !f) return <Spinner />;
  const set = (k) => (x) => setF((s) => ({ ...s, [k]: x }));
  const save = async () => { try { setF((await api.patch('/admin/settings', f)).settings); notify('Settings saved'); reload(); } catch (e) { notify(e.message); } };
  const job = async (name, body) => { try { notify((await api.post(`/admin/jobs/${name}`, body)).message); reload(); } catch (e) { notify(e.message); } };
  const Toggle = ({ k, label, hint }) => (
    <label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={!!f[k]} onChange={(e) => set(k)(e.target.checked)} className="w-4 h-4 mt-0.5 accent-accent" />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-xs text-fg2">{hint}</span>}</span></label>
  );
  const Pct = ({ k, label }) => <Field label={label} type="number" min={1} max={100} value={Math.round(f[k] * 100)} onChange={(x) => set(k)(Math.min(100, Math.max(1, Number(x) || 1)) / 100)} />;
  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center justify-between"><h1 className="text-2xl font-medium">Settings</h1><Button variant="accent" onClick={save}>Save</Button></div>
      <section className="rounded-xl border border-line p-5 space-y-4" data-settings="nsfw">
        <h2 className="font-medium">18+ detection</h2>
        <p className="text-xs text-fg2">After a video is published, about one frame every 5 seconds (up to 60) and the thumbnail are checked on this server with {data.model.name} ({data.model.licence} licence{data.model.backend ? `, ${data.model.backend}` : ''}). Nothing is sent anywhere. A frame’s score is how likely it shows sexual content.</p>
        <Toggle k="nsfw_enabled" label="Check new uploads" />
        <Toggle k="nsfw_backfill" label="Check older videos in the background when the server starts" />
        <div className="grid sm:grid-cols-3 gap-3">
          <Pct k="nsfw_auto" label="Clearly explicit at (%)" />
          <Field label="…in this many frames" type="number" min={1} max={60} value={f.nsfw_auto_frames} onChange={(x) => set('nsfw_auto_frames')(Number(x) || 1)} />
          <Pct k="nsfw_review" label="Send for review at (%)" />
        </div>
        <p className="text-xs text-fg2">Clearly explicit videos are age-restricted automatically and the creator is told why. Videos over the review score go to the <Link to="/admin/age" className="text-accent">18+ review</Link> queue. A moderator’s decision is never changed by a later check.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="tonal" onClick={() => job('scan', {})}>Check videos not checked yet</Button>
          <Button variant="tonal" onClick={() => confirm('Check every video again with the current settings?') && job('scan', { all: true })}>Check all videos again</Button>
          <span className="text-xs text-fg2 self-center">{data.scan.waiting ? `${data.scan.waiting} waiting` : 'Nothing waiting'}</span>
        </div>
      </section>
      <section className="rounded-xl border border-line p-5 space-y-4" data-settings="enhanced">
        <h2 className="font-medium">Enhanced bitrate</h2>
        <p className="text-xs text-fg2">An extra copy of 1080p, 1440p and 4K videos at about twice the usual bitrate, made from the original upload. Viewers pick it in the quality menu (“1080p Enhanced bitrate”); automatic quality never uses it.</p>
        <Toggle k="enhanced_enabled" label="Make and offer Enhanced bitrate copies" />
        <Toggle k="enhanced_signed_in" label="Only for signed-in viewers" />
        <p className="text-sm">Storage used: <b data-enhanced-bytes>{bytes(data.enhanced.bytes)}</b> for {data.enhanced.videos} video{data.enhanced.videos === 1 ? '' : 's'}.{data.queue.enhance_waiting ? ` ${data.queue.enhance_waiting} waiting to be made.` : ''}</p>
        <Button variant="tonal" onClick={() => job('enhance', {})}>Add enhanced bitrate to existing videos</Button>
      </section>
      <section className="rounded-xl border border-line p-5 space-y-3">
        <h2 className="font-medium">Embedded subtitles</h2>
        <p className="text-xs text-fg2">New uploads get the text subtitles inside their file (SRT, ASS, MP4 text, WebVTT) as captions. Older videos whose original upload is kept can be checked again.</p>
        <Button variant="tonal" onClick={() => job('subtitles', {})}>Check existing videos for subtitles</Button>
      </section>
      <section className="rounded-xl border border-line p-5 space-y-3">
        <h2 className="font-medium">Seek-bar previews</h2>
        <p className="text-xs text-fg2">New videos get small preview frames (one every 5 seconds) shown when viewers hover or drag along the seek bar. Older videos can get them too; they’re made from the stored video, one at a time in the background.</p>
        <Button variant="tonal" onClick={() => job('storyboard', {})}>Make seek-bar previews for existing videos</Button>
      </section>
    </div>
  );
}

export default function Admin() {
  const { section = '' } = useParams();
  const { me } = useApp();
  const counts = useFetch(me.user?.is_staff ? '/admin/counts' : null, [section]);
  if (me.loading) return null;
  if (!me.user) return <Empty icon="shield" title="Admin panel"><a href={loginUrl()} className="text-accent">Sign in</a> with an admin or moderator account.</Empty>;
  if (!me.user.is_staff) return <Empty icon="shield" title="Admins only">Your account isn't a Tsunami admin or moderator.</Empty>;
  const admin = isAdminRole(me.user.role);
  const nav = NAV.filter((n) => admin || n[3] === 'moderator');
  // Moderators start at the reports queue; sections they can't use aren't shown (the server refuses them anyway).
  const shown = nav.some((n) => n[0] === section) ? section : nav[0][0];
  const badge = (k) => (k === 'reports' ? counts.data?.open_reports : k === 'age' ? counts.data?.age_reviews : 0);
  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      <aside className="hidden md:flex flex-col w-[240px] shrink-0 border-r border-line py-6">
        <div className="flex items-center gap-3 px-6 pb-6"><Icon name="shield" size={32} className="text-accent" /><div><div className="font-medium">{admin ? 'Admin panel' : 'Moderation'}</div><div className="text-xs text-fg2">Tsunami · {ROLE_LABEL[me.user.role]}</div></div></div>
        {nav.map(([k, l, icon]) => (
          <NavLink key={k} to={`/admin${k ? `/${k}` : ''}`} end
            className={() => `flex items-center gap-6 h-12 px-6 text-[15px] ${shown === k ? 'bg-chip text-accent border-l-4 border-accent pl-5' : 'hover:bg-hover'}`}>
            <Icon name={icon} /><span className="flex-1">{l}</span>
            {badge(k) > 0 && <span className="rounded-full bg-red-500 text-white text-xs px-1.5 min-w-5 text-center">{badge(k)}</span>}
          </NavLink>
        ))}
      </aside>
      <div className="flex-1 min-w-0 p-4 sm:p-8">
        <div className="md:hidden flex gap-2 mb-6 overflow-x-auto no-scrollbar">
          {nav.map(([k, l]) => <NavLink key={k} to={`/admin${k ? `/${k}` : ''}`} end className={() => `h-9 px-4 rounded-full text-sm font-medium grid place-items-center whitespace-nowrap ${shown === k ? 'bg-fg text-bg' : 'bg-chip'}`}>{l}</NavLink>)}
        </div>
        {shown === '' && <Overview />}
        {shown === 'channels' && <Channels />}
        {shown === 'videos' && <Videos />}
        {shown === 'reports' && <Reports />}
        {shown === 'age' && <AgeReviews />}
        {shown === 'comments' && <Comments />}
        {shown === 'live' && <Live />}
        {shown === 'users' && <Users />}
        {shown === 'roles' && <Roles />}
        {shown === 'settings' && <Settings />}
      </div>
    </div>
  );
}
