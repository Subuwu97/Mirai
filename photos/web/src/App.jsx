import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { AppProvider, useApp } from './lib/app.jsx';
import { Header, Sidebar, AlbumPicker, BackupPanel, UploadButton } from './components/Chrome.jsx';
import Viewer from './components/Viewer.jsx';
import Icon from './components/Icons.jsx';
import { Toast, Spinner } from './components/ui.jsx';
import { Timeline, Explore, Person, Place, Albums, Album, Search, Trash, SharedAlbum } from './pages/Pages.jsx';

function Layout() {
  const { me, setViewer, upload } = useApp();
  const loc = useLocation();
  const [mobile, setMobile] = useState(window.innerWidth < 1024);
  const [drop, setDrop] = useState(false);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 1024); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  useEffect(() => { setViewer(null); }, [loc.pathname, setViewer]);
  if (me.loading) return <div className="h-full grid place-items-center"><Spinner size={40} /></div>;
  if (!me.user) return <SignIn brand={me.brand} />;
  return (
    <div className="h-full flex flex-col"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrop(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDrop(false); }}
      onDrop={(e) => { e.preventDefault(); setDrop(false); if (e.dataTransfer.files.length) upload(e.dataTransfer.files); }}>
      <Header />
      <div className="flex-1 flex min-h-0">
        <Sidebar mobile={mobile} />
        <main className="flex-1 min-w-0 bg-surface sm:rounded-2xl sm:mr-4 sm:mb-4 overflow-y-auto scroll-thin relative">
          <Outlet />
        </main>
      </div>
      {mobile && <div className="fixed right-4 bottom-6 z-50"><UploadButton className="h-14 px-5 rounded-2xl brand-grad font-medium shadow-lg flex items-center gap-2"><span className="flex items-center gap-2"><Icon name="backup" size={22} />Back up</span></UploadButton></div>}
      {drop && <div className="fixed inset-3 z-[160] rounded-3xl border-2 border-accent bg-accent/10 grid place-items-center pointer-events-none"><div className="px-6 py-3 rounded-full bg-accent text-accent-fg shadow-lg flex items-center gap-2"><Icon name="upload" />Drop photos and videos to upload</div></div>}
      <Viewer />
      <AlbumPicker />
      <BackupPanel />
      <Toast />
    </div>
  );
}

function SignIn({ brand = 'Mirai' }) {
  return (
    <div className="relative h-full overflow-auto grid place-items-center p-6 text-center text-[#E6EFFF] bg-[#1A1F3D]">
      <div className="absolute inset-0 bg-[url(/brand/girl.jpg)] bg-cover bg-center scale-105 blur-[2px]" aria-hidden="true" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#1A1F3D]/40 via-[#1A1F3D]/60 to-[#1A1F3D]/95" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-5 max-w-md">
        <img src="/favicon.svg" width="96" height="96" alt="" />
        <div className="text-4xl flex items-center"><span className="wm">{brand}</span>{brand === 'Mirai' && <span className="wm-kanji -ml-1 mr-3" lang="ja">未<br />来</span>}</div>
        <div className="font-head font-light text-2xl -mt-3">Photos</div>
        <p className="font-head text-xs tracking-[.3em] uppercase text-[#c9d4ff]">Every memory, in one place.</p>
        <p className="text-[#d5ddff]">Back up your phone, relive your photos by date, place and the people in them, and share albums with a link.</p>
        <a href={`/auth/login?return=${encodeURIComponent(location.pathname)}`} className="mt-2 h-12 w-64 rounded-full brand-grad font-head font-semibold tracking-wide grid place-items-center shadow-[0_4px_24px_rgba(180,156,255,.45)] hover:brightness-105">Sign in</a>
      </div>
    </div>
  );
}

function Public() {
  return <><Outlet /><Viewer /></>;
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route element={<Public />}><Route path="share/:token" element={<SharedAlbum />} /></Route>
          <Route element={<Layout />}>
            <Route index element={<Timeline />} />
            <Route path="favorites" element={<Timeline filter="favorites" />} />
            <Route path="archive" element={<Timeline filter="archived" />} />
            <Route path="explore" element={<Explore />} />
            <Route path="people/:id" element={<Person />} />
            <Route path="places/:country/:city" element={<Place />} />
            <Route path="albums" element={<Albums />} />
            <Route path="albums/:id" element={<Album />} />
            <Route path="search" element={<Search />} />
            <Route path="trash" element={<Trash />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
