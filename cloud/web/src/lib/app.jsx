import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, putFile } from './api.js';

const Ctx = createContext(null);
import { takeSharedFiles } from '../../../../shared/web/pwa.js';
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#12162e' : '#f3f5fd');
}

let seq = 0;
const PARALLEL = 3;

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true });
  const [toast, setToast] = useState(null);
  const [version, setVersion] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [view, setViewState] = useState(() => { try { return localStorage.getItem('mc-view') || 'list'; } catch { return 'list'; } });
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('mc-theme') || 'system'; } catch { return 'system'; } });
  const [uploads, setUploads] = useState([]);
  const [dialog, setDialog] = useState(null); // { type: 'share'|'move'|'rename'|'newFolder'|'connect'|'details', ... }
  const [preview, setPreview] = useState(null); // { items, index }
  const [storage, setStorage] = useState(null);
  const toastTimer = useRef();
  const running = useRef(new Map()); // upload id -> abort()

  const loadMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, user: null })), []);
  const refreshStorage = useCallback(() => api.get('/storage').then(setStorage).catch(() => {}), []);
  const refresh = useCallback(() => { setVersion((v) => v + 1); refreshStorage(); }, [refreshStorage]);
  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => { if (me.user) refreshStorage(); }, [me.user, refreshStorage]);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('mc-theme', theme); } catch { /* */ }
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);
  const setView = useCallback((v) => { setViewState(v); try { localStorage.setItem('mc-view', v); } catch { /* */ } }, []);

  const notify = useCallback((message, action, ms = 6000) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, id: Date.now() });
    if (ms) toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);

  // ---------------------------------------------------------------- uploads

  const patchUpload = (id, p) => setUploads((us) => us.map((u) => (u.id === id ? { ...u, ...p } : u)));

  useEffect(() => {
    const active = uploads.filter((u) => u.status === 'uploading').length;
    const next = uploads.filter((u) => u.status === 'queued').slice(0, Math.max(0, PARALLEL - active));
    for (const u of next) {
      patchUpload(u.id, { status: 'uploading' });
      const qs = new URLSearchParams({ parent: u.parent, name: u.file.name, mtime: String(u.file.lastModified || ''), conflict: 'rename' });
      if (u.path) qs.set('path', u.path);
      const { promise, abort } = putFile(`/api/upload?${qs}`, u.file, (loaded) => patchUpload(u.id, { loaded }));
      running.current.set(u.id, abort);
      promise
        .then((f) => { patchUpload(u.id, { status: 'done', loaded: u.size, result: f }); setVersion((v) => v + 1); })
        .catch((e) => patchUpload(u.id, { status: e.body?.canceled ? 'canceled' : 'error', error: e.message }))
        .finally(() => running.current.delete(u.id));
    }
    if (next.length === 0 && active === 0 && uploads.length && uploads.every((u) => u.status !== 'queued')) refreshStorage();
  }, [uploads, refreshStorage]);

  /** files: File[] (with optional .relPath "dir/sub") */
  const upload = useCallback((files, parent) => {
    const list = Array.from(files).filter((f) => f && f.name);
    if (!list.length) return;
    setUploads((us) => [...us.filter((u) => u.status === 'queued' || u.status === 'uploading' || u.status === 'error'), ...list.map((file) => ({
      id: ++seq, file, name: file.name, size: file.size, loaded: 0, status: 'queued', parent: parent || 'root',
      path: (file.relPath ?? (file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(0, -1).join('/') : '')) || '',
    }))]);
  }, []);

  // Files shared to the installed app from the phone's share sheet go to My Drive.
  useEffect(() => {
    if (!me.user) return;
    takeSharedFiles().then((r) => { if (r?.files.length) { upload(r.files, 'root'); notify(`Uploading ${r.files.length} shared file${r.files.length === 1 ? '' : 's'} to My Drive`); } }).catch(() => {});
  }, [me.user]); // eslint-disable-line react-hooks/exhaustive-deps
  const cancelUpload = useCallback((id) => {
    if (id === 'all') { running.current.forEach((a) => a()); setUploads((us) => us.map((u) => (u.status === 'queued' ? { ...u, status: 'canceled' } : u))); return; }
    running.current.get(id)?.();
    setUploads((us) => us.map((u) => (u.id === id && u.status === 'queued' ? { ...u, status: 'canceled' } : u)));
  }, []);
  const retryUpload = useCallback((id) => setUploads((us) => us.map((u) => (u.id === id ? { ...u, status: 'queued', loaded: 0, error: null } : u))), []);
  const clearUploads = useCallback(() => setUploads((us) => us.filter((u) => u.status === 'queued' || u.status === 'uploading')), []);

  // ---------------------------------------------------------------- common actions

  const trash = useCallback(async (items) => {
    const ids = items.map((i) => i.id);
    await api.post('/files/trash', { ids });
    refresh();
    notify(`${items.length === 1 ? `“${items[0].name}”` : `${items.length} items`} moved to trash`, {
      label: 'Undo', onClick: async () => { await api.post('/files/restore', { ids }); refresh(); notify('Restored'); },
    });
  }, [refresh, notify]);

  const download = useCallback((items) => {
    if (items.length === 1 && !items[0].folder) { location.href = `/api/files/${items[0].id}/content?download=1`; return; }
    location.href = items.length === 1 ? `/api/files/${items[0].id}/content` : `/api/zip?ids=${items.map((i) => i.id).join(',')}`;
    notify('Preparing a zip download…');
  }, [notify]);

  const star = useCallback(async (items, on) => {
    await Promise.all(items.map((i) => api.patch(`/files/${i.id}`, { starred: on })));
    refresh();
    notify(on ? `Added to Starred` : 'Removed from Starred');
  }, [refresh, notify]);

  const copyFiles = useCallback(async (items) => {
    await api.post('/files/copy', { ids: items.map((i) => i.id) });
    refresh();
    notify(items.length === 1 ? `Copy of “${items[0].name}” created` : `${items.length} copies created`);
  }, [refresh, notify]);

  const value = useMemo(() => ({
    me, loadMe, toast, setToast, notify, version, refresh, sidebarOpen, setSidebarOpen, view, setView, theme, setTheme: setThemeState,
    uploads, upload, cancelUpload, retryUpload, clearUploads, dialog, setDialog, preview, setPreview, storage, refreshStorage,
    trash, download, star, copyFiles,
  }), [me, loadMe, toast, notify, version, refresh, sidebarOpen, view, setView, theme, uploads, upload, cancelUpload, retryUpload, clearUploads, dialog, preview, storage, refreshStorage, trash, download, star, copyFiles]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Reads files and folders dropped from the desktop, keeping folder structure in .relPath. */
export async function filesFromDrop(dt) {
  const items = Array.from(dt.items || []);
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return Array.from(dt.files || []);
  const out = [];
  const walk = async (entry, dir) => {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      f.relPath = dir;
      out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const sub = dir ? `${dir}/${entry.name}` : entry.name;
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, sub);
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}
