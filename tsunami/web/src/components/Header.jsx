import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import Icon, { Logo } from './Icons.jsx';
import { Avatar, IconButton, Menu, useClickOutside } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { api, loginUrl } from '../lib/api.js';
import Bell from '../../../../shared/web/Bell.jsx';

function AppsLauncher() {
  const { cfg } = useApp();
  const [apps, setApps] = useState(null);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  useEffect(() => {
    if (!open || apps || !cfg.accountsUrl) return;
    fetch(`${cfg.accountsUrl}/api/apps`).then((r) => r.json()).then(setApps).catch(() => setApps([]));
  }, [open, apps, cfg.accountsUrl]);
  return (
    <div className="relative hidden sm:block" ref={ref}>
      <IconButton icon="apps" label="Apps" onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="absolute right-0 mt-1 w-[320px] rounded-3xl bg-menu shadow-[0_4px_32px_rgba(0,0,0,.25)] p-3 z-50 grid grid-cols-3 gap-1">
          {(apps || []).map((a) => (
            <a key={a.homepage} href={a.homepage} className="flex flex-col items-center gap-2 p-3 rounded-2xl hover:bg-hover text-center text-[13px]">
              {a.icon ? <img src={a.icon} alt="" className="w-10 h-10" /> : <span className="w-10 h-10 rounded-xl bg-accent text-white grid place-items-center font-medium">{a.name[0]}</span>}
              <span className="line-clamp-2">{a.name}</span>
            </a>
          ))}
          {apps && !apps.length && <p className="col-span-3 text-sm text-fg2 p-4">No apps found.</p>}
          {!apps && <p className="col-span-3 text-sm text-fg2 p-4">Loading…</p>}
        </div>
      )}
    </div>
  );
}

function AccountMenu() {
  const { me, cfg, theme, setTheme, setUploadOpen } = useApp();
  const nav = useNavigate();
  const [themeView, setThemeView] = useState(false);
  const [channelsView, setChannelsView] = useState(false);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => { setOpen(false); setThemeView(false); setChannelsView(false); }, open);
  // Brand channels: work as another channel you own (uploads, Studio, live go to it).
  const switchTo = async (c) => {
    await api.post('/channel/switch', { channel_id: c.id });
    window.location.href = location.pathname.startsWith('/studio') ? '/studio' : location.pathname + location.search;
  };
  const go = (to) => { setOpen(false); nav(to); };
  const row = (icon, label, onClick, extra) => (
    <button type="button" onClick={onClick} className="w-full flex items-center gap-4 px-4 h-10 text-sm hover:bg-hover text-left">
      <Icon name={icon} /><span className="flex-1">{label}</span>{extra}
    </button>
  );
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="p-1 ml-1 rounded-full" aria-label="Account menu">
        <Avatar src={me.channel ? me.channel.avatar : me.user.picture} name={me.channel?.name || me.user.name} size={32} />
      </button>
      {open && (
        <div className="absolute right-0 mt-1 w-[300px] rounded-xl bg-menu shadow-[0_4px_32px_rgba(0,0,0,.25)] py-2 z-50 max-h-[85vh] overflow-y-auto scroll-thin">
          {channelsView ? (
            <>
              <div className="flex items-center gap-2 px-2 pb-2 border-b border-line">
                <IconButton icon="back" label="Back" onClick={() => setChannelsView(false)} /><span>Switch channel</span>
              </div>
              <p className="text-xs text-fg2 px-4 py-3">{me.user.email}</p>
              {me.channels.map((c) => (
                <button key={c.id} type="button" onClick={() => switchTo(c)} className="w-full flex items-center gap-3 px-4 py-2 text-sm hover:bg-hover text-left">
                  <Avatar src={c.avatar} name={c.name} size={36} />
                  <span className="flex-1 min-w-0"><span className="block truncate">{c.name}</span><span className="block text-xs text-fg2 truncate">@{c.handle}{c.status === 'suspended' ? ' · suspended' : ''}</span></span>
                  {me.channel?.id === c.id && <Icon name="check" />}
                </button>
              ))}
            </>
          ) : themeView ? (
            <>
              <div className="flex items-center gap-2 px-2 pb-2 border-b border-line">
                <IconButton icon="back" label="Back" onClick={() => setThemeView(false)} /><span>Appearance</span>
              </div>
              <p className="text-xs text-fg2 px-4 py-3">Setting applies to this browser only</p>
              {[['system', 'Use device theme'], ['dark', 'Dark theme'], ['light', 'Light theme']].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setTheme(k)} className="w-full flex items-center gap-4 px-4 h-10 text-sm hover:bg-hover">
                  <span className="w-6">{theme === k && <Icon name="check" />}</span>{l}
                </button>
              ))}
            </>
          ) : (
            <>
              <div className="flex gap-4 px-4 pt-2 pb-3">
                <Avatar src={me.channel ? me.channel.avatar : me.user.picture} name={me.channel?.name || me.user.name} size={40} />
                <div className="min-w-0">
                  <div className="font-medium truncate">{me.channel?.name || me.user.name}</div>
                  <div className="text-sm truncate">@{me.channel?.handle}</div>
                  <button type="button" onClick={() => go(`/@${me.channel?.handle}`)} className="text-sm text-accent mt-1">View your channel</button>
                </div>
              </div>
              <hr className="border-line my-1" />
              <a href={`${cfg.accountsUrl}/myaccount`} className="w-full flex items-center gap-4 px-4 h-10 text-sm hover:bg-hover"><Icon name="manage" />Manage your Mirai Account</a>
              {me.channels?.length > 1 && row('people', 'Switch channel', () => setChannelsView(true), <Icon name="chevronRight" />)}
              {row('switch', 'Switch account', () => { window.location.href = '/auth/login?switch=1&return=' + encodeURIComponent(location.pathname + location.search); })}
              {row('signout', 'Sign out', () => { window.location.href = '/auth/logout'; })}
              <hr className="border-line my-1" />
              {row('studio', 'Tsunami Studio', () => go('/studio'))}
              {row('upload', 'Upload video', () => { setOpen(false); setUploadOpen(true); })}
              {me.user.is_staff && row('shield', me.user.role === 'moderator' ? 'Moderation' : 'Admin panel', () => go('/admin'))}
              <hr className="border-line my-1" />
              {row('theme', `Appearance: ${{ system: 'Device theme', dark: 'Dark', light: 'Light' }[theme]}`, () => setThemeView(true), <Icon name="chevronRight" />)}
              <div className="px-4 pt-2 text-[11px] text-fg2">Signed in as {me.user.email}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function Header() {
  const { me, setSidebarOpen, setUploadOpen, cfg } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('search_query') || '');
  const [mobileSearch, setMobileSearch] = useState(false);
  const input = useRef(null);

  useEffect(() => { setQ(params.get('search_query') || ''); }, [params]);
  useEffect(() => {
    const k = (e) => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) { e.preventDefault(); input.current?.focus(); }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, []);

  const submit = (e) => {
    e.preventDefault();
    if (!q.trim()) return;
    input.current?.blur();
    setMobileSearch(false);
    nav(`/results?search_query=${encodeURIComponent(q.trim())}`);
  };

  return (
    <header className="sticky top-0 z-40 h-14 flex items-center justify-between gap-4 px-4 bg-bg">
      {mobileSearch ? (
        <form onSubmit={submit} className="flex items-center gap-2 w-full">
          <IconButton icon="back" label="Back" onClick={() => setMobileSearch(false)} />
          <input ref={input} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Tsunami"
            className="flex-1 h-10 px-4 rounded-full bg-chip outline-none" />
          <IconButton icon="search" label="Search" type="submit" />
        </form>
      ) : (
        <>
          <div className="flex items-center gap-2 shrink-0">
            <IconButton icon="menu" label="Guide" onClick={() => setSidebarOpen((o) => !o)} />
            <Link to="/" className="px-2 py-4" title="Tsunami Home"><Logo /></Link>
          </div>

          <form onSubmit={submit} className="hidden sm:flex flex-1 max-w-[640px] items-center">
            <div className="flex flex-1 items-center h-10 border border-line rounded-l-full pl-4 pr-1 focus-within:border-accent focus-within:ml-0 bg-bg">
              <Icon name="search" size={20} className="hidden focus-within:block text-fg2" />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search"
                className="flex-1 bg-transparent outline-none text-base min-w-0" />
              {q && <IconButton icon="close" label="Clear search" size={34} onClick={() => { setQ(''); input.current?.focus(); }} />}
            </div>
            <button type="submit" aria-label="Search" title="Search" className="h-10 w-16 grid place-items-center border border-l-0 border-line rounded-r-full bg-chip hover:bg-chip-hover">
              <Icon name="search" />
            </button>
          </form>

          <div className="flex items-center gap-1 shrink-0">
            <IconButton icon="search" label="Search" className="sm:hidden" onClick={() => setMobileSearch(true)} />
            {me.user ? (
              <>
                <Menu width={200} trigger={({ toggle }) => (
                  <button type="button" onClick={toggle} className="hidden sm:flex items-center gap-1.5 h-9 pl-2 pr-3.5 rounded-full bg-chip hover:bg-chip-hover text-sm font-medium">
                    <Icon name="create" />Create
                  </button>
                )} items={[
                  { label: 'Upload video', icon: 'upload', onClick: () => setUploadOpen(true) },
                  ...(cfg.liveEnabled !== false ? [{ label: 'Go live', icon: 'live', onClick: () => nav('/studio/live') }] : []),
                ]} />
                <IconButton icon="create" label="Create" className="sm:hidden" onClick={() => setUploadOpen(true)} />
                <Bell app="tsunami" />
                <AppsLauncher />
                <AccountMenu />
              </>
            ) : (
              <>
                <AppsLauncher />
                <a href={loginUrl()} className="flex items-center gap-1.5 h-9 pl-2 pr-3 rounded-full border border-line text-accent text-sm font-medium hover:bg-accent/10">
                  <Icon name="account" />Sign in
                </a>
              </>
            )}
          </div>
        </>
      )}
    </header>
  );
}
