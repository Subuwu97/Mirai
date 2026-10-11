import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import Icon from './Icons.jsx';
import { IconButton } from './ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { bytes } from '../lib/format.js';
import { duration } from './PhotoGrid.jsx';

const fmt = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const W = '!text-white hover:!bg-white/10';

/** Full-screen photo/video viewer with an info panel. `shared` = read-only (public album). */
export default function Viewer() {
  const { viewer, setViewer, refresh, notify, setAlbumPicker } = useApp();
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [panel, setPanel] = useState(() => window.innerWidth >= 1200 && localStorage.getItem('mp-info') === '1');
  const [chrome, setChrome] = useState(true);
  const items = viewer?.items || [];
  const index = viewer?.index ?? 0;
  const it = items[index];
  const shared = !!viewer?.shared;

  useEffect(() => {
    setInfo(null);
    if (it && !shared) api.get(`/photos/${it.id}`).then(setInfo).catch(() => {});
  }, [it?.id, shared]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!viewer) return undefined;
    const k = (e) => {
      if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') setViewer(null);
      else if (e.key === 'ArrowLeft' && index > 0) setViewer({ ...viewer, index: index - 1 });
      else if (e.key === 'ArrowRight' && index < items.length - 1) setViewer({ ...viewer, index: index + 1 });
      else if (e.key === 'i') togglePanel();
      else if (e.key === 's' && !shared) favorite();
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  // Swipe left/right on phones.
  const [touch, setTouch] = useState(null);
  if (!viewer || !it) return null;
  const go = (d) => { const i = index + d; if (i >= 0 && i < items.length) setViewer({ ...viewer, index: i }); };
  const togglePanel = () => setPanel((p) => { try { localStorage.setItem('mp-info', p ? '0' : '1'); } catch { /* */ } return !p; });
  const update = (patch) => setViewer({ ...viewer, items: items.map((x) => (x.id === it.id ? { ...x, ...patch } : x)) });
  const favorite = async () => { await api.patch('/photos', { ids: [it.id], favorite: !it.favorite }); update({ favorite: !it.favorite }); refresh(); };
  const archive = async () => {
    await api.patch('/photos', { ids: [it.id], archived: !it.archived }); refresh();
    notify(it.archived ? 'Unarchived' : 'Archived — it’s hidden from Photos but still in albums and search');
    removeCurrent();
  };
  const trash = async () => {
    await api.post('/photos/trash', { ids: [it.id] }); refresh();
    notify('Moved to trash', { label: 'Undo', onClick: async () => { await api.post('/photos/restore', { ids: [it.id] }); refresh(); } });
    removeCurrent();
  };
  const removeCurrent = () => {
    const rest = items.filter((x) => x.id !== it.id);
    if (!rest.length || viewer.context === 'single') return setViewer(null);
    setViewer({ ...viewer, items: rest, index: Math.min(index, rest.length - 1) });
  };
  const src = shared ? it.url : `/api/photos/${it.id}/content`;
  const preview = shared ? `${it.thumb}&s=l` : `/api/photos/${it.id}/thumb?s=l&v=${it.id}`;

  return createPortal(
    <div className="fixed inset-0 z-[150] bg-black text-white flex" role="dialog" aria-label="Photo viewer">
      <div className="relative flex-1 min-w-0 flex items-center justify-center"
        onClick={(e) => e.target === e.currentTarget && setChrome((c) => !c)}
        onTouchStart={(e) => setTouch(e.touches[0].clientX)} onTouchEnd={(e) => { if (touch != null) { const dx = e.changedTouches[0].clientX - touch; if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1); } setTouch(null); }}>
        {it.video ? (
          <video key={it.id} src={src} poster={preview} controls autoPlay playsInline className="max-w-full max-h-full" />
        ) : (
          <img key={it.id} src={preview} alt="" className="max-w-full max-h-full object-contain" onClick={() => setChrome((c) => !c)} />
        )}
        <div className={`absolute inset-x-0 top-0 h-16 flex items-center gap-1 px-2 bg-gradient-to-b from-black/60 to-transparent transition-opacity ${chrome ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}>
          <IconButton icon="back" label="Close" onClick={() => setViewer(null)} className={W} />
          <span className="flex-1" />
          {!shared && <IconButton icon="info" label="Info (i)" onClick={togglePanel} className={W} active={panel} />}
          {!shared && <IconButton icon="heart" filled={it.favorite} label={it.favorite ? 'Unfavorite (s)' : 'Favorite (s)'} onClick={favorite} className={W} />}
          {!shared && <IconButton icon="albumAdd" label="Add to album" onClick={() => setAlbumPicker([it.id])} className={W} />}
          <a href={`${src}?download=1`} className="w-10 h-10 grid place-items-center rounded-full hover:bg-white/10" aria-label="Download" title="Download"><Icon name="download" /></a>
          {!shared && <IconButton icon={it.archived ? 'unarchive' : 'archive'} label={it.archived ? 'Unarchive' : 'Archive'} onClick={archive} className={W} />}
          {!shared && <IconButton icon="trash" label="Move to trash" onClick={trash} className={W} />}
        </div>
        {index > 0 && <IconButton icon="chevronLeft" label="Previous" size={48} iconSize={32} onClick={() => go(-1)} className={`!absolute left-3 top-1/2 -translate-y-1/2 bg-black/30 ${W} hidden sm:grid ${chrome ? '' : 'opacity-0'}`} />}
        {index < items.length - 1 && <IconButton icon="chevronRight" label="Next" size={48} iconSize={32} onClick={() => go(1)} className={`!absolute right-3 top-1/2 -translate-y-1/2 bg-black/30 ${W} hidden sm:grid ${chrome ? '' : 'opacity-0'}`} />}
      </div>
      {panel && !shared && (
        <aside className="w-[360px] max-w-full shrink-0 bg-surface text-fg overflow-y-auto scroll-thin max-sm:fixed max-sm:inset-0 max-sm:w-full z-10">
          <div className="h-16 flex items-center gap-2 px-2"><IconButton icon="close" label="Close info" onClick={togglePanel} /><span className="text-lg">Info</span></div>
          {!info ? <p className="px-6 text-sm text-fg2">Loading…</p> : (
            <div className="px-6 pb-8 space-y-6 text-sm">
              <Row icon="calendar" title={fmt(info.taken_at)} sub={info.trashed ? 'In trash' : null} />
              <Row icon={info.video ? 'play' : 'image'} title={info.name} sub={[info.video ? duration(info.duration) : info.w && info.h ? `${(info.w * info.h / 1e6).toFixed(1)}MP` : null,
                info.w && info.h ? `${info.w} × ${info.h}` : null, bytes(info.size)].filter(Boolean).join(' · ')} />
              {info.camera && <Row icon="camera" title={info.camera} />}
              {info.place && <Row icon="place" title={info.place.city} sub={[info.place.region, info.place.country].filter(Boolean).join(', ')}
                onClick={() => { setViewer(null); nav(`/places/${encodeURIComponent(info.place.country)}/${encodeURIComponent(info.place.city)}`); }} />}
              {info.faces.some((f) => f.person_id) && (
                <div><h3 className="text-xs uppercase tracking-wide text-fg2 mb-2">People</h3>
                  <div className="flex flex-wrap gap-3">
                    {[...new Map(info.faces.filter((f) => f.person_id).map((f) => [f.person_id, f])).values()].map((f) => (
                      <button type="button" key={f.id} onClick={() => { setViewer(null); nav(`/people/${f.person_id}`); }} className="flex flex-col items-center gap-1 w-16">
                        <img src={`/api/faces/${f.id}/thumb`} alt="" className="w-14 h-14 rounded-full object-cover" />
                        <span className="text-xs truncate w-full text-center">{f.name || 'Add a name'}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {info.albums.length > 0 && (
                <div><h3 className="text-xs uppercase tracking-wide text-fg2 mb-2">Albums</h3>
                  {info.albums.map((a) => <button type="button" key={a.id} onClick={() => { setViewer(null); nav(`/albums/${a.id}`); }} className="flex items-center gap-3 py-1.5 hover:text-accent"><Icon name="album" size={18} />{a.title}</button>)}
                </div>
              )}
              <Row icon="cloud" title={`In ${info.folder || 'Photos'}`} sub="Open in Minami Cloud" onClick={() => window.open(info.cloud_url, '_blank')} />
            </div>
          )}
        </aside>
      )}
    </div>,
    document.body,
  );
}

function Row({ icon, title, sub, onClick }) {
  const C = onClick ? 'button' : 'div';
  return (
    <C type={onClick ? 'button' : undefined} onClick={onClick} className={`flex gap-4 text-left w-full ${onClick ? 'hover:text-accent' : ''}`}>
      <Icon name={icon} className="text-fg2 mt-0.5" />
      <span className="min-w-0"><span className="block break-words">{title}</span>{sub && <span className="block text-xs text-fg2">{sub}</span>}</span>
    </C>
  );
}
