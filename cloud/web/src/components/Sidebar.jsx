import { useRef } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import Icon from './Icons.jsx';
import { Menu } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { bytes } from '../lib/format.js';

const NAV = [
  ['/drive', 'myDrive', 'My Drive'],
  ['/shared', 'shared', 'Shared with me'],
  ['/recent', 'recent', 'Recent'],
  ['/starred', 'star', 'Starred'],
  ['/trash', 'trash', 'Trash'],
];

/** The "+ New" menu; `folderId` is where new things go. */
export function NewButton({ folderId, canWrite = true, compact }) {
  const { upload, setDialog } = useApp();
  const fileInput = useRef(null);
  const dirInput = useRef(null);
  return (
    <>
      <Menu width={260} trigger={({ toggle }) => (
        <button type="button" onClick={toggle} disabled={!canWrite}
          className={`flex items-center gap-3 h-14 pl-4 pr-6 rounded-2xl bg-new shadow-[0_1px_2px_rgba(0,0,0,.3),0_1px_3px_1px_rgba(0,0,0,.15)] hover:shadow-[0_1px_3px_rgba(0,0,0,.3),0_4px_8px_3px_rgba(0,0,0,.15)] text-sm font-medium disabled:opacity-50 ${compact ? '' : 'ml-2'}`}>
          <Icon name="add" size={24} />New
        </button>
      )} items={[
        { label: 'New folder', icon: 'newFolder', onClick: () => setDialog({ type: 'newFolder', parent: folderId }) },
        { divider: true },
        { label: 'File upload', icon: 'upload', onClick: () => fileInput.current.click() },
        { label: 'Folder upload', icon: 'folderUpload', onClick: () => dirInput.current.click() },
      ]} />
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => { upload(e.target.files, folderId); e.target.value = ''; }} />
      <input ref={dirInput} type="file" hidden webkitdirectory="" directory="" onChange={(e) => { upload(e.target.files, folderId); e.target.value = ''; }} />
    </>
  );
}

export default function Sidebar({ mobile, folderId, canWrite }) {
  const { sidebarOpen, setSidebarOpen, storage, me } = useApp();
  const nav = useNavigate();
  if (!sidebarOpen) return null;
  const pct = storage ? Math.min(100, (storage.used / storage.quota) * 100) : 0;
  const body = (
    <aside className={`${mobile ? 'fixed inset-y-0 left-0 z-[120] bg-bg shadow-2xl pt-3' : 'shrink-0'} w-[256px] flex flex-col pr-2 overflow-y-auto scroll-thin`}>
      <div className="py-2 mb-2"><NewButton folderId={folderId} canWrite={canWrite} /></div>
      <nav>
        {NAV.map(([to, icon, label]) => (
          <NavLink key={to} to={to} onClick={() => mobile && setSidebarOpen(false)}
            className={({ isActive }) => `flex items-center gap-4 h-8 pl-6 pr-3 rounded-full text-sm ${isActive ? 'bg-nav font-semibold' : 'hover:bg-hover'}`}>
            <Icon name={icon} size={20} />{label}
          </NavLink>
        ))}
        {me.photosUrl && (
          <a href={me.photosUrl} className="flex items-center gap-4 h-8 pl-6 pr-3 rounded-full text-sm hover:bg-hover mt-2">
            <Icon name="photos" size={20} />{me.brand} Photos<Icon name="openNew" size={14} className="text-muted ml-auto" />
          </a>
        )}
      </nav>
      <button type="button" onClick={() => { nav('/storage'); if (mobile) setSidebarOpen(false); }} className="mt-4 mx-3 px-3 py-2 rounded-xl hover:bg-hover text-left">
        <div className="flex items-center gap-3 text-sm"><Icon name="cloud" size={20} />Storage{storage && pct > 90 && <span className="text-danger ml-auto">{Math.round(pct)}% full</span>}</div>
        <div className="mt-2 h-1 rounded-full bg-line overflow-hidden"><div className={`h-full rounded-full ${pct > 90 ? 'bg-danger' : 'brand-grad'}`} style={{ width: `${Math.max(1, pct)}%` }} /></div>
        <div className="text-xs text-fg2 mt-1.5">{storage ? `${bytes(storage.used)} of ${bytes(storage.quota, 0)} used` : '…'}</div>
      </button>
    </aside>
  );
  if (!mobile) return body;
  return (
    <>
      <div className="fixed inset-0 bg-black/40 z-[110]" onClick={() => setSidebarOpen(false)} />
      {body}
    </>
  );
}
