// Header, sidebar, selection bar, album picker and the upload panel.
import { useEffect, useRef, useState } from 'react';
import Bell from '../../../../shared/web/Bell.jsx';
import { NavLink, useNavigate, useSearchParams } from 'react-router-dom';
import Icon, { Logo } from './Icons.jsx';
import { Apps, AccountMenu } from './Account.jsx';
import { Button, IconButton, Menu, Modal, Spinner } from './ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { bytes } from '../lib/format.js';

export function UploadButton({ albumId, children, className = '' }) {
  const { upload } = useApp();
  const input = useRef(null);
  return (
    <>
      <button type="button" onClick={() => input.current.click()} className={className || 'flex items-center gap-2 h-10 px-4 rounded-full hover:bg-hover text-sm text-fg2'}>
        {children || <><Icon name="upload" size={20} /><span className="hidden md:inline">Upload</span></>}
      </button>
      <input ref={input} type="file" multiple hidden accept="image/*,video/*,.heic,.heif,.dng" onChange={(e) => { upload(e.target.files, { albumId }); e.target.value = ''; }} />
    </>
  );
}

export function Header() {
  const { me, setSidebarOpen, theme, setTheme } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  useEffect(() => { setQ(params.get('q') || ''); }, [params]);
  return (
    <header className="h-16 flex items-center gap-2 pl-2 pr-2 sm:pr-3 shrink-0">
      <div className="flex items-center lg:min-w-[238px] lg:pr-4 shrink-0">
        <IconButton icon="menu" label="Main menu" size={48} iconSize={24} onClick={() => setSidebarOpen((o) => !o)} />
        <button type="button" onClick={() => nav('/')} className="hidden sm:block pl-1"><Logo name={`${me.brand} Photos`} /></button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`); }}
        className="flex-1 min-w-0 max-w-[720px] flex items-center h-12 rounded-full bg-search focus-within:bg-surface focus-within:shadow-[0_1px_1px_0_rgba(65,69,73,.3),0_1px_3px_1px_rgba(65,69,73,.15)]">
        <IconButton icon="search" label="Search" size={44} iconSize={24} className="ml-1" type="submit" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your photos — people, places, years…" className="flex-1 bg-transparent outline-none text-base min-w-0 placeholder:text-fg2" />
        {q && <IconButton icon="close" label="Clear" onClick={() => { setQ(''); nav('/'); }} />}
      </form>
      <div className="flex-1 hidden sm:block" />
      <div className="flex items-center gap-1 shrink-0">
        <UploadButton />
        <Menu align="right" width={200} trigger={({ toggle }) => <IconButton icon="theme" label="Theme" iconSize={22} className="hidden sm:grid" onClick={toggle} />}
          items={[{ header: 'Theme' }, ...[['system', 'Device default'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => ({ label: l, checked: theme === v, onClick: () => setTheme(v) }))]} />
        <Bell app="photos" />
        <div className="hidden sm:block"><Apps accountsUrl={me.accountsUrl} /></div>
        <AccountMenu user={me.user} accountsUrl={me.accountsUrl} brand={me.brand} />
      </div>
    </header>
  );
}

const NAV = [['/', 'photos', 'Photos', true], ['/explore', 'explore', 'Explore'], ['/favorites', 'heart', 'Favorites'], ['/albums', 'album', 'Albums'], ['/archive', 'archive', 'Archive'], ['/trash', 'trash', 'Trash']];

export function Sidebar({ mobile }) {
  const { sidebarOpen, setSidebarOpen, me, faces, notify, loadMe } = useApp();
  if (!sidebarOpen) return null;
  const pct = me.storage ? Math.min(100, (me.storage.used / me.storage.quota) * 100) : 0;
  const facesOff = me.user.settings?.faces === false;
  const setFaces = async (on) => { await api.patch('/settings', { faces: on }); await loadMe(); notify(on ? 'Face grouping is on' : 'Face grouping is off — existing groups are kept'); };
  const body = (
    <aside className={`${mobile ? 'fixed inset-y-0 left-0 z-[120] bg-bg shadow-2xl pt-3' : 'shrink-0'} w-[256px] flex flex-col pr-2 overflow-y-auto scroll-thin`}>
      <nav className="pt-2">
        {NAV.map(([to, icon, label, end]) => (
          <NavLink key={to} to={to} end={end} onClick={() => mobile && setSidebarOpen(false)}
            className={({ isActive }) => `flex items-center gap-4 h-10 pl-6 pr-3 rounded-full text-sm ${isActive ? 'bg-nav font-semibold' : 'hover:bg-hover'}`}>
            <Icon name={icon} size={20} />{label}
          </NavLink>
        ))}
      </nav>
      <div className="mt-6 mx-3 px-3 py-3 rounded-2xl bg-chip text-sm space-y-2">
        <div className="flex items-center gap-2 font-medium"><Icon name="backup" size={20} />Back up your phone</div>
        <p className="text-xs text-fg2">Open this page on your phone and tap <b>Upload</b>, or add it to your home screen. Backup apps that speak WebDAV (PhotoSync, FolderSync) can upload automatically to:</p>
        <code className="block text-[11px] break-all bg-surface rounded-md px-2 py-1">{me.folder.dav}</code>
      </div>
      <a href={me.cloudUrl} className="mt-4 mx-3 px-3 py-2 rounded-xl hover:bg-hover">
        <div className="flex items-center gap-3 text-sm"><Icon name="cloud" size={20} />Storage<span className="ml-auto text-xs text-muted">{me.cloudName}</span></div>
        <div className="mt-2 h-1 rounded-full bg-line overflow-hidden"><div className={`h-full rounded-full ${pct > 90 ? 'bg-danger' : 'brand-grad'}`} style={{ width: `${Math.max(1, pct)}%` }} /></div>
        <div className="text-xs text-fg2 mt-1.5">{me.storage ? `${bytes(me.storage.used)} of ${bytes(me.storage.quota, 0)} used` : ''}</div>
      </a>
      <div className="mt-4 mx-3 px-3 text-xs text-fg2 space-y-1">
        {faces.running && <p>Finding people… {faces.left} photo{faces.left === 1 ? '' : 's'} left</p>}
        {faces.unavailable && <p>Face grouping needs WebGL, which this browser doesn’t provide.</p>}
        <button type="button" className="text-accent" onClick={() => setFaces(facesOff)}>{facesOff ? 'Turn on face grouping' : 'Turn off face grouping'}</button>
      </div>
    </aside>
  );
  if (!mobile) return body;
  return <><div className="fixed inset-0 bg-black/40 z-[110]" onClick={() => setSidebarOpen(false)} />{body}</>;
}

/** Bar shown while photos are selected. `extra` adds page-specific actions (e.g. Remove from album). */
export function SelectionBar({ selected, setSelected, items, extra, trash = true, archived }) {
  const { refresh, notify, setAlbumPicker } = useApp();
  if (!selected.size) return null;
  const ids = [...selected];
  const done = (msg, undo) => { setSelected(new Set()); refresh(); notify(msg, undo); };
  const allFav = items.filter((i) => selected.has(i.id)).every((i) => i.favorite);
  return (
    <div className="sticky top-0 z-30 flex items-center gap-1 h-16 px-2 bg-surface shadow-md">
      <IconButton icon="close" label="Clear selection" onClick={() => setSelected(new Set())} />
      <span className="text-base mr-auto">{ids.length} selected</span>
      {extra}
      <IconButton icon="albumAdd" label="Add to album" onClick={() => setAlbumPicker(ids)} />
      <IconButton icon="heart" filled={allFav} label={allFav ? 'Unfavorite' : 'Favorite'} onClick={async () => { await api.patch('/photos', { ids, favorite: !allFav }); done(allFav ? 'Removed from Favorites' : 'Added to Favorites'); }} />
      <IconButton icon="download" label="Download" onClick={() => { location.href = ids.length === 1 ? `/api/photos/${ids[0]}/content?download=1` : `/api/download?ids=${ids.join(',')}`; }} />
      <IconButton icon={archived ? 'unarchive' : 'archive'} label={archived ? 'Unarchive' : 'Archive'} onClick={async () => { await api.patch('/photos', { ids, archived: !archived }); done(archived ? `${ids.length} unarchived` : `${ids.length} archived`); }} />
      {trash && <IconButton icon="trash" label="Move to trash" onClick={async () => {
        await api.post('/photos/trash', { ids });
        done(`${ids.length} moved to trash`, { label: 'Undo', onClick: async () => { await api.post('/photos/restore', { ids }); refresh(); } });
      }} />}
    </div>
  );
}

export function AlbumPicker() {
  const { albumPicker, setAlbumPicker, notify, refresh } = useApp();
  const nav = useNavigate();
  const [albums, setAlbums] = useState(null);
  const [title, setTitle] = useState('');
  useEffect(() => { if (albumPicker) { setAlbums(null); setTitle(''); api.get('/albums').then(setAlbums); } }, [albumPicker]);
  if (!albumPicker) return null;
  const close = () => setAlbumPicker(null);
  const add = async (a) => { const r = await api.post(`/albums/${a.id}/items`, { ids: albumPicker }); close(); refresh(); notify(`Added ${r.added} to “${a.title}”`, { label: 'View', onClick: () => nav(`/albums/${a.id}`) }); };
  const create = async () => { const a = await api.post('/albums', { title: title.trim() || 'Untitled album', ids: albumPicker }); close(); refresh(); nav(`/albums/${a.id}`); };
  return (
    <Modal open onClose={close} title="Add to" width={440} footer={<Button variant="text" onClick={close}>Cancel</Button>}>
      <div className="flex gap-2 mb-3">
        <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} placeholder="New album title"
          className="flex-1 h-11 px-4 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
        <Button onClick={create}><Icon name="add" size={18} />New album</Button>
      </div>
      {!albums ? <Spinner /> : (
        <ul className="max-h-80 overflow-y-auto scroll-thin -mx-2">
          {albums.map((a) => (
            <li key={a.id}><button type="button" onClick={() => add(a)} className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-hover text-left">
              {a.cover ? <img src={a.cover} alt="" className="w-12 h-12 rounded-lg object-cover" /> : <span className="w-12 h-12 rounded-lg bg-chip grid place-items-center"><Icon name="album" /></span>}
              <span><span className="block text-sm">{a.title}</span><span className="block text-xs text-fg2">{a.count} item{a.count === 1 ? '' : 's'}</span></span>
            </button></li>
          ))}
          {!albums.length && <li className="text-sm text-fg2 p-2">No albums yet — name one above.</li>}
        </ul>
      )}
    </Modal>
  );
}

export function BackupPanel() {
  const { backup, setBackup } = useApp();
  const [min, setMin] = useState(false);
  if (!backup) return null;
  const n = (s) => backup.items.filter((i) => i.status === s).length;
  const left = n('queued') + n('uploading') + n('checking');
  const title = backup.phase === 'checking' ? `Checking ${backup.items.length} item${backup.items.length === 1 ? '' : 's'}…`
    : left ? `Uploading ${left} item${left === 1 ? '' : 's'}` : `${n('done')} added${n('skipped') ? ` · ${n('skipped')} already backed up` : ''}${n('error') ? ` · ${n('error')} failed` : ''}`;
  const total = backup.items.reduce((s, i) => s + i.size, 0);
  const sent = backup.items.reduce((s, i) => s + (i.status === 'done' || i.status === 'skipped' ? i.size : i.loaded), 0);
  return (
    <div className="fixed right-4 bottom-4 z-[140] w-[min(360px,calc(100vw-32px))] rounded-2xl bg-surface shadow-[0_4px_8px_3px_rgba(0,0,0,.15),0_1px_3px_rgba(0,0,0,.3)] overflow-hidden">
      <div className="flex items-center gap-1 h-14 pl-5 pr-2 bg-chip">
        <span className="flex-1 text-sm font-medium">{title}</span>
        <IconButton icon={min ? 'collapse' : 'expand'} label={min ? 'Expand' : 'Minimize'} onClick={() => setMin((m) => !m)} />
        {!left && <IconButton icon="close" label="Close" onClick={() => setBackup(null)} />}
      </div>
      <div className="h-1 bg-line"><div className="h-full brand-grad transition-all" style={{ width: `${total ? (sent / total) * 100 : 0}%` }} /></div>
      {!min && (
        <ul className="max-h-60 overflow-y-auto scroll-thin py-1">
          {backup.items.map((i) => (
            <li key={i.id} className="flex items-center gap-3 px-5 h-10 text-sm">
              <span className="flex-1 truncate">{i.name}</span>
              <span className="text-xs text-fg2 shrink-0">{{ checking: 'Checking', queued: 'Waiting', uploading: `${Math.round((i.loaded / Math.max(1, i.size)) * 100)}%`, done: 'Added', skipped: 'Already backed up', error: 'Failed' }[i.status]}</span>
              {i.status === 'done' && <Icon name="checkCircle" size={18} className="text-[#22a06b]" />}
              {i.status === 'error' && <span title={i.error}><Icon name="error" size={18} className="text-danger" /></span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
