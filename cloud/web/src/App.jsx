import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useNavigate, useParams, useLocation } from 'react-router-dom';
import { AppProvider, useApp } from './lib/app.jsx';
import Header from './components/Header.jsx';
import Sidebar, { NewButton } from './components/Sidebar.jsx';
import Preview from './components/Preview.jsx';
import Dialogs from './components/Dialogs.jsx';
import Uploads from './components/Uploads.jsx';
import Browser from './pages/Browser.jsx';
import Storage from './pages/Storage.jsx';
import PublicShare from './pages/PublicShare.jsx';
import { Toast, Spinner } from './components/ui.jsx';
import { api } from './lib/api.js';

function Layout() {
  const { me, setPreview } = useApp();
  const loc = useLocation();
  const [mobile, setMobile] = useState(window.innerWidth < 1024);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 1024); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  // Leaving a page closes the viewer, unless the navigation asked to open a file (/file/:id links).
  useEffect(() => { setPreview(loc.state?.open ? { items: [loc.state.open], index: 0 } : null); }, [loc.pathname, loc.state, setPreview]);
  if (me.loading) return <div className="h-full grid place-items-center"><Spinner size={40} /></div>;
  if (!me.user) return <SignIn name={me.cloudName} />;
  const folderId = loc.pathname.startsWith('/folders/') ? loc.pathname.split('/')[2] : 'root';
  return (
    <div className="h-full flex flex-col">
      <Header />
      <div className="flex-1 flex min-h-0">
        <Sidebar mobile={mobile} folderId={folderId} canWrite />
        <main className="flex-1 min-w-0 bg-surface sm:rounded-2xl sm:mr-4 sm:mb-4 overflow-hidden flex flex-col">
          <Outlet />
        </main>
        {mobile && <div className="fixed right-4 bottom-6 z-50"><NewButton folderId={folderId} compact /></div>}
      </div>
      <Preview />
      <Dialogs />
      <Uploads />
      <Toast />
    </div>
  );
}

/** /file/:id — opens a file's preview inside its folder (used by links from Mirai Photos and elsewhere). */
function OpenFile() {
  const { id } = useParams();
  const nav = useNavigate();
  useEffect(() => {
    api.get(`/files/${id}`).then((f) => {
      const parent = f.path.length > 1 ? f.path[f.path.length - 2].id : 'root';
      nav(parent === 'shared' ? '/shared' : `/folders/${parent}`, { replace: true, state: { open: f } });
    }).catch(() => nav('/drive', { replace: true }));
  }, [id, nav]);
  return <div className="h-full grid place-items-center"><Spinner /></div>;
}

function SignIn({ name = 'Minami Cloud' }) {
  return (
    <div className="relative h-full overflow-auto grid place-items-center p-6 text-center text-[#E6EFFF] bg-[#1A1F3D]">
      <div className="absolute inset-0 bg-[url(/brand/city.jpg)] bg-cover bg-center scale-105 blur-[2px]" aria-hidden="true" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#1A1F3D]/40 via-[#1A1F3D]/60 to-[#1A1F3D]/95" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-5 max-w-md">
        <img src="/brand/icon-cloud.svg" width="96" height="96" alt="" />
        <div className="text-4xl"><span className="wm">{name.split(' ')[0]}</span></div>
        <div className="font-head font-light text-2xl -mt-3">{name.split(' ').slice(1).join(' ') || 'Cloud'}</div>
        <p className="font-head text-xs tracking-[.3em] uppercase text-[#c9d4ff]">Your data. Your space.</p>
        <p className="text-[#d5ddff]">Keep files and folders in one place, share them with a link, and open them from any computer or phone.</p>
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
          <Route path="s/:token" element={<PublicShare />} />
          <Route element={<Layout />}>
            <Route index element={<Navigate to="/drive" replace />} />
            <Route path="drive" element={<Browser mode="folder" />} />
            <Route path="folders/:id" element={<Browser mode="folder" />} />
            <Route path="shared" element={<Browser mode="shared" />} />
            <Route path="recent" element={<Browser mode="recent" />} />
            <Route path="starred" element={<Browser mode="starred" />} />
            <Route path="trash" element={<Browser mode="trash" />} />
            <Route path="search" element={<Browser mode="search" />} />
            <Route path="storage" element={<Storage />} />
            <Route path="file/:id" element={<OpenFile />} />
            <Route path="*" element={<Navigate to="/drive" replace />} />
          </Route>
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
