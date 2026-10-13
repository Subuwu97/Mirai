import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, Button, Field, Select, Spinner } from './ui.jsx';
import Icon from './Icons.jsx';
import { api, uploadWithProgress } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import Subtitles from './Subtitles.jsx';
import { takeSharedFiles } from '../../../../shared/web/pwa.js';

const VIS = [
  ['public', 'Public', 'Everyone can watch your video'],
  ['unlisted', 'Unlisted', 'Anyone with the link can watch your video'],
  ['private', 'Private', 'Only you can watch your video'],
];

const fmtSize = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** Browse Minami Cloud for a video to publish. */
function CloudPicker({ open, onPick, onClose }) {
  const [at, setAt] = useState('root');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { if (open) setAt('root'); }, [open]);
  useEffect(() => {
    if (!open) return;
    setData(null); setErr('');
    api.get(`/cloud/folders/${at}`).then(setData).catch((e) => setErr(e.message));
  }, [open, at]);
  return (
    <Modal open={open} onClose={onClose} title="Pick a video from Minami Cloud" width={600} footer={<Button variant="text" onClick={onClose}>Cancel</Button>}>
      <div className="flex items-center gap-1 text-sm mb-2 flex-wrap min-h-9">
        {(data?.path || []).map((p, i) => (
          <span key={p.id} className="flex items-center">
            {i > 0 && <Icon name="chevronRight" size={18} className="text-fg2" />}
            <button type="button" onClick={() => setAt(p.id)} className="px-2 py-1 rounded-full hover:bg-hover">{p.name}</button>
          </span>
        ))}
      </div>
      <div className="h-80 overflow-y-auto border border-line rounded-lg">
        {err ? <p className="p-6 text-sm text-red-500">{err}</p> : !data ? <div className="h-full grid place-items-center"><Spinner /></div>
          : !data.items.length ? <p className="p-6 text-sm text-fg2 text-center">No folders or videos here.</p>
            : data.items.map((f) => (
              <button key={f.id} type="button" onClick={() => (f.folder ? setAt(f.id) : onPick(f))} className="w-full flex items-center gap-3 h-12 px-4 text-sm text-left hover:bg-hover">
                <Icon name={f.folder ? 'folder' : 'movie'} size={22} className={f.folder ? 'text-fg2' : 'text-accent'} />
                <span className="flex-1 truncate">{f.name}</span>
                {!f.folder && <span className="text-xs text-fg2">{fmtSize(f.size)}</span>}
                {f.folder && <Icon name="chevronRight" size={20} className="text-fg2" />}
              </button>
            ))}
      </div>
    </Modal>
  );
}

const DEFAULT_FORM = { title: '', description: '', category: 'Entertainment', visibility: 'public', short: 'auto' };
const PARALLEL = 2; // uploads at once; the rest wait their turn
let seq = 0;
const titleOf = (name) => name.replace(/\.[^.]+$/, '').slice(0, 100);

/** Overall progress of one upload: the first half is the upload, the second half is processing. */
const barOf = (it) => (it.id ? (it.status?.status === 'ready' ? 100 : 50 + (it.status?.progress || 0) / 2) : (it.pct || 0) * 50);
function stateText(it) {
  if (it.err) return it.err;
  if (!it.id) return it.cloud ? 'Copying from Minami Cloud…' : it.started ? `Uploading ${Math.round((it.pct || 0) * 100)}%` : 'Waiting to upload…';
  if (it.status?.status === 'failed') return `Processing failed: ${it.status.error}`;
  if (it.status?.status === 'ready') return 'Ready';
  return `Processing ${Math.round(it.status?.progress || 0)}%${it.status?.queue?.waiting ? ` · ${it.status.queue.waiting} in queue` : ''}`;
}

export default function UploadDialog() {
  const { uploadOpen, setUploadOpen, cfg, notify, me } = useApp();
  const nav = useNavigate();
  const [items, setItems] = useState([]);
  const [active, setActive] = useState(null);
  const [drag, setDrag] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef(null);
  const thumbInput = useRef(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const xhrs = useRef(new Map());

  const update = (key, patch) => setItems((list) => list.map((it) => (it.key === key ? { ...it, ...(typeof patch === 'function' ? patch(it) : patch) } : it)));

  // A video shared to the installed app from the phone's share sheet opens straight in this dialog (several at once too).
  useEffect(() => {
    if (!me.user) return;
    takeSharedFiles().then((r) => { const fs = (r?.files || []).filter((x) => /^(video|audio)\//.test(x.type)); if (fs.length) { setUploadOpen(true); add(fs); } }).catch(() => {});
  }, [me.user]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = items.some((it) => !it.err && !it.id);
  const reset = () => { setItems([]); setActive(null); };
  const close = () => { setUploadOpen(false); if (!busy) setTimeout(reset, 300); };

  /** Add picked/dropped files: each gets its own entry and uploads in the background. */
  const add = (files) => {
    const list = [...files].filter(Boolean);
    if (!list.length) return;
    const added = list.map((file) => ({ key: ++seq, file, name: file.name, pct: 0, form: { ...DEFAULT_FORM, title: titleOf(file.name) }, fileTitle: titleOf(file.name) }));
    setItems((cur) => [...cur, ...added]);
    setActive((a) => a ?? added[0].key);
  };

  // Upload queue: up to PARALLEL at a time.
  useEffect(() => {
    const running = items.filter((it) => it.started && !it.id && !it.err && !it.cloud).length;
    const next = items.filter((it) => !it.started && !it.cloud).slice(0, Math.max(0, PARALLEL - running));
    for (const it of next) {
      update(it.key, { started: true });
      const fd = new FormData();
      fd.append('title', it.form.title);
      fd.append('visibility', 'private'); // stays private until details are saved
      fd.append('file', it.file);
      uploadWithProgress('/videos', fd, (pct) => update(it.key, { pct }), { onStart: (x) => xhrs.current.set(it.key, x) })
        .then((r) => update(it.key, { id: r.id, pct: 1 }))
        .catch((e) => { if (!e.body?.cancelled) update(it.key, { err: e.message }); })
        .finally(() => xhrs.current.delete(it.key));
    }
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A video picked from Minami Cloud is copied server-side, then processed like an upload. */
  const startFromCloud = async (f) => {
    setCloudOpen(false);
    const key = ++seq;
    setItems((cur) => [...cur, { key, name: f.name, cloud: true, started: true, pct: 0, form: { ...DEFAULT_FORM, title: titleOf(f.name) }, fileTitle: titleOf(f.name) }]);
    setActive((a) => a ?? key);
    try { const r = await api.post('/videos/from-cloud', { file_id: f.id }); update(key, { id: r.id, pct: 1 }); }
    catch (e) { update(key, { err: e.message }); }
  };

  // Processing status for everything uploaded but not finished.
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      for (const it of itemsRef.current) {
        if (!it.id || ['ready', 'failed'].includes(it.status?.status)) continue;
        const st = await api.get(`/videos/${it.id}/status`).catch(() => null);
        if (!alive || !st) continue;
        // Music uploads are renamed "Artist - Title" and filed under Music from their tags; keep that unless the title was edited.
        update(it.key, (cur) => ({
          status: st,
          fileTitle: st.title,
          form: cur.form.title === cur.fileTitle && st.title !== cur.form.title ? { ...cur.form, title: st.title, category: st.category } : cur.form,
        }));
      }
    };
    const t = setInterval(poll, 2500);
    poll();
    return () => { alive = false; clearInterval(t); };
  }, []);

  const remove = (it) => {
    xhrs.current.get(it.key)?.abort();
    if (it.id) api.del(`/videos/${it.id}`).catch(() => {});
    setItems((list) => list.filter((x) => x.key !== it.key));
    if (active === it.key) setActive(itemsRef.current.find((x) => x.key !== it.key)?.key ?? null);
  };

  const cur = items.find((it) => it.key === active) || items[0];
  const many = items.length > 1;
  const set = (k) => (v) => cur && update(cur.key, (x) => ({ form: { ...x.form, [k]: v } }));
  const applyAll = (k, v) => setItems((list) => list.map((it) => ({ ...it, form: { ...it.form, [k]: v } })));
  const saveable = items.filter((it) => it.id && it.status?.status !== 'failed');
  const allPrivate = saveable.every((it) => it.form.visibility === 'private');

  const save = async () => {
    setSaving(true);
    try {
      for (const it of saveable) await api.patch(`/videos/${it.id}`, { ...it.form, is_short: it.form.short === 'auto' ? undefined : it.form.short === 'yes' });
      const n = saveable.length;
      notify(n > 1 ? `${n} videos saved${allPrivate ? ' as private' : ''} — each goes live when its processing finishes`
        : allPrivate ? 'Saved as private' : saveable[0]?.status?.status === 'ready' ? 'Video published' : 'Saved — it will go live when processing finishes');
      setUploadOpen(false);
      setTimeout(reset, 300);
      nav('/studio/content');
    } finally { setSaving(false); }
  };

  const uploadThumb = async (f) => {
    const fd = new FormData(); fd.append('image', f);
    const r = await uploadWithProgress(`/videos/${cur.id}/thumbnail`, fd);
    update(cur.key, (x) => ({ status: { ...x.status, thumb: r.thumb } }));
  };

  const stage = items.length ? 'details' : 'pick';
  const waiting = items.filter((it) => !it.err && !it.id).length;
  const accept = 'video/*,audio/*,.mkv,.mov,.flv,.avi,.ts,.mp3,.m4a,.flac,.wav,.ogg,.opus';

  return (
    <Modal open={uploadOpen} onClose={close} title={stage === 'pick' ? 'Upload videos' : many ? `Uploading ${items.length} videos` : cur?.form.title || 'Upload'} width={stage === 'pick' ? 960 : many ? 1180 : 1000}
      footer={stage === 'details' && (
        <div className="flex items-center gap-4 w-full">
          <div className="flex-1 text-sm text-fg2 flex items-center gap-2 min-w-0">
            {many ? (
              <><Icon name="upload" size={20} /><span className="truncate">{waiting ? `${waiting} still uploading — you can edit details meanwhile` : `${items.filter((it) => it.status?.status === 'ready').length} of ${items.length} ready · the rest finish processing after you save`}</span></>
            ) : cur && (
              <><Icon name={cur.err ? 'info' : 'upload'} size={20} className={cur.err || cur.status?.status === 'failed' ? 'text-red-500' : ''} />
                <span className={cur.err || cur.status?.status === 'failed' ? 'text-red-500' : ''}>{cur.status?.status === 'ready' ? 'Checks complete. No issues found.' : stateText(cur)}</span></>
            )}
          </div>
          <Button variant="tonal" onClick={() => input.current.click()}><Icon name="add" size={20} />Add more</Button>
          <Button variant="accent" disabled={!saveable.length || waiting > 0 || saving} onClick={save}>
            {saving ? 'Saving…' : many ? (allPrivate ? `Save all (${saveable.length})` : `Publish all (${saveable.length})`) : allPrivate ? 'Save' : 'Publish'}
          </Button>
        </div>
      )}>
      <input ref={input} type="file" multiple accept={accept} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      <CloudPicker open={cloudOpen} onPick={startFromCloud} onClose={() => setCloudOpen(false)} />
      {stage === 'pick' ? (
        <div className={`flex flex-col items-center justify-center text-center gap-4 h-[460px] rounded-xl border-2 border-dashed transition-colors ${drag ? 'border-accent bg-accent/5' : 'border-transparent'}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
          <button type="button" onClick={() => input.current.click()} className="w-[136px] h-[136px] rounded-full bg-chip grid place-items-center hover:bg-chip-hover"><Icon name="upload" size={64} className="text-fg2" /></button>
          <p className="text-[15px]">Drag and drop video or music files to upload — as many as you like</p>
          <p className="text-sm text-fg2">Your videos will be private until you publish them.<br />Vertical videos up to {Math.round((cfg.shortsMaxSeconds || 180) / 60)} minutes become Shorts automatically.<br />Music (MP3, FLAC, M4A…) plays over its album art, with the artist shown in the description.</p>
          <div className="flex flex-wrap justify-center gap-3 mt-2">
            <Button variant="primary" onClick={() => input.current.click()}>Select files</Button>
            {cfg.cloud && <Button variant="tonal" onClick={() => setCloudOpen(true)}><Icon name="cloud" size={20} />Pick from {cfg.cloud.name}</Button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-col md:flex-row gap-6 py-2"
          onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); add(e.dataTransfer.files); } }}>
          {many && (
            <div className="md:w-[300px] shrink-0 space-y-3">
              <div className="rounded-lg border border-line p-3 space-y-2">
                <div className="text-xs text-fg2">Apply to all {items.length} videos</div>
                <div className="flex gap-2">
                  <select aria-label="Visibility for all" onChange={(e) => e.target.value && applyAll('visibility', e.target.value)} value="" className="flex-1 h-9 rounded-lg border border-line bg-transparent px-2 text-sm">
                    <option value="">Visibility…</option>{VIS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <select aria-label="Category for all" onChange={(e) => e.target.value && applyAll('category', e.target.value)} value="" className="flex-1 h-9 rounded-lg border border-line bg-transparent px-2 text-sm">
                    <option value="">Category…</option>{(cfg.categories || []).map((c) => <option key={c.value ?? c} value={c.value ?? c}>{c.label ?? c}</option>)}
                  </select>
                </div>
              </div>
              <ul className="max-h-[60vh] overflow-y-auto space-y-1" aria-label="Uploads">
                {items.map((it) => (
                  <li key={it.key}>
                    <div role="button" tabIndex={0} onClick={() => setActive(it.key)} onKeyDown={(e) => e.key === 'Enter' && setActive(it.key)}
                      className={`group flex gap-3 p-2 rounded-lg cursor-pointer ${it.key === cur?.key ? 'bg-chip-hover' : 'hover:bg-hover'}`}>
                      <div className="w-24 aspect-video rounded bg-black shrink-0 overflow-hidden grid place-items-center">
                        {it.status?.thumb ? <img src={it.status.thumb} alt="" className="w-full h-full object-cover" /> : <Icon name="movie" size={20} className="text-white/50" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{it.form.title || it.name}</div>
                        <div className={`text-xs truncate ${it.err || it.status?.status === 'failed' ? 'text-red-500' : 'text-fg2'}`}>{stateText(it)}</div>
                        <div className="h-1 mt-1.5 rounded bg-line overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${barOf(it)}%` }} /></div>
                      </div>
                      <button type="button" onClick={(e) => { e.stopPropagation(); remove(it); }} className="self-start opacity-0 group-hover:opacity-100 text-fg2 hover:text-fg" aria-label={`Remove ${it.name}`} title={it.id ? 'Remove (deletes this upload)' : 'Cancel upload'}><Icon name="close" size={18} /></button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {cur && (
            <>
              <div className="flex-1 space-y-5 min-w-0">
                <h3 className="text-2xl font-medium">Details{many && <span className="text-base text-fg2 font-normal"> — {cur.name}</span>}</h3>
                <Field label="Title (required)" value={cur.form.title} onChange={set('title')} max={100} />
                <Field label="Description" multiline rows={6} value={cur.form.description} onChange={set('description')} max={5000} placeholder="Tell viewers about your video" />
                <div>
                  <h4 className="font-medium">Thumbnail</h4>
                  <p className="text-xs text-fg2 mb-2">Set a thumbnail that stands out and draws viewers' attention.</p>
                  <div className="flex gap-3">
                    <button type="button" disabled={!cur.id} onClick={() => thumbInput.current.click()} className="w-40 aspect-video rounded border border-dashed border-line grid place-items-center text-xs text-fg2 hover:bg-hover disabled:opacity-40">
                      <span className="flex flex-col items-center gap-1"><Icon name="image" />Upload file</span>
                    </button>
                    {cur.status?.thumb && <img src={cur.status.thumb} alt="" className="w-40 aspect-video object-cover rounded ring-2 ring-accent" />}
                    <input ref={thumbInput} type="file" accept="image/*" hidden onChange={(e) => { if (e.target.files[0]) uploadThumb(e.target.files[0]); e.target.value = ''; }} />
                  </div>
                </div>
                {cur.id && <Subtitles key={cur.id} videoId={cur.id} />}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Select label="Category" value={cur.form.category} onChange={set('category')} options={cfg.categories || []} />
                  <Select label="Format" value={cur.form.short} onChange={set('short')} options={[{ value: 'auto', label: 'Detect automatically' }, { value: 'yes', label: 'Short' }, { value: 'no', label: 'Regular video' }]} />
                </div>
                <div>
                  <h4 className="font-medium mb-2">Visibility</h4>
                  <div className="rounded-lg border border-line p-3 space-y-3">
                    {VIS.map(([k, l, d]) => (
                      <label key={k} className="flex gap-3 cursor-pointer">
                        <input type="radio" name={`vis-${cur.key}`} checked={cur.form.visibility === k} onChange={() => set('visibility')(k)} className="mt-1 w-4 h-4 accent-accent" />
                        <span><span className="block text-sm">{l}</span><span className="block text-xs text-fg2">{d}</span></span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <div className="md:w-[300px] shrink-0">
                <div className="rounded-lg overflow-hidden bg-chip sticky top-0">
                  <div className="aspect-video bg-black grid place-items-center text-white text-sm">
                    {cur.status?.thumb ? <img src={cur.status.thumb} alt="" className="w-full h-full object-cover" /> : stateText(cur)}
                  </div>
                  <div className="p-4 text-sm space-y-3">
                    <div><div className="text-xs text-fg2">Video link</div>{cur.id ? <Link to={`/watch?v=${cur.id}`} onClick={close} className="text-accent break-all">{location.origin}/watch?v={cur.id}</Link> : '…'}</div>
                    <div><div className="text-xs text-fg2">Filename</div><div className="break-all">{cur.name}</div></div>
                    <div className="h-1 rounded bg-line overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${barOf(cur)}%` }} /></div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
