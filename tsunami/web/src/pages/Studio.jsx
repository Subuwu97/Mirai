import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { Avatar, Button, Field, Modal, Select, Spinner, IconButton } from '../components/ui.jsx';
import Icon from '../components/Icons.jsx';
import { api, loginUrl, uploadWithProgress } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { compact, fullDate, duration, timeAgo } from '../lib/format.js';
import Subtitles from '../components/Subtitles.jsx';
import Memberships from './StudioMemberships.jsx';
import { chaptersFromDescription, validChapters, parseTime } from '../../../../shared/chapters.js';

const NAV = [['', 'Dashboard', 'dashboard'], ['content', 'Content', 'content'], ['memberships', 'Memberships', 'star'], ['customize', 'Customization', 'brush'], ['live', 'Go live', 'live']];

function Stat({ label, value }) {
  return <div className="rounded-xl border border-line p-5"><div className="text-sm text-fg2">{label}</div><div className="text-3xl font-medium mt-1">{value}</div></div>;
}

function Dashboard() {
  const { setUploadOpen } = useApp();
  const o = useFetch('/studio/overview');
  const vids = useFetch('/studio/videos');
  if (!o.data) return <Spinner />;
  const top = [...(vids.data || [])].filter((v) => v.status === 'ready').sort((a, b) => b.views - a.views).slice(0, 5);
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-medium">Channel dashboard</h1>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat label="Subscribers" value={compact(o.data.subscribers)} />
        <Stat label="Views" value={compact(o.data.views)} />
        <Stat label="Likes" value={compact(o.data.likes)} />
        <Stat label="Videos" value={o.data.videos} />
      </div>
      <div className="grid lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-line p-6 flex flex-col items-center justify-center text-center gap-3 min-h-[260px]">
          <Icon name="upload" size={72} className="text-fg2" />
          <p className="text-sm text-fg2 max-w-xs">Want to see metrics on your recent video? Upload and publish a video to get started.</p>
          <Button variant="accent" onClick={() => setUploadOpen(true)}>Upload videos</Button>
        </div>
        <div className="rounded-xl border border-line p-6">
          <h2 className="font-medium mb-4">Top videos</h2>
          {top.map((v) => (
            <Link key={v.id} to={`/watch?v=${v.id}`} className="flex items-center gap-3 py-2">
              <img src={v.thumb} alt="" className="w-24 aspect-video object-cover rounded bg-chip" />
              <span className="flex-1 text-sm line-clamp-2">{v.title}</span>
              <span className="text-sm text-fg2">{compact(v.views)} views</span>
            </Link>
          ))}
          {!top.length && <p className="text-sm text-fg2">No published videos yet.</p>}
        </div>
      </div>
    </div>
  );
}

/** Songs in the video ("Music" in the description): from the file's tags, or typed in. */
function MusicEditor({ music, onChange, videoId, canRecognize, ready }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const set = (i, k, x) => onChange(music.map((m, j) => (j === i ? { ...m, [k]: x } : m)));
  const recognize = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/videos/${videoId}/recognize-music`);
      const found = r.music.filter((m) => m.source === 'recognized').length;
      // Keep what's typed here; add newly recognized songs that aren't listed yet.
      const key = (m) => `${m.title}|${m.artist}`.toLowerCase();
      const have = new Set(music.map(key));
      onChange([...music.filter((m) => m.title), ...r.music.filter((m) => m.source === 'recognized' && !have.has(key(m))).map((m) => ({ title: m.title, artist: m.artist, album: m.album, year: m.year }))]);
      notify(found ? `Found ${found} song${found === 1 ? '' : 's'}` : 'No music recognized in this video');
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  };
  return (
    <div>
      <h4 className="font-medium flex items-center gap-2"><Icon name="music" size={20} />Music in this video</h4>
      <p className="text-xs text-fg2 mb-3">Shown in the description with the artist and album. Music uploads fill this in from their tags{canRecognize ? ', and songs in other videos are identified automatically after processing' : ''}.</p>
      <div className="space-y-2">
        {music.map((m, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_1fr_70px_auto] gap-2 items-center">
            <input value={m.title} onChange={(e) => set(i, 'title', e.target.value)} placeholder="Song" maxLength={200} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent min-w-0" />
            <input value={m.artist} onChange={(e) => set(i, 'artist', e.target.value)} placeholder="Artist" maxLength={200} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent min-w-0" />
            <input value={m.album} onChange={(e) => set(i, 'album', e.target.value)} placeholder="Album" maxLength={200} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent min-w-0" />
            <input value={m.year} onChange={(e) => set(i, 'year', e.target.value.replace(/\D/g, ''))} placeholder="Year" maxLength={4} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent min-w-0" />
            <IconButton icon="close" label="Remove song" size={32} iconSize={18} onClick={() => onChange(music.filter((_, j) => j !== i))} />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 -ml-3 mt-1">
        <Button variant="text" onClick={() => onChange([...music, { title: '', artist: '', album: '', year: '' }])}><Icon name="add" size={20} />Add song</Button>
        {canRecognize && <Button variant="text" disabled={busy || !ready} onClick={recognize}><Icon name="music" size={20} />{busy ? 'Listening…' : 'Recognize music'}</Button>}
      </div>
    </div>
  );
}

/**
 * Chapters: found in the description (YouTube's rules: 0:00 first, at least 3, each 10 seconds or longer), or set here.
 * value: null = from the description, or [{ time: '1:23', title }] being edited.
 */
function ChaptersEditor({ value, onChange, description, duration }) {
  const fromDesc = chaptersFromDescription(description, duration);
  const parsed = value && value.map((c) => ({ start: parseTime(c.time), title: c.title }));
  const ok = parsed && !parsed.some((c) => Number.isNaN(c.start)) && validChapters(parsed, duration);
  const set = (i, k, x) => onChange(value.map((c, j) => (j === i ? { ...c, [k]: x } : c)));
  const asRows = (list) => list.map((c) => ({ time: fmtTime(c.start), title: c.title }));
  return (
    <div data-chapters-editor>
      <h4 className="font-medium flex items-center gap-2"><Icon name="menu" size={20} />Chapters</h4>
      {!value ? (
        <>
          <p className="text-xs text-fg2 mb-2">Add timestamps to the description to split the video into chapters, for example “0:00 Intro”. The first must be 0:00, you need at least 3, and each must be at least 10 seconds long.</p>
          {fromDesc
            ? <ol className="text-sm space-y-0.5 mb-1">{fromDesc.map((c) => <li key={c.start}><span className="tabular-nums text-accent mr-2">{fmtTime(c.start)}</span>{c.title}</li>)}</ol>
            : <p className="text-sm text-fg2">No chapters in the description.</p>}
          <Button variant="text" className="-ml-3" onClick={() => onChange(asRows(fromDesc || [{ start: 0, title: 'Intro' }, { start: Math.min(30, Math.floor(duration / 3)), title: '' }, { start: Math.min(60, Math.floor((2 * duration) / 3)), title: '' }]))}><Icon name="edit" size={20} />Edit chapters here</Button>
        </>
      ) : (
        <>
          <p className="text-xs text-fg2 mb-2">These replace any chapters in the description.</p>
          <div className="space-y-2">
            {value.map((c, i) => (
              <div key={i} className="grid grid-cols-[80px_1fr_auto] gap-2 items-center">
                <input value={c.time} onChange={(e) => set(i, 'time', e.target.value)} placeholder="0:00" aria-label={`Chapter ${i + 1} start`} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent tabular-nums" />
                <input value={c.title} onChange={(e) => set(i, 'title', e.target.value)} placeholder="Chapter title" maxLength={100} aria-label={`Chapter ${i + 1} title`} className="h-9 rounded-lg border border-line bg-transparent px-2 text-sm outline-none focus:border-accent min-w-0" />
                <IconButton icon="close" label="Remove chapter" size={32} iconSize={18} onClick={() => onChange(value.filter((_, j) => j !== i))} />
              </div>
            ))}
          </div>
          {!ok && <p className="text-xs text-red-500 mt-2" data-chapters-error>Chapters need to start at 0:00, have at least 3 with a title each, go in order, and be at least 10 seconds long.</p>}
          <div className="flex flex-wrap gap-2 -ml-3 mt-1">
            <Button variant="text" onClick={() => onChange([...value, { time: '', title: '' }])}><Icon name="add" size={20} />Add chapter</Button>
            <Button variant="text" onClick={() => onChange(null)}>Use the description instead</Button>
          </div>
        </>
      )}
    </div>
  );
}
const fmtTime = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : `${Math.floor(s / 60)}`) + `:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const AGE_BY = { auto: 'the automatic check', moderator: 'a moderator', creator: 'you' };

/**
 * 18+ restriction: creators can mark their own video 18+, and remove only a mark they set. A restriction from the
 * automatic check or a moderator stays until a moderator reviews it; the creator can ask for that review here.
 */
function AgeSection({ v, value, onChange, onUpdated }) {
  const { notify } = useApp();
  const a = v.age || {};
  const locked = a.restricted && a.source !== 'creator';
  const ask = async () => {
    const note = prompt('Tell the moderators why this video is suitable for everyone (optional):', '');
    if (note === null) return;
    try { onUpdated(await api.post(`/videos/${v.id}/age-review`, { note })); notify('Review requested. You’ll get a notification with the decision.'); } catch (e) { notify(e.message); }
  };
  return (
    <div className="rounded-lg border border-line p-3 text-sm space-y-2" data-age-section>
      <label className={`flex items-center gap-3 ${locked ? 'opacity-70' : ''}`}>
        <input type="checkbox" checked={locked || value} disabled={locked} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 accent-accent" />
        <span><b>Age-restricted (18+)</b><span className="block text-xs text-fg2">Only signed-in viewers aged 18 or over can watch it. It’s left out of Home, Shorts, search and recommendations for everyone else.</span></span>
      </label>
      {a.restricted && a.source !== 'creator' && (
        <div className="rounded-lg bg-red-500/10 text-red-700 dark:text-red-300 p-3 space-y-2">
          <p>Restricted by {AGE_BY[a.source] || 'a moderator'}{a.at ? ` ${timeAgo(a.at)}` : ''}. {a.note}</p>
          {a.review === 'appeal'
            ? <p className="text-fg2">You asked for a review{a.review_note ? `: “${a.review_note}”` : ''}. A moderator will look at it.</p>
            : <Button variant="tonal" onClick={ask}>Ask for a review</Button>}
        </div>
      )}
      {!a.restricted && a.source === 'moderator' && <p className="text-xs text-fg2">A moderator reviewed this video{a.note ? `: ${a.note}` : ''}.</p>}
    </div>
  );
}

function EditVideo({ v, onClose, onSaved, categories }) {
  const { notify, cfg } = useApp();
  const tiers = useFetch('/studio/memberships');
  const [f, setF] = useState({ title: v.title, description: v.description, category: v.category, visibility: v.visibility, is_short: v.is_short,
    members_tier: v.members_tier || 1, chapters: v.custom_chapters ? v.custom_chapters.map((c) => ({ time: fmtTime(c.start), title: c.title })) : null, age_restricted: !!v.age?.restricted && v.age?.source === 'creator', music: (v.music || []).map((m) => ({ title: m.title, artist: m.artist, album: m.album, year: m.year })) });
  const [thumb, setThumb] = useState(v.thumb);
  const ref = useRef(null);
  const set = (k) => (x) => setF((s) => ({ ...s, [k]: x }));
  const save = async () => {
    // A restriction from the check or a moderator isn't the creator's to change, so only send their own choice.
    const body = { ...f };
    if (v.age?.restricted && v.age.source !== 'creator') delete body.age_restricted;
    body.chapters = f.chapters && f.chapters.filter((c) => c.time || c.title).map((c) => ({ start: parseTime(c.time), title: c.title }));
    if (!f.chapters && !v.custom_chapters) delete body.chapters; // unchanged: still from the description
    try { onSaved(await api.patch(`/videos/${v.id}`, body)); onClose(); } catch (e) { notify(e.message); }
  };
  const activeTiers = (tiers.data?.tiers || []).filter((t) => t.active);
  const upThumb = async (file) => { const fd = new FormData(); fd.append('image', file); const r = await uploadWithProgress(`/videos/${v.id}/thumbnail`, fd); setThumb(r.thumb); };
  return (
    <Modal open onClose={onClose} title="Video details" width={860} footer={<><Button variant="tonal" onClick={onClose}>Cancel</Button><Button variant="accent" onClick={save}>Save</Button></>}>
      <div className="flex flex-col md:flex-row gap-6">
        <div className="flex-1 space-y-4">
          <Field label="Title" value={f.title} onChange={set('title')} max={100} />
          <Field label="Description" multiline rows={7} value={f.description} onChange={set('description')} max={5000} />
          {v.status === 'removed' && <p className="rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-sm p-3 flex gap-2"><Icon name="block" size={20} />Removed by an admin: {v.removed_reason}. Viewers can't watch it.</p>}
          <div className="grid sm:grid-cols-3 gap-3">
            <Select label="Visibility" value={f.visibility} onChange={set('visibility')} options={[{ value: 'public', label: 'Public' }, { value: 'unlisted', label: 'Unlisted' }, { value: 'private', label: 'Private' },
              ...(activeTiers.length || v.visibility === 'members' ? [{ value: 'members', label: 'Members only' }] : [])]} />
            <Select label="Category" value={f.category} onChange={set('category')} options={categories} />
            <Select label="Format" value={f.is_short ? 'short' : 'video'} onChange={(x) => set('is_short')(x === 'short')} options={[{ value: 'video', label: 'Regular video' }, { value: 'short', label: 'Short' }]} />
          </div>
          {f.visibility === 'members' && (
            <Select label="Who can watch" value={String(f.members_tier)} onChange={(x) => set('members_tier')(Number(x))}
              options={activeTiers.map((t) => ({ value: String(t.position), label: t.position === 1 ? `All members (${t.name} and up)` : `${t.name} and higher levels` }))} />
          )}
          {!activeTiers.length && tiers.data && <p className="text-xs text-fg2 -mt-2">Want members-only videos? <Link to="/studio/memberships" className="text-accent">Set up memberships</Link>.</p>}
          <ChaptersEditor value={f.chapters} onChange={set('chapters')} description={f.description} duration={v.duration} />
          <AgeSection v={v} value={f.age_restricted} onChange={set('age_restricted')} onUpdated={onSaved} />
          <MusicEditor music={f.music} onChange={set('music')} videoId={v.id} canRecognize={!!cfg.musicRecognition} ready={v.status === 'ready'} />
          <Subtitles videoId={v.id} pictureSubs={v.picture_subs} canRecheck={v.has_original} />
        </div>
        <div className="md:w-[280px] space-y-3">
          <div className="aspect-video rounded-lg overflow-hidden bg-chip">{thumb && <img src={thumb} alt="" className="w-full h-full object-cover" />}</div>
          <Button variant="tonal" onClick={() => ref.current.click()}><Icon name="image" size={20} />Change thumbnail</Button>
          <input ref={ref} type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && upThumb(e.target.files[0])} />
          <div className="text-xs text-fg2">Link: <Link to={`/watch?v=${v.id}`} className="text-accent break-all">/watch?v={v.id}</Link></div>
        </div>
      </div>
    </Modal>
  );
}

function Content() {
  const { cfg, notify, setUploadOpen, uploadOpen } = useApp();
  const [params, setParams] = useSearchParams();
  const { data, setData, reload } = useFetch('/studio/videos');
  const [tab, setTab] = useState('videos');
  const editId = params.get('edit');
  const editing = data?.find((v) => v.id === editId);

  useEffect(() => { if (!uploadOpen) reload(); }, [uploadOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!data?.some((v) => v.status === 'processing')) return;
    const t = setTimeout(reload, 3000);
    return () => clearTimeout(t);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const del = async (v) => {
    if (!confirm(`Permanently delete "${v.title}"? This can't be undone.`)) return;
    await api.del(`/videos/${v.id}`);
    setData((xs) => xs.filter((x) => x.id !== v.id));
    notify('Video deleted');
  };
  const rows = (data || []).filter((v) => (tab === 'shorts' ? v.is_short : tab === 'live' ? v.was_live : !v.is_short && !v.was_live));

  return (
    <div>
      <div className="flex items-center justify-between mb-4"><h1 className="text-2xl font-medium">Channel content</h1><Button variant="accent" onClick={() => setUploadOpen(true)}><Icon name="upload" size={20} />Upload</Button></div>
      <div className="flex gap-6 border-b border-line mb-2">
        {[['videos', 'Videos'], ['shorts', 'Shorts'], ['live', 'Live']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`h-12 border-b-2 font-medium ${tab === k ? 'border-accent text-accent' : 'border-transparent text-fg2'}`}>{l}</button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[860px]">
          <thead className="text-left text-fg2 text-xs border-b border-line">
            <tr><th className="py-3 font-medium">Video</th><th className="font-medium">Visibility</th><th className="font-medium">Date</th><th className="font-medium text-right">Views</th><th className="font-medium text-right">Comments</th><th className="font-medium text-right pr-2">Likes</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id} className="border-b border-line hover:bg-hover group">
                <td className="py-3 pr-4">
                  <div className="flex gap-4 items-center">
                    <div className="relative w-[120px] aspect-video rounded overflow-hidden bg-chip shrink-0">
                      {v.thumb && <img src={v.thumb} alt="" className="w-full h-full object-cover" />}
                      {v.duration > 0 && <span className="absolute right-1 bottom-1 bg-black/80 text-white text-[10px] px-1 rounded">{duration(v.duration)}</span>}
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium line-clamp-1">{v.title}</div>
                      <div className="text-xs text-fg2 line-clamp-1">{v.description || 'Add description'}</div>
                      {v.status === 'processing' && <div className="text-xs text-accent mt-1">Processing {Math.round(v.progress)}%</div>}
                      {v.status === 'failed' && <div className="text-xs text-red-500 mt-1" title={v.error}>Processing failed</div>}
                      {v.status === 'removed' && <div className="text-xs text-red-500 mt-1" title={v.removed_reason}>Removed by an admin</div>}
                      {v.age?.restricted && <div className="text-xs text-red-500 mt-1" title={v.age.note || ''}>Age-restricted (18+){v.age.source !== 'creator' ? ` by ${AGE_BY[v.age.source] || 'a moderator'}` : ''}{v.age.review === 'appeal' ? ' · review requested' : ''}</div>}
                      <div className="flex gap-2 mt-1 text-[11px] text-fg2">
                        {v.subtitles?.length > 0 && <span className="inline-flex items-center gap-0.5"><Icon name="cc" size={14} />{v.subtitles.length}</span>}
                        {v.enhanced?.length > 0 && <span title="Has an Enhanced bitrate copy">{v.enhanced[v.enhanced.length - 1]}p Enhanced</span>}
                        {v.music?.length > 0 && <span className="inline-flex items-center gap-0.5"><Icon name="music" size={14} />{v.music[0].artist || v.music[0].title}</span>}
                      </div>
                    </div>
                  </div>
                </td>
                <td><span className="inline-flex items-center gap-1.5"><Icon name={{ public: 'eye', unlisted: 'link', members: 'star' }[v.visibility] || 'lock'} size={18} />{v.visibility === 'members' ? 'Members' : v.visibility[0].toUpperCase() + v.visibility.slice(1)}</span></td>
                <td className="text-fg2">{fullDate(v.published_at || v.created_at)}<div className="text-xs">{v.status === 'ready' ? 'Published' : 'Uploaded'}</div></td>
                <td className="text-right">{v.views.toLocaleString()}</td>
                <td className="text-right">{v.comment_count.toLocaleString()}</td>
                <td className="text-right pr-2">{v.likes.toLocaleString()}</td>
                <td><div className="flex justify-end">
                  <IconButton icon="edit" label="Details" size={36} iconSize={20} onClick={() => setParams({ edit: v.id })} />
                  <Link to={`/watch?v=${v.id}`} className="inline-grid w-9 h-9 place-items-center rounded-full hover:bg-hover" title="View on Tsunami"><Icon name="play" size={20} /></Link>
                  <IconButton icon="trash" label="Delete" size={36} iconSize={20} onClick={() => del(v)} />
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !rows.length && <p className="text-center text-fg2 py-16">No content available</p>}
      </div>
      {editing && <EditVideo v={editing} categories={cfg.categories || []} onClose={() => setParams({})} onSaved={(u) => setData((xs) => xs.map((x) => (x.id === u.id ? { ...x, ...u } : x)))} />}
    </div>
  );
}

function Customize() {
  const { refreshMe, notify, cfg, me } = useApp();
  const { data, reload } = useFetch('/studio/overview');
  const [f, setF] = useState(null);
  const [err, setErr] = useState('');
  const av = useRef(null);
  const bn = useRef(null);
  useEffect(() => { if (data) setF({ name: data.channel.name, handle: data.channel.handle, description: data.channel.description }); }, [data]);
  if (!data || !f) return <Spinner />;
  const c = data.channel;
  const save = async () => {
    try { await api.patch('/channel', f); setErr(''); notify('Channel updated'); refreshMe(); reload(); } catch (e) { setErr(e.message); }
  };
  const img = async (kind, file, remove) => {
    const fd = new FormData();
    if (remove) fd.append('remove', '1'); else fd.append('image', file);
    await uploadWithProgress(`/channel/${kind}`, fd);
    reload(); refreshMe();
  };
  return (
    <div className="max-w-3xl space-y-8">
      <div className="flex items-center justify-between"><h1 className="text-2xl font-medium">Channel customization</h1>
        <div className="flex gap-2"><Link to={`/@${c.handle}`}><Button variant="text">View channel</Button></Link><Button variant="accent" onClick={save}>Publish</Button></div></div>
      <section>
        <h2 className="font-medium">Banner image</h2>
        <p className="text-sm text-fg2 mb-3">Appears across the top of your channel. Use at least 2048 × 1152 px.</p>
        <div className="flex gap-6 items-center">
          <div className="w-72 aspect-[6.2/1] rounded-lg bg-chip overflow-hidden">{c.banner && <img src={c.banner} alt="" className="w-full h-full object-cover" />}</div>
          <Button variant="text" onClick={() => bn.current.click()}>{c.banner ? 'Change' : 'Upload'}</Button>
          {c.banner && <Button variant="text" onClick={() => img('banner', null, true)}>Remove</Button>}
          <input ref={bn} type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && img('banner', e.target.files[0])} />
        </div>
      </section>
      <section>
        <h2 className="font-medium">Picture</h2>
        <p className="text-sm text-fg2 mb-3">By default your channel uses your Mirai Account photo. <a href={`${cfg.accountsUrl}/myaccount/personal-info`} className="text-accent">Change it there</a> to update every app, or upload one just for Tsunami.</p>
        <div className="flex gap-6 items-center">
          <Avatar src={c.avatar} name={c.name} size={96} />
          <Button variant="text" onClick={() => av.current.click()}>Upload</Button>
          {c.custom_avatar && <Button variant="text" onClick={() => img('avatar', null, true)}>{me.channel?.is_primary === false ? 'Remove' : 'Use account photo'}</Button>}
          <input ref={av} type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && img('avatar', e.target.files[0])} />
        </div>
      </section>
      <section className="space-y-4">
        <h2 className="font-medium">Basic info</h2>
        <Field label="Name" value={f.name} onChange={(name) => setF((x) => ({ ...x, name }))} max={60} />
        <Field label="Handle" value={f.handle} onChange={(handle) => setF((x) => ({ ...x, handle }))} max={30} />
        <p className="text-xs text-fg2 -mt-2">{location.origin}/@{f.handle}</p>
        <Field label="Description" multiline rows={5} value={f.description} onChange={(description) => setF((x) => ({ ...x, description }))} max={1000} />
        {err && <p className="text-sm text-red-500">{err}</p>}
      </section>
    </div>
  );
}

function GoLive() {
  const { cfg, notify } = useApp();
  const { data, setData, reload } = useFetch('/studio/live');
  const [show, setShow] = useState(false);
  const [f, setF] = useState(null);
  useEffect(() => { if (data && !f) setF({ title: data.title, description: data.description, category: data.category }); }, [data, f]);
  useEffect(() => { const t = setInterval(reload, 5000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data || !f) return <Spinner />;
  if (!data.enabled) return <p className="text-fg2">Live streaming is turned off on this server (LIVE_ENABLED=false).</p>;
  const copy = (t, what) => { navigator.clipboard?.writeText(t); notify(`${what} copied`); };
  const save = async () => { await api.patch('/studio/live', f); notify('Stream details saved'); };
  const resetKey = async () => { if (!confirm('Reset your stream key? You will need to paste the new key into OBS.')) return; const r = await api.post('/studio/live/reset-key'); setData((d) => ({ ...d, stream_key: r.stream_key })); notify('Stream key reset'); };
  const cur = data.current;
  return (
    <div className="space-y-6 max-w-5xl">
      <h1 className="text-2xl font-medium">Go live</h1>
      <div className="grid lg:grid-cols-[1fr_380px] gap-6">
        <div className="rounded-xl overflow-hidden bg-black aspect-video grid place-items-center text-white text-center relative">
          {cur ? (
            <>
              {cur.thumb && <img src={cur.thumb} alt="" className="absolute inset-0 w-full h-full object-cover opacity-60" />}
              <div className="relative">
                <span className="inline-flex items-center gap-2 bg-live px-3 py-1 rounded text-sm font-medium"><span className="w-2 h-2 rounded-full bg-white live-dot" />LIVE</span>
                <p className="mt-3 text-lg">{compact(cur.viewers)} watching · started {timeAgo(cur.started_at)}</p>
                <Link to={`/live/${cur.id}`} className="inline-block mt-4"><Button variant="accent">Open watch page</Button></Link>
              </div>
            </>
          ) : (
            <div className="px-6">
              <Icon name="live" size={56} className="mx-auto text-white/50" />
              <p className="mt-3 text-lg">Connect streaming software to go live</p>
              <p className="text-sm text-white/60 mt-1">Viewers will be able to find your stream once you go live. Stream ends when your encoder disconnects; a recording is saved to your channel.</p>
            </div>
          )}
        </div>
        <div className="rounded-xl border border-line p-5 space-y-4">
          <h2 className="font-medium">Stream settings</h2>
          <div>
            <div className="text-xs text-fg2 mb-1">Server URL</div>
            <div className="flex items-center gap-2"><code className="flex-1 bg-chip rounded px-3 py-2 text-xs break-all">{data.rtmp_url}</code><IconButton icon="copy" label="Copy" size={36} iconSize={18} onClick={() => copy(data.rtmp_url, 'Server URL')} /></div>
          </div>
          <div>
            <div className="text-xs text-fg2 mb-1">Stream key (keep this secret)</div>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-chip rounded px-3 py-2 text-xs break-all">{show ? data.stream_key : '•'.repeat(28)}</code>
              <IconButton icon={show ? 'eyeOff' : 'eye'} label={show ? 'Hide' : 'Reveal'} size={36} iconSize={18} onClick={() => setShow((s) => !s)} />
              <IconButton icon="copy" label="Copy" size={36} iconSize={18} onClick={() => copy(data.stream_key, 'Stream key')} />
            </div>
            <Button variant="text" className="mt-2 -ml-3" onClick={resetKey}>Reset stream key</Button>
          </div>
          <p className="text-xs text-fg2">In OBS: Settings → Stream → Service “Custom…”, paste the server and key. Use H.264 video and AAC audio (OBS defaults).</p>
        </div>
      </div>
      <div className="rounded-xl border border-line p-5 space-y-4">
        <h2 className="font-medium">{cur ? 'Live stream details' : 'Details for your next stream'}</h2>
        <Field label="Title" value={f.title} onChange={(title) => setF((x) => ({ ...x, title }))} max={100} placeholder="Name your stream" />
        <Field label="Description" multiline value={f.description} onChange={(description) => setF((x) => ({ ...x, description }))} max={5000} />
        <Select label="Category" value={f.category} onChange={(category) => setF((x) => ({ ...x, category }))} options={cfg.categories || []} />
        <div className="flex justify-end"><Button variant="accent" onClick={save}>Save</Button></div>
      </div>
      {data.past.length > 0 && (
        <div className="rounded-xl border border-line p-5">
          <h2 className="font-medium mb-3">Past streams</h2>
          {data.past.map((s) => (
            <div key={s.id} className="flex items-center gap-4 py-2 border-b border-line last:border-0 text-sm">
              <span className="flex-1 truncate">{s.title}</span>
              <span className="text-fg2">{fullDate(s.started_at)} · {duration(((s.ended_at || s.started_at) - s.started_at) / 1000)} · peak {s.peak_viewers}</span>
              {s.vod_video_id && <Link to={`/watch?v=${s.vod_video_id}`} className="text-accent">Recording</Link>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Studio() {
  const { section = '' } = useParams();
  const { me } = useApp();
  if (me.loading) return null;
  if (!me.user) {
    return (
      <div className="flex flex-col items-center text-center py-24 gap-4">
        <Icon name="studio" size={96} className="text-fg2" />
        <h1 className="text-2xl">Tsunami Studio</h1>
        <p className="text-fg2">Sign in with your Mirai Account to upload, go live and manage your channel.</p>
        <a href={loginUrl()}><Button variant="accent">Sign in</Button></a>
      </div>
    );
  }
  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      <aside className="hidden md:flex flex-col w-[255px] shrink-0 border-r border-line py-6">
        <div className="flex flex-col items-center gap-2 px-4 pb-6">
          <Link to={`/@${me.channel.handle}`}><Avatar src={me.channel.avatar} name={me.channel.name} size={112} /></Link>
          <div className="text-sm text-fg2">{me.channel.is_primary ? 'Your channel' : 'Brand channel'}</div>
          <div className="font-medium text-center">{me.channel.name}</div>
        </div>
        {NAV.map(([k, l, icon]) => (
          <NavLink key={k} to={`/studio${k ? `/${k}` : ''}`} end
            className={({ isActive }) => `flex items-center gap-6 h-12 px-6 text-[15px] ${isActive ? 'bg-chip text-accent border-l-4 border-accent pl-5' : 'hover:bg-hover'}`}>
            <Icon name={icon} />{l}
          </NavLink>
        ))}
      </aside>
      <div className="flex-1 min-w-0 p-4 sm:p-8">
        <div className="md:hidden flex gap-2 mb-6 overflow-x-auto no-scrollbar">
          {NAV.map(([k, l]) => <NavLink key={k} to={`/studio${k ? `/${k}` : ''}`} end className={({ isActive }) => `h-9 px-4 rounded-full text-sm font-medium grid place-items-center whitespace-nowrap ${isActive ? 'bg-fg text-bg' : 'bg-chip'}`}>{l}</NavLink>)}
        </div>
        {me.channel.status === 'suspended' && (
          <div className="mb-6 rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 p-4 text-sm flex gap-3"><Icon name="block" />
            <div><div className="font-medium">This channel is suspended</div>{me.channel.status_reason && <div>{me.channel.status_reason}</div>}<div className="text-fg2 mt-1">You can't upload or go live, and viewers can't see the channel, until an admin reinstates it.</div></div>
          </div>
        )}
        {section === '' && <Dashboard />}
        {section === 'content' && <Content />}
        {section === 'customize' && <Customize />}
        {section === 'live' && <GoLive />}
        {section === 'memberships' && <Memberships />}
      </div>
    </div>
  );
}
