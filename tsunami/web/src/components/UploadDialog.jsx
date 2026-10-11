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

export default function UploadDialog() {
  const { uploadOpen, setUploadOpen, cfg, notify } = useApp();
  const nav = useNavigate();
  const [file, setFile] = useState(null);
  const [drag, setDrag] = useState(false);
  const [pct, setPct] = useState(0);
  const [id, setId] = useState(null);
  const [status, setStatus] = useState(null);
  const [err, setErr] = useState('');
  const [form, setForm] = useState({ title: '', description: '', category: 'Entertainment', visibility: 'public', short: 'auto' });
  const [cloudOpen, setCloudOpen] = useState(false);
  const input = useRef(null);
  const thumbInput = useRef(null);
  const fileTitle = useRef('');

  // A video shared to the installed app from the phone's share sheet opens straight in this dialog.
  const { me } = useApp();
  useEffect(() => {
    if (!me.user) return;
    takeSharedFiles().then((r) => { const f = r?.files.find((x) => /^(video|audio)\//.test(x.type)) || r?.files[0]; if (f) { setUploadOpen(true); start(f); } }).catch(() => {});
  }, [me.user]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setFile(null); setPct(0); setId(null); setStatus(null); setErr(''); setForm({ title: '', description: '', category: 'Entertainment', visibility: 'public', short: 'auto' }); };
  const close = () => { setUploadOpen(false); if (!file || id) setTimeout(reset, 300); };

  const start = async (f) => {
    if (!f) return;
    setFile(f);
    const title = f.name.replace(/\.[^.]+$/, '').slice(0, 100);
    fileTitle.current = title;
    setForm((x) => ({ ...x, title }));
    const fd = new FormData();
    fd.append('title', title);
    fd.append('visibility', 'private'); // stays private until details are saved
    fd.append('file', f);
    try {
      const r = await uploadWithProgress('/videos', fd, setPct);
      setId(r.id);
    } catch (e) { setErr(e.message); }
  };

  /** A video picked from Minami Cloud is copied server-side, then processed like an upload. */
  const startFromCloud = async (f) => {
    setCloudOpen(false);
    setFile({ name: f.name, cloud: true });
    fileTitle.current = f.name.replace(/\.[^.]+$/, '').slice(0, 100);
    setForm((x) => ({ ...x, title: fileTitle.current }));
    try {
      const r = await api.post('/videos/from-cloud', { file_id: f.id });
      setPct(1); setId(r.id);
    } catch (e) { setErr(e.message); }
  };

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const poll = () => api.get(`/videos/${id}/status`).then((s) => {
      if (!alive) return;
      setStatus(s);
      // Music uploads are renamed "Artist - Title" and filed under Music from their tags; keep that unless the title was edited.
      setForm((f) => (f.title === fileTitle.current && s.title !== f.title ? { ...f, title: s.title, category: s.category } : f));
      if (s.title !== fileTitle.current) fileTitle.current = s.title; if (s.status === 'processing') setTimeout(poll, 2000); }).catch(() => {});
    poll();
    return () => { alive = false; };
  }, [id]);

  const save = async () => {
    await api.patch(`/videos/${id}`, { ...form, is_short: form.short === 'auto' ? undefined : form.short === 'yes' });
    notify(form.visibility === 'private' ? 'Saved as private' : status?.status === 'ready' ? 'Video published' : 'Saved — it will go live when processing finishes');
    setUploadOpen(false);
    setTimeout(reset, 300);
    nav('/studio/content');
  };

  const uploadThumb = async (f) => {
    const fd = new FormData(); fd.append('image', f);
    const r = await uploadWithProgress(`/videos/${id}/thumbnail`, fd);
    setStatus((s) => ({ ...s, thumb: r.thumb }));
  };

  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const stage = !file ? 'pick' : 'details';
  const processing = status?.status === 'processing';

  return (
    <Modal open={uploadOpen} onClose={close} title={stage === 'pick' ? 'Upload videos' : form.title || 'Upload'} width={stage === 'pick' ? 960 : 1000}
      footer={stage === 'details' && (
        <div className="flex items-center gap-4 w-full">
          <div className="flex-1 text-sm text-fg2 flex items-center gap-2">
            <Icon name={err ? 'info' : 'upload'} size={20} className={err ? 'text-red-500' : ''} />
            {err ? <span className="text-red-500">{err}</span>
              : pct < 1 && !id ? `Uploading ${Math.round(pct * 100)}%…`
                : processing ? `Processing HD versions ${Math.round(status.progress)}%${status.queue?.waiting ? ` · ${status.queue.waiting} in queue` : ''}`
                  : status?.status === 'failed' ? <span className="text-red-500">Processing failed: {status.error}</span>
                    : status?.status === 'ready' ? 'Checks complete. No issues found.' : 'Finishing upload…'}
          </div>
          <Button variant="accent" disabled={!id} onClick={save}>{form.visibility === 'private' ? 'Save' : 'Publish'}</Button>
        </div>
      )}>
      {stage === 'pick' ? (
        <div className={`flex flex-col items-center justify-center text-center gap-4 h-[460px] rounded-xl border-2 border-dashed transition-colors ${drag ? 'border-accent bg-accent/5' : 'border-transparent'}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); start(e.dataTransfer.files[0]); }}>
          <button type="button" onClick={() => input.current.click()} className="w-34 h-34 w-[136px] h-[136px] rounded-full bg-chip grid place-items-center hover:bg-chip-hover"><Icon name="upload" size={64} className="text-fg2" /></button>
          <p className="text-[15px]">Drag and drop video or music files to upload</p>
          <p className="text-sm text-fg2">Your videos will be private until you publish them.<br />Vertical videos up to {Math.round((cfg.shortsMaxSeconds || 180) / 60)} minutes become Shorts automatically.<br />Music (MP3, FLAC, M4A…) plays over its album art, with the artist shown in the description.</p>
          <div className="flex flex-wrap justify-center gap-3 mt-2">
            <Button variant="primary" onClick={() => input.current.click()}>Select files</Button>
            {cfg.cloud && <Button variant="tonal" onClick={() => setCloudOpen(true)}><Icon name="cloud" size={20} />Pick from {cfg.cloud.name}</Button>}
          </div>
          <CloudPicker open={cloudOpen} onPick={startFromCloud} onClose={() => setCloudOpen(false)} />
          <input ref={input} type="file" accept="video/*,audio/*,.mkv,.mov,.flv,.avi,.ts,.mp3,.m4a,.flac,.wav,.ogg,.opus" hidden onChange={(e) => start(e.target.files[0])} />
        </div>
      ) : (
        <div className="flex flex-col md:flex-row gap-6 py-2">
          <div className="flex-1 space-y-5">
            <h3 className="text-2xl font-medium">Details</h3>
            <Field label="Title (required)" value={form.title} onChange={set('title')} max={100} />
            <Field label="Description" multiline rows={6} value={form.description} onChange={set('description')} max={5000} placeholder="Tell viewers about your video" />
            <div>
              <h4 className="font-medium">Thumbnail</h4>
              <p className="text-xs text-fg2 mb-2">Set a thumbnail that stands out and draws viewers' attention.</p>
              <div className="flex gap-3">
                <button type="button" disabled={!id} onClick={() => thumbInput.current.click()} className="w-40 aspect-video rounded border border-dashed border-line grid place-items-center text-xs text-fg2 hover:bg-hover disabled:opacity-40">
                  <span className="flex flex-col items-center gap-1"><Icon name="image" />Upload file</span>
                </button>
                {status?.thumb && <img src={status.thumb} alt="" className="w-40 aspect-video object-cover rounded ring-2 ring-accent" />}
                <input ref={thumbInput} type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && uploadThumb(e.target.files[0])} />
              </div>
            </div>
            {id && <Subtitles videoId={id} />}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select label="Category" value={form.category} onChange={set('category')} options={cfg.categories || []} />
              <Select label="Format" value={form.short} onChange={set('short')} options={[{ value: 'auto', label: 'Detect automatically' }, { value: 'yes', label: 'Short' }, { value: 'no', label: 'Regular video' }]} />
            </div>
            <div>
              <h4 className="font-medium mb-2">Visibility</h4>
              <div className="rounded-lg border border-line p-3 space-y-3">
                {VIS.map(([k, l, d]) => (
                  <label key={k} className="flex gap-3 cursor-pointer">
                    <input type="radio" name="vis" checked={form.visibility === k} onChange={() => set('visibility')(k)} className="mt-1 w-4 h-4 accent-accent" />
                    <span><span className="block text-sm">{l}</span><span className="block text-xs text-fg2">{d}</span></span>
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="md:w-[320px] shrink-0">
            <div className="rounded-lg overflow-hidden bg-chip sticky top-0">
              <div className="aspect-video bg-black grid place-items-center text-white text-sm">
                {status?.thumb ? <img src={status.thumb} alt="" className="w-full h-full object-cover" /> : !id && file?.cloud ? 'Copying from Minami Cloud…' : pct < 1 && !id ? `Uploading ${Math.round(pct * 100)}%` : 'Processing…'}
              </div>
              <div className="p-4 text-sm space-y-3">
                <div><div className="text-xs text-fg2">Video link</div>{id ? <Link to={`/watch?v=${id}`} onClick={close} className="text-accent break-all">{location.origin}/watch?v={id}</Link> : '…'}</div>
                <div><div className="text-xs text-fg2">Filename</div><div className="break-all">{file.name}</div></div>
                <div className="h-1 rounded bg-line overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${id ? (status?.status === 'ready' ? 100 : 50 + (status?.progress || 0) / 2) : pct * 50}%` }} /></div>
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
