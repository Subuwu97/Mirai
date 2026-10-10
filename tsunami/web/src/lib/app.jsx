import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, loginUrl } from './api.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0f0f0f' : '#ffffff');
}

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true, user: null, channel: null });
  const [cfg, setCfg] = useState({ categories: [], accountsUrl: '' });
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('tsu-theme') || 'system'; } catch { return 'system'; } });
  const [toast, setToast] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1312);
  const [uploadOpen, setUploadOpen] = useState(false);
  const toastTimer = useRef();

  const refreshMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, user: null })), []);
  useEffect(() => { refreshMe(); api.get('/config').then(setCfg).catch(() => {}); }, [refreshMe]);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('tsu-theme', theme); } catch { /* ignore */ }
    if (theme !== 'system') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);

  const notify = useCallback((message, action) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, id: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  /** Run fn if signed in, otherwise send the user through the account sign-in. */
  const requireLogin = useCallback((fn) => (...args) => {
    if (!me.user) { window.location.href = loginUrl(); return; }
    return fn(...args);
  }, [me.user]);

  const value = useMemo(() => ({
    me, refreshMe, cfg, theme, setTheme: setThemeState, notify, toast, setToast, requireLogin,
    sidebarOpen, setSidebarOpen, uploadOpen, setUploadOpen,
  }), [me, refreshMe, cfg, theme, notify, toast, requireLogin, sidebarOpen, uploadOpen]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Tiny data hook: const { data, loading, error, reload, setData } = useFetch('/feed'). */
export function useFetch(url, deps = []) {
  const [state, setState] = useState({ data: null, loading: !!url, error: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) { setState({ data: null, loading: false, error: null }); return; }
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    api.get(url).then((data) => alive && setState({ data, loading: false, error: null }))
      .catch((error) => alive && setState({ data: null, loading: false, error }));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, n, ...deps]);
  return { ...state, reload: () => setN((x) => x + 1), setData: (fn) => setState((s) => ({ ...s, data: typeof fn === 'function' ? fn(s.data) : fn })) };
}

/** Infinite list: pages via ?page=N, loads more when the sentinel scrolls into view. */
export function usePaged(url) {
  const [items, setItems] = useState([]);
  const [extra, setExtra] = useState(null);
  const [page, setPage] = useState(0);
  const [next, setNext] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const sentinel = useRef(null);

  useEffect(() => { setItems([]); setExtra(null); setPage(0); setNext(0); setError(null); }, [url]);

  useEffect(() => {
    if (!url || next === null || page !== next) return;
    let alive = true;
    setLoading(true);
    const sep = url.includes('?') ? '&' : '?';
    api.get(`${url}${sep}page=${page}`).then((d) => {
      if (!alive) return;
      setItems((xs) => (page === 0 ? d.items : [...xs, ...d.items]));
      if (page === 0) setExtra(d);
      setNext(d.next);
    }).catch((e) => alive && setError(e)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [url, page, next]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && !loading && next !== null && next > page) setPage(next);
    }, { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loading, next, page]);

  return { items, setItems, extra, loading, error, done: next === null, sentinel };
}
