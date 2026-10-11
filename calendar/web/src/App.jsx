import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppProvider, useApp } from './lib/app.jsx';
import { Header, Sidebar, Settings } from './components/Chrome.jsx';
import { TimeGrid, MonthView, ScheduleView, weekDays } from './components/Views.jsx';
import { Popover, Editor, Dialogs, whenText } from './components/Event.jsx';
import Icon from './components/Icons.jsx';
import { Toast, Spinner } from './components/ui.jsx';
import { api } from './lib/api.js';
import { startOfDay } from './lib/dates.js';

function Calendar() {
  const { view, date, from, weekStart } = useApp();
  if (view === 'month') return <MonthView start={from} />;
  if (view === 'schedule') return <ScheduleView start={startOfDay(date)} />;
  return <TimeGrid days={weekDays(view, date, weekStart)} />;
}

function Search() {
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const { setPopover, colorOf, version } = useApp();
  const [r, setR] = useState(null);
  useEffect(() => { setR(null); api.get(`/search?q=${encodeURIComponent(q)}`).then(setR); }, [q, version]);
  return (
    <div className="h-full overflow-y-auto scroll-thin p-4">
      <h2 className="text-lg mb-3">Results for “{q}”</h2>
      {!r ? <Spinner /> : !r.length ? <p className="text-fg2">No events match.</p> : r.map((e) => (
        <button type="button" key={`${e.id}${e.start}`} onClick={(ev) => setPopover({ event: e, rect: ev.currentTarget.getBoundingClientRect() })} className="w-full flex items-center gap-4 p-3 rounded-lg hover:bg-hover text-left">
          <span className="w-3 h-3 rounded-full" style={{ background: colorOf(e) }} />
          <span className="flex-1 min-w-0"><span className="block truncate">{e.title || '(No title)'}</span><span className="block text-xs text-fg2">{whenText(e)}</span></span>
        </button>
      ))}
    </div>
  );
}

/** /event/:id — links from Mail ("View in Calendar") jump to the event's day and open it. */
function OpenEvent() {
  const { id } = useParams();
  const nav = useNavigate();
  const { setDate, setPopover } = useApp();
  useEffect(() => {
    api.get(`/events/${id}`).then((e) => {
      setDate(startOfDay(new Date(e.start)));
      nav('/', { replace: true });
      setPopover({ event: e, rect: { left: window.innerWidth / 2 - 224, top: 120, width: 0 } });
    }).catch(() => nav('/', { replace: true }));
  }, [id, nav, setDate, setPopover]);
  return <div className="h-full grid place-items-center"><Spinner /></div>;
}

function Layout({ children }) {
  const { me } = useApp();
  const [mobile, setMobile] = useState(window.innerWidth < 1024);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 1024); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  if (me.loading) return <div className="h-full grid place-items-center"><Spinner size={40} /></div>;
  if (!me.user) return <SignIn brand={me.brand} />;
  return (
    <div className="h-full flex flex-col">
      <Header />
      <div className="flex-1 flex min-h-0">
        <Sidebar mobile={mobile} />
        <main className="flex-1 min-w-0 bg-surface sm:rounded-2xl sm:mr-4 sm:mb-4 overflow-hidden">{children}</main>
      </div>
      <Popover />
      <Editor />
      <Dialogs />
      <Settings />
      <Toast />
    </div>
  );
}

function SignIn({ brand = 'Mirai' }) {
  return (
    <div className="relative h-full overflow-auto grid place-items-center p-6 text-center text-[#E6EFFF] bg-[#1A1F3D]">
      <div className="absolute inset-0 bg-[url(/brand/torii-scene.jpg)] bg-cover bg-center scale-105 blur-[2px]" aria-hidden="true" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#1A1F3D]/40 via-[#1A1F3D]/60 to-[#1A1F3D]/95" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-5 max-w-md">
        <img src="/favicon.svg" width="96" height="96" alt="" />
        <div className="text-4xl flex items-center"><span className="wm">{brand}</span>{brand === 'Mirai' && <span className="wm-kanji -ml-1 mr-3" lang="ja">未<br />来</span>}</div>
        <div className="font-head font-light text-2xl -mt-3">Calendar</div>
        <p className="font-head text-xs tracking-[.3em] uppercase text-[#c9d4ff]">Your time, in sync.</p>
        <p className="text-[#d5ddff]">Plan your days, invite people from {brand} Mail, and sync with your phone, tablet and computer.</p>
        <a href={`/auth/login?return=${encodeURIComponent(location.pathname)}`} className="mt-2 h-12 w-64 rounded-full brand-grad font-head font-semibold tracking-wide grid place-items-center shadow-[0_4px_24px_rgba(180,156,255,.45)] hover:brightness-105">Sign in</a>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route path="/event/:id" element={<Layout><OpenEvent /></Layout>} />
          <Route path="/search" element={<Layout><Search /></Layout>} />
          <Route path="*" element={<Layout><Calendar /></Layout>} />
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
