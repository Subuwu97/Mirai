import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#12162e' : '#f3f5fd');
}

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true });
  const [labels, setLabels] = useState({ starred: 0, labels: [] });
  const [toast, setToast] = useState(null);
  const [version, setVersion] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('mcontacts-theme') || 'system'; } catch { return 'system'; } });
  const [editing, setEditing] = useState(null); // contact being edited, or {} for new
  const toastTimer = useRef();

  const loadMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, user: null })), []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => { if (me.user) api.get('/labels').then(setLabels).catch(() => {}); }, [me.user, version]);
  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('mcontacts-theme', theme); } catch { /* */ }
    if (theme !== 'system') return undefined;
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
  const value = useMemo(() => ({ me, loadMe, labels, toast, setToast, notify, version, refresh, sidebarOpen, setSidebarOpen, theme, setTheme: setThemeState, editing, setEditing }),
    [me, loadMe, labels, toast, notify, version, refresh, sidebarOpen, theme, editing]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
