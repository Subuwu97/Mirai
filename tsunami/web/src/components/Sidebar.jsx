import { NavLink, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import Icon, { Logo } from './Icons.jsx';
import { Avatar, IconButton } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { api, loginUrl } from '../lib/api.js';

function Item({ to, icon, label, exact }) {
  const loc = useLocation();
  const search = to.split('?')[1];
  const check = (isActive) => isActive && (!search || loc.search.includes(search));
  return (
    <NavLink to={to} end={exact} className={({ isActive }) =>
      `flex items-center gap-6 h-10 px-3 rounded-lg text-sm ${check(isActive) ? 'bg-chip font-medium hover:bg-chip-hover' : 'hover:bg-hover'}`}>
      {({ isActive }) => (<><Icon name={icon} filled={check(isActive)} /><span className="truncate">{label}</span></>)}
    </NavLink>
  );
}

function MiniItem({ to, icon, label }) {
  return (
    <NavLink to={to} end className="flex flex-col items-center gap-1.5 pt-4 pb-3.5 rounded-lg hover:bg-hover text-[10px]">
      {({ isActive }) => (<><Icon name={icon} filled={isActive} /><span>{label}</span></>)}
    </NavLink>
  );
}

function Full({ subs }) {
  const { me } = useApp();
  return (
    <nav className="flex flex-col px-3 pb-6 gap-0.5">
      <Item to="/" exact icon={useLocation().pathname === '/' ? 'home' : 'homeO'} label="Home" />
      <Item to="/shorts" icon="shorts" label="Shorts" />
      <Item to="/feed/subscriptions" icon="subs" label="Subscriptions" />
      <hr className="my-3 border-line" />
      <NavLink to="/feed/you" className="flex items-center gap-2 h-10 px-3 rounded-lg hover:bg-hover font-medium">You <Icon name="chevronRight" size={18} /></NavLink>
      <Item to="/feed/history" icon="history" label="History" />
      <Item to="/feed/playlists" icon="playlists" label="Playlists" />
      {me.user && <Item to="/studio/content" icon="studio" label="Your videos" />}
      {me.user?.is_staff && <Item to="/admin" icon="shield" label={me.user.role === 'moderator' ? 'Moderation' : 'Admin panel'} />}
      <Item to="/playlist?list=WL" icon="clock" label="Watch later" />
      <Item to="/playlist?list=LL" icon="like" label="Liked videos" />
      <hr className="my-3 border-line" />
      {me.user ? (
        <>
          <div className="px-3 h-10 flex items-center font-medium">Subscriptions</div>
          {subs.slice(0, 12).map((c) => (
            <NavLink key={c.id} to={`/@${c.handle}`} className={({ isActive }) => `flex items-center gap-6 h-10 px-3 rounded-lg text-sm ${isActive ? 'bg-chip' : 'hover:bg-hover'}`}>
              <Avatar src={c.avatar} name={c.name} size={24} /><span className="flex-1 truncate">{c.name}</span>
              {c.is_live && <span className="live-dot w-2 h-2 rounded-full bg-live" title="Live" />}
            </NavLink>
          ))}
          {!subs.length && <p className="px-3 text-xs text-fg2">Channels you subscribe to appear here.</p>}
          <Item to="/feed/channels" icon="subs" label="All subscriptions" />
        </>
      ) : (
        <div className="px-3 py-1 text-sm">
          <p className="mb-3">Sign in to like videos, comment, and subscribe.</p>
          <a href={loginUrl()} className="inline-flex items-center gap-1.5 h-9 pl-2 pr-3 rounded-full border border-line text-accent font-medium hover:bg-accent/10"><Icon name="account" />Sign in</a>
        </div>
      )}
      <hr className="my-3 border-line" />
      <Item to="/live" icon="live" label="Live" />
      <Item to="/studio" icon="studio" label="Tsunami Studio" />
      <p className="px-3 pt-4 text-xs text-fg2 leading-5">Tsunami · a self-hosted video platform<br />Sign-in by Mirai Account</p>
    </nav>
  );
}

/**
 * Persistent guide on wide screens (full or mini), overlay drawer on narrow screens
 * and always on the watch page — same behaviour as YouTube.
 */
export default function Sidebar({ overlay }) {
  const { me, sidebarOpen, setSidebarOpen } = useApp();
  const loc = useLocation();
  const [subs, setSubs] = useState([]);
  const [wide, setWide] = useState(() => window.innerWidth >= 1312);

  useEffect(() => {
    const on = () => setWide(window.innerWidth >= 1312);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  useEffect(() => { if (me.user) api.get('/subscriptions').then(setSubs).catch(() => {}); }, [me.user, loc.pathname]);
  const asDrawer = overlay || !wide;
  useEffect(() => { if (asDrawer) setSidebarOpen(false); }, [loc.pathname, asDrawer, setSidebarOpen]);

  if (asDrawer) {
    return (
      <>
        {!overlay && (
          <aside className="hidden sm:flex flex-col w-[72px] shrink-0 sticky top-14 h-[calc(100vh-56px)] px-1">
            <MiniItem to="/" icon="home" label="Home" />
            <MiniItem to="/shorts" icon="shorts" label="Shorts" />
            <MiniItem to="/feed/subscriptions" icon="subs" label="Subscriptions" />
            <MiniItem to="/feed/you" icon="you" label="You" />
          </aside>
        )}
        {sidebarOpen && (
          <div className="fixed inset-0 z-50 bg-black/50" onClick={() => setSidebarOpen(false)}>
            <aside className="absolute left-0 top-0 bottom-0 w-60 bg-bg overflow-y-auto scroll-thin" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center gap-2 h-14 px-4 sticky top-0 bg-bg z-10">
                <IconButton icon="menu" label="Guide" onClick={() => setSidebarOpen(false)} />
                <NavLink to="/" className="px-2"><Logo /></NavLink>
              </div>
              <Full subs={subs} />
            </aside>
          </div>
        )}
      </>
    );
  }

  return sidebarOpen ? (
    <aside className="w-60 shrink-0 sticky top-14 h-[calc(100vh-56px)] overflow-y-auto scroll-thin"><Full subs={subs} /></aside>
  ) : (
    <aside className="w-[72px] shrink-0 sticky top-14 h-[calc(100vh-56px)] px-1">
      <MiniItem to="/" icon="home" label="Home" />
      <MiniItem to="/shorts" icon="shorts" label="Shorts" />
      <MiniItem to="/feed/subscriptions" icon="subs" label="Subscriptions" />
      <MiniItem to="/feed/you" icon="you" label="You" />
    </aside>
  );
}
