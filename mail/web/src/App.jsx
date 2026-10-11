import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useNavigate, useParams } from 'react-router-dom';
import { AppProvider, useApp } from './lib/app.jsx';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import ThreadList from './components/ThreadList.jsx';
import ThreadView from './components/ThreadView.jsx';
import { ComposeDock } from './components/Composer.jsx';
import Settings, { ShortcutsHelp } from './components/Settings.jsx';
import { Toast, Spinner } from './components/ui.jsx';
import Icon, { Logo } from './components/Icons.jsx';

const FOLDERS = ['inbox', 'starred', 'important', 'sent', 'drafts', 'all', 'spam', 'trash'];

function Mailbox() {
  const { folder: f, labelId, q, threadId } = useParams();
  const nav = useNavigate();
  const folder = FOLDERS.includes(f) ? f : 'inbox';
  const base = labelId ? `/label/${labelId}` : q !== undefined ? `/search/${encodeURIComponent(q)}` : `/mail/${folder}`;
  const query = q !== undefined ? decodeURIComponent(q) : null;
  if (f && !FOLDERS.includes(f)) return <Navigate to="/mail/inbox" replace />;
  return threadId
    ? <ThreadView key={threadId} threadId={threadId} folder={labelId || query ? 'all' : folder} back={() => nav(base)} />
    : <ThreadList folder={folder} labelId={labelId} q={query} basePath={base} />;
}

function Layout() {
  const { me, compose } = useApp();
  const [mobile, setMobile] = useState(window.innerWidth < 1024);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 1024); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  useEffect(() => {
    const k = (e) => { if (e.key === 'c' && !e.ctrlKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) { e.preventDefault(); compose(); } };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [compose]);
  // mailto: links handed to the app (navigator.registerProtocolHandler) land on /compose?to=…
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    if (location.pathname === '/compose' || p.get('to')) {
      const to = (p.get('to') || '').replace(/^mailto:/, '');
      compose({ to: to ? [{ address: to.split('?')[0], name: '' }] : [], subject: p.get('subject') || '' });
      history.replaceState(null, '', '/mail/inbox');
    }
  }, [compose]);

  if (me.loading) return <div className="h-full grid place-items-center"><Spinner size={40} /></div>;
  if (!me.mailbox) return <SignIn />;
  return (
    <div className="h-full flex flex-col">
      <Header />
      <div className="flex-1 flex min-h-0">
        <Sidebar mobile={mobile} />
        <main className="flex-1 min-w-0 bg-surface sm:rounded-2xl sm:mr-4 sm:mb-4 overflow-hidden flex flex-col">
          <Outlet />
        </main>
        {mobile && (
          <button type="button" onClick={() => compose()} className="fixed right-4 bottom-6 z-50 flex items-center gap-3 h-14 pl-4 pr-5 rounded-2xl bg-compose brand-grad text-compose-fg font-medium shadow-[0_4px_8px_3px_rgba(0,0,0,.15),0_1px_3px_rgba(0,0,0,.3)]">
            <Icon name="edit" size={22} />Compose
          </button>
        )}
      </div>
      <ComposeDock />
      <Settings />
      <ShortcutsHelp />
      <Toast />
    </div>
  );
}

function SignIn() {
  return (
    <div className="relative h-full overflow-auto grid place-items-center p-6 text-center text-[#E6EFFF] bg-[#1A1F3D]">
      <div className="absolute inset-0 bg-[url(/brand/torii-scene.jpg)] bg-cover bg-center scale-105 blur-[2px]" aria-hidden="true" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#1A1F3D]/40 via-[#1A1F3D]/60 to-[#1A1F3D]/95" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-5 max-w-md">
        <img src="/brand/emblem.svg" width="96" height="96" alt="" />
        <div className="text-4xl flex items-center"><span className="wm">Mirai</span><span className="wm-kanji -ml-1 mr-3" lang="ja">未<br />来</span></div>
        <div className="font-head font-light text-2xl -mt-3">Mail</div>
        <p className="font-head text-xs tracking-[.3em] uppercase text-[#c9d4ff]">Your inbox. Reimagined.</p>
        <p className="text-[#d5ddff]">Every Mirai Account comes with its own address. Sign in once and use it across Mail, Tsunami and every Mirai app.</p>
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
          <Route element={<Layout />}>
            <Route index element={<Navigate to="/mail/inbox" replace />} />
            <Route path="compose" element={<Navigate to="/mail/inbox" replace />} />
            <Route path="mail/:folder" element={<Mailbox />} />
            <Route path="mail/:folder/:threadId" element={<Mailbox />} />
            <Route path="label/:labelId" element={<Mailbox />} />
            <Route path="label/:labelId/:threadId" element={<Mailbox />} />
            <Route path="search/:q" element={<Mailbox />} />
            <Route path="search/:q/:threadId" element={<Mailbox />} />
            <Route path="*" element={<Navigate to="/mail/inbox" replace />} />
          </Route>
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
