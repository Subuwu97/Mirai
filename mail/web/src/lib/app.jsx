import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#111214' : '#f6f8fc');
}

let composeSeq = 0;

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true });
  const [counts, setCounts] = useState({ inbox: 0, drafts: 0, spam: 0, outbox: 0, labels: {} });
  const [labels, setLabels] = useState([]);
  const [toast, setToast] = useState(null);
  const [composers, setComposers] = useState([]); // [{key, init, minimized, maximized}]
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [version, setVersion] = useState(0); // bump to refresh lists
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('hrm-theme') || 'system'; } catch { return 'system'; } });
  const toastTimer = useRef();

  const loadMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, mailbox: null })), []);
  const refreshCounts = useCallback(() => api.get('/counts').then(setCounts).catch(() => {}), []);
  const refreshLabels = useCallback(() => api.get('/labels').then(setLabels).catch(() => {}), []);
  const refresh = useCallback(() => { setVersion((v) => v + 1); refreshCounts(); }, [refreshCounts]);

  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => {
    if (!me.mailbox) return;
    refreshCounts(); refreshLabels();
    const es = new EventSource('/api/events');
    let t;
    const bump = () => { clearTimeout(t); t = setTimeout(refresh, 250); };
    es.addEventListener('new', (e) => {
      bump();
      const d = JSON.parse(e.data);
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification(d.from, { body: d.subject, icon: '/favicon.svg' });
    });
    es.addEventListener('changed', bump);
    return () => { es.close(); clearTimeout(t); };
  }, [me.mailbox, refresh, refreshCounts, refreshLabels]);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('hrm-theme', theme); } catch { /* */ }
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);

  const notify = useCallback((message, action, ms = 6000) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, id: Date.now() });
    if (ms) toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);

  /** Bulk action on threads or messages, with Gmail-style Undo where it makes sense. */
  const act = useCallback(async ({ action, thread_ids, message_ids, folder, label_id, undo, message }) => {
    await api.post('/actions', { action, thread_ids, message_ids, folder, label_id });
    refresh();
    if (message) notify(message, undo ? { label: 'Undo', onClick: async () => { await api.post('/actions', { action: undo, thread_ids, message_ids, folder: undo === 'restore' || undo === 'notspam' ? (action === 'trash' ? 'trash' : 'spam') : 'all', label_id }); refresh(); } } : null);
  }, [refresh, notify]);

  const compose = useCallback((init = {}) => {
    setComposers((cs) => {
      if (init.draft_id && cs.some((c) => c.init.draft_id === init.draft_id)) return cs.map((c) => (c.init.draft_id === init.draft_id ? { ...c, minimized: false } : c));
      const next = [...cs.map((c) => ({ ...c, minimized: cs.length >= 2 ? true : c.minimized })), { key: ++composeSeq, init, minimized: false, maximized: false }];
      return next.slice(-3);
    });
  }, []);
  const updateComposer = useCallback((key, patch) => setComposers((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c))), []);
  const closeComposer = useCallback((key) => setComposers((cs) => cs.filter((c) => c.key !== key)), []);

  const settings = me.mailbox?.settings || {};
  const value = useMemo(() => ({
    me, loadMe, counts, refreshCounts, labels, refreshLabels, toast, setToast, notify, act, refresh, version,
    composers, compose, updateComposer, closeComposer, sidebarOpen, setSidebarOpen, settingsOpen, setSettingsOpen,
    theme, setTheme: setThemeState, settings,
  }), [me, loadMe, counts, refreshCounts, labels, refreshLabels, toast, notify, act, refresh, version, composers, compose, updateComposer, closeComposer, sidebarOpen, settingsOpen, theme, settings]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
