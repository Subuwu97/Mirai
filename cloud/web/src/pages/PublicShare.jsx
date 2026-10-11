import { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import Icon, { FileIcon, Logo } from '../components/Icons.jsx';
import { Button, Spinner, TextField } from '../components/ui.jsx';
import { Viewer } from '../components/Preview.jsx';
import { api } from '../lib/api.js';
import { bytes, shortDate } from '../lib/format.js';

/** What anyone with a sharing link sees: a file preview or a folder listing, no sign-in needed. */
export default function PublicShare() {
  const { token } = useParams();
  const [params, setParams] = useSearchParams();
  const folder = params.get('folder') || '';
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [pw, setPw] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [view, setView] = useState(null);

  const load = useCallback(() => api.get(`/public/${token}${folder ? `?folder=${folder}` : ''}`).then(setD).catch((e) => setErr(e.message)), [token, folder]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (d?.name) document.title = `${d.name} – ${d.cloudName}`; }, [d]);

  const unlock = async () => {
    try { await api.post(`/public/${token}/unlock`, { password: pw }); setPwErr(''); load(); } catch (e) { setPwErr(e.message); }
  };

  const top = (
    <header className="h-16 flex items-center gap-3 px-4 border-b border-line bg-surface">
      <a href="/"><Logo name={d?.cloudName || 'Minami Cloud'} /></a>
      <span className="flex-1" />
      {d && !d.locked && d.allow_download && (
        <Button variant="tonal" onClick={() => { location.href = d.root.folder ? `/api/public/${token}/zip` : `${d.root.url}?download=1`; }}>
          <Icon name="download" size={18} />{d.root.folder ? 'Download all' : 'Download'}
        </Button>
      )}
    </header>
  );

  if (err) return <div className="h-full flex flex-col">{top}<div className="flex-1 grid place-items-center text-center p-6"><div><Icon name="lock" size={56} className="mx-auto text-fg2" /><p className="mt-4 text-lg">{err}</p></div></div></div>;
  if (!d) return <div className="h-full grid place-items-center"><Spinner /></div>;
  if (d.locked) {
    return (
      <div className="h-full flex flex-col">{top}
        <div className="flex-1 grid place-items-center p-6">
          <div className="w-full max-w-sm bg-surface rounded-3xl p-8 shadow">
            <Icon name="lock" size={40} className="text-accent" />
            <h1 className="text-xl mt-3">“{d.name}” is protected</h1>
            <p className="text-sm text-fg2 mt-1">{d.owner} shared this with a password.</p>
            <TextField className="mt-5" type="password" label="Password" value={pw} onChange={setPw} onEnter={unlock} autoFocus />
            {pwErr && <p className="text-danger text-sm mt-2">{pwErr}</p>}
            <Button className="mt-5 w-full" onClick={unlock}>Open</Button>
          </div>
        </div>
      </div>
    );
  }

  const files = d.items.filter((i) => !i.folder);
  // A single shared file opens straight in the viewer.
  if (!d.root.folder) {
    return <Viewer items={[d.root]} index={0} onIndex={() => {}} onClose={() => {}} actions={() => d.allow_download && (
      <a href={`${d.root.url}?download=1`} className="h-10 px-5 rounded-full bg-white/15 hover:bg-white/25 flex items-center gap-2 text-sm"><Icon name="download" size={18} />Download</a>
    )} />;
  }

  return (
    <div className="h-full flex flex-col">
      {top}
      <main className="flex-1 overflow-y-auto scroll-thin max-w-5xl w-full mx-auto px-4 py-6">
        <nav className="flex items-center text-xl flex-wrap">
          {d.path.map((p, i) => (
            <span key={p.id} className="flex items-center">
              {i > 0 && <Icon name="chevronRight" className="text-fg2" />}
              <button type="button" onClick={() => setParams(i === 0 ? {} : { folder: p.id })} className="px-2 py-1 rounded-full hover:bg-hover">{p.name}</button>
            </span>
          ))}
        </nav>
        <p className="text-sm text-fg2 px-2 mt-1">Shared by {d.owner}</p>
        <div className="mt-4 bg-surface rounded-2xl overflow-hidden">
          {d.items.map((f) => (
            <div key={f.id} className="flex items-center gap-4 h-12 px-4 border-b border-line text-sm hover:bg-hover cursor-pointer"
              onClick={() => (f.folder ? setParams({ folder: f.id }) : setView(files.findIndex((x) => x.id === f.id)))}>
              <FileIcon kind={f.kind} /><span className="flex-1 truncate">{f.name}</span>
              <span className="hidden sm:block w-28 text-fg2">{shortDate(f.modified_at)}</span>
              <span className="w-20 text-right text-fg2">{f.folder ? '—' : bytes(f.size)}</span>
              {d.allow_download && <a href={f.folder ? `/api/public/${token}/zip?ids=${f.id}` : `${f.url}?download=1`} onClick={(e) => e.stopPropagation()} className="p-2 rounded-full hover:bg-hover text-fg2" aria-label="Download"><Icon name="download" size={18} /></a>}
            </div>
          ))}
          {!d.items.length && <p className="p-8 text-center text-fg2">This folder is empty.</p>}
        </div>
      </main>
      {view != null && <Viewer items={files} index={view} onIndex={setView} onClose={() => setView(null)} actions={(f) => d.allow_download && (
        <a href={`${f.url}?download=1`} className="h-10 w-10 rounded-full hover:bg-white/10 grid place-items-center" aria-label="Download"><Icon name="download" /></a>
      )} />}
    </div>
  );
}
