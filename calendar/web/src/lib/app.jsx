import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { visibleRange, startOfDay } from './dates.js';

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

function applyTheme(t) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#12162e' : '#f3f5fd');
}

export function AppProvider({ children }) {
  const [me, setMe] = useState({ loading: true });
  const [calendars, setCalendars] = useState([]);
  const [events, setEvents] = useState([]);
  const [view, setViewState] = useState(() => { try { return localStorage.getItem('mcal-view') || (window.innerWidth < 640 ? 'schedule' : 'week'); } catch { return 'week'; } });
  // ?date=YYYY-MM-DD (links from reminder notifications) opens that day.
  const [date, setDate] = useState(() => {
    const q = new URLSearchParams(location.search).get('date');
    const m = q && /^(\d{4})-(\d{2})-(\d{2})$/.exec(q);
    return startOfDay(m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date());
  });
  const [toast, setToast] = useState(null);
  const [version, setVersion] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 1024);
  const [theme, setThemeState] = useState(() => { try { return localStorage.getItem('mcalendar-theme') || 'system'; } catch { return 'system'; } });
  const [editor, setEditor] = useState(null);   // event being created/edited in the full editor
  const [popover, setPopover] = useState(null); // { event, rect } or { draft, rect }
  const [dialog, setDialog] = useState(null);   // settings / calendar dialogs
  const toastTimer = useRef();

  const loadMe = useCallback(() => api.get('/me').then((d) => setMe({ loading: false, ...d })).catch(() => setMe({ loading: false, user: null })), []);
  const loadCalendars = useCallback(() => api.get('/calendars').then(setCalendars).catch(() => {}), []);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => { if (me.user) loadCalendars(); }, [me.user, loadCalendars, version]);

  // The server keeps a time zone for floating times and invitations; default it to this device's.
  useEffect(() => {
    if (!me.user || me.settings?.tzAutoSet) return;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    api.patch('/settings', { timezone: tz, tzAutoSet: true }).then(loadMe).catch(() => {});
  }, [me.user, me.settings, loadMe]);

  const weekStart = me.settings?.weekStart ?? 0;
  const [from, to] = useMemo(() => visibleRange(view, date, weekStart), [view, date, weekStart]);
  useEffect(() => {
    if (!me.user) return;
    let alive = true;
    api.get(`/events?start=${from.getTime() - 864e5}&end=${to.getTime() + 864e5}`).then((e) => alive && setEvents(e)).catch(() => {});
    return () => { alive = false; };
  }, [me.user, from, to, version]);

  useEffect(() => {
    applyTheme(theme);
    try { localStorage.setItem('mcalendar-theme', theme); } catch { /* */ }
    if (theme !== 'system') return undefined;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);

  // Reminders while the tab is open (phones and desktop apps remind on their own through CalDAV).
  const notified = useRef(new Set());
  useEffect(() => {
    if (!me.user || !('Notification' in window)) return undefined;
    const tick = () => {
      if (Notification.permission !== 'granted') return;
      const t = Date.now();
      for (const e of events) for (const m of e.reminders || []) {
        const at = e.start - m * 60e3;
        const key = `${e.id}|${e.start}|${m}`;
        if (at <= t && at > t - 120e3 && !notified.current.has(key)) {
          notified.current.add(key);
          new Notification(e.title || '(No title)', { body: m ? `In ${m} minutes` : 'Starting now', icon: '/favicon.svg' });
        }
      }
    };
    const iv = setInterval(tick, 30e3); tick();
    return () => clearInterval(iv);
  }, [events, me.user]);

  const notify = useCallback((message, action, ms = 6000) => {
    clearTimeout(toastTimer.current);
    setToast({ message, action, id: Date.now() });
    if (ms) toastTimer.current = setTimeout(() => setToast(null), ms);
  }, []);
  const setView = useCallback((v) => { setViewState(v); try { localStorage.setItem('mcal-view', v); } catch { /* */ } }, []);

  const hidden = useMemo(() => new Set(calendars.filter((c) => c.hidden).map((c) => c.id)), [calendars]);
  const visible = useMemo(() => events.filter((e) => !hidden.has(e.calendar_id)), [events, hidden]);
  const colorOf = useCallback((e) => calendars.find((c) => c.id === e.calendar_id)?.color || e.color || '#4b55c9', [calendars]);

  const value = useMemo(() => ({
    me, loadMe, calendars, loadCalendars, events: visible, view, setView, date, setDate, from, to, weekStart, toast, setToast, notify,
    version, refresh, sidebarOpen, setSidebarOpen, theme, setTheme: setThemeState, editor, setEditor, popover, setPopover, dialog, setDialog, colorOf,
  }), [me, loadMe, calendars, loadCalendars, visible, view, setView, date, from, to, weekStart, toast, notify, version, refresh, sidebarOpen, theme, editor, popover, dialog, colorOf]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
