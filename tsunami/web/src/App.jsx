import { useRef } from 'react';
import { BrowserRouter, Routes, Route, useLocation, Navigate } from 'react-router-dom';
import { AppProvider } from './lib/app.jsx';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import UploadDialog from './components/UploadDialog.jsx';
import GlobalPlayer from './components/GlobalPlayer.jsx';
import { Toast } from './components/ui.jsx';
import Home from './pages/Home.jsx';
import Watch from './pages/Watch.jsx';
import Shorts from './pages/Shorts.jsx';
import Channel from './pages/Channel.jsx';
import LiveWatch from './pages/LiveWatch.jsx';
import Studio from './pages/Studio.jsx';
import Admin from './pages/Admin.jsx';
import NotFound from './pages/NotFound.jsx';
import { Search, Subscriptions, Channels, You, History, Playlists, Playlist, LiveDirectory } from './pages/Feeds.jsx';

function Shell() {
  const loc = useLocation();
  const root = useRef(null);
  // Like YouTube: the watch and live pages use an overlay drawer instead of a persistent guide.
  const overlay = loc.pathname === '/watch' || loc.pathname.startsWith('/live/') || loc.pathname.startsWith('/studio') || loc.pathname.startsWith('/admin');
  return (
    <div ref={root} className="min-h-screen relative">
      <Header />
      <div className="flex">
        <Sidebar overlay={overlay} />
        <main className="flex-1 min-w-0">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/watch" element={<Watch />} />
            <Route path="/shorts" element={<Shorts />} />
            <Route path="/shorts/:id" element={<Shorts />} />
            <Route path="/results" element={<Search />} />
            <Route path="/feed/subscriptions" element={<Subscriptions />} />
            <Route path="/feed/channels" element={<Channels />} />
            <Route path="/feed/you" element={<You />} />
            <Route path="/feed/library" element={<Navigate to="/feed/you" replace />} />
            <Route path="/feed/history" element={<History />} />
            <Route path="/feed/playlists" element={<Playlists />} />
            <Route path="/playlist" element={<Playlist />} />
            <Route path="/live" element={<LiveDirectory />} />
            <Route path="/live/:id" element={<LiveWatch />} />
            <Route path="/studio" element={<Studio />} />
            <Route path="/studio/:section" element={<Studio />} />
            <Route path="/admin" element={<Admin />} />
            <Route path="/admin/:section" element={<Admin />} />
            <Route path="/:atHandle" element={<Channel />} />
            <Route path="/:atHandle/:tab" element={<Channel />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </main>
      </div>
      <GlobalPlayer rootRef={root} />
      <UploadDialog />
      <Toast />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Shell />
      </AppProvider>
    </BrowserRouter>
  );
}
