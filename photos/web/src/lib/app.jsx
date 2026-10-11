import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, putFile } from './api.js';
import { startFaceIndexer } from './faces.js';
import { takeSharedFiles } from '../../../../shared/web/pwa.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#12162e' : '#f3f5fd');
}

/** SHA-256 of a file (skipped for very large videos, which the server dedupes after upload). */
async function sha256(file) {
  if (!crypto.subtle || file.size > 256 * 1024 * 1024) return null;
  const buf = await file.arrayBuffer();
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let seq = 0;

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true });
  const [toast, setToast] = useState(null);
  const [version, setVersion] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('mp-theme') || 'system'; } catch { return 'system'; } });
  const [viewer, setViewer] = useState(null); // { items, index, context }
  const [albumPicker, setAlbumPicker] = useState(null); // ids[]
  const [backup, setBackup] = useState(null); // { items: [{id,name,size,status,loaded}], phase }
  const [faces, setFaces] = useState({ running: false, left: 0 });
  const [peopleVersion, setPeopleVersion] = useState(0); // bumps when new faces are grouped (People pages reload; the timeline doesn't)
  const toastTimer = useRef();

  const loadMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, user: null })), []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => { loadMe(); }, [loadMe]);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('mp-theme', theme); } catch { /* */ }
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);

  // Face grouping runs quietly in the background while Photos is open (unless turned off in settings).
  const facesOn = me.user && me.user.settings?.faces !== false;
  useEffect(() => {
    if (!facesOn) return undefined;
    return startFaceIndexer({ onProgress: setFaces, onFound: () => setPeopleVersion((v) => v + 1) });
  }, [facesOn]);

  const notify = useCallback((message, action, ms = 6000) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, id: Date.now() });
    if (ms) toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);

  /** Uploads photos and videos, skipping anything already backed up (same content). */
  const upload = useCallback(async (fileList, { albumId } = {}) => {
    const files = Array.from(fileList).filter((f) => /^(image|video)\//.test(f.type) || /\.(heic|heif|dng|mov|mp4|m4v|jpg|jpeg|png|webp)$/i.test(f.name));
    if (!files.length) return notify('Choose photos or videos to upload.');
    const items = files.map((f) => ({ id: ++seq, file: f, name: f.name, size: f.size, loaded: 0, status: 'checking' }));
    const patch = (id, p) => setBackup((b) => b && ({ ...b, items: b.items.map((i) => (i.id === id ? { ...i, ...p } : i)) }));
    setBackup({ items, phase: 'checking' });
    // 1. Find out what the server already has.
    for (const it of items) it.sha = await sha256(it.file).catch(() => null);
    const { have } = await api.post('/backup/check', { items: items.map((i) => ({ sha256: i.sha, size: i.size })) }).catch(() => ({ have: [] }));
    have.forEach((i) => { items[i].status = 'skipped'; });
    setBackup({ items: items.map((i) => ({ ...i, status: i.status === 'skipped' ? 'skipped' : 'queued' })), phase: 'uploading' });
    // 2. Upload the rest, three at a time.
    const queue = items.filter((i) => i.status !== 'skipped');
    const added = [];
    const worker = async () => {
      for (let it = queue.shift(); it; it = queue.shift()) {
        patch(it.id, { status: 'uploading' });
        try {
          const qs = new URLSearchParams({ name: it.name, mtime: String(it.file.lastModified || '') });
          const r = await putFile(`/api/upload?${qs}`, it.file, (loaded) => patch(it.id, { loaded })).promise;
          added.push(r.id);
          patch(it.id, { status: r.duplicate ? 'skipped' : 'done', loaded: it.size });
        } catch (e) { patch(it.id, { status: 'error', error: e.message }); }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (albumId && added.length) await api.post(`/albums/${albumId}/items`, { ids: added }).catch(() => {});
    setBackup((b) => b && { ...b, phase: 'done' });
    refresh();
    loadMe();
  }, [notify, refresh, loadMe]);

  // Photos and videos shared to the installed app from the phone's share sheet are backed up.
  useEffect(() => {
    if (!me.user) return;
    takeSharedFiles().then((r) => { if (r?.files.length) upload(r.files); }).catch(() => {});
  }, [me.user]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => ({
    me, loadMe, toast, setToast, notify, version, refresh, sidebarOpen, setSidebarOpen, theme, setTheme: setThemeState,
    viewer, setViewer, albumPicker, setAlbumPicker, backup, setBackup, upload, faces, peopleVersion,
  }), [me, loadMe, toast, notify, version, refresh, sidebarOpen, theme, viewer, albumPicker, backup, upload, faces, peopleVersion]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
