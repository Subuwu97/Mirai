import { useEffect, useRef, useState } from 'react';
import Bell from '../../../../shared/web/Bell.jsx';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Icon, { Logo } from './Icons.jsx';
import { Avatar, IconButton, Menu, useClickOutside } from './ui.jsx';
import { useApp } from '../lib/app.jsx';

export function Apps({ accountsUrl }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState(null);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  useEffect(() => {
    if (open && !apps) fetch(`${accountsUrl}/api/apps`).then((r) => r.json()).then(setApps).catch(() => setApps([]));
  }, [open, apps, accountsUrl]);
  return (
    <div className="relative" ref={ref}>
      <IconButton icon="apps" label="Apps" iconSize={24} onClick={() => setOpen((o) => !o)} />
      {open && (
        <div className="absolute right-0 mt-2 w-[328px] rounded-[28px] bg-[#e9eef6] dark:bg-[#2a2b2d] p-2 z-50 shadow-xl">
          <div className="bg-surface rounded-[24px] p-3 grid grid-cols-3 gap-1">
            {(apps || []).map((a) => (
              <a key={a.homepage} href={a.homepage} className="flex flex-col items-center gap-2 p-3 rounded-2xl hover:bg-hover text-center text-[13px]">
                {a.icon ? <img src={a.icon} alt="" className="w-10 h-10" /> : <span className="w-10 h-10 rounded-xl bg-accent text-accent-fg grid place-items-center">{a.name[0]}</span>}
                <span className="line-clamp-2">{a.name}</span>
              </a>
            ))}
            {!apps && <p className="col-span-3 p-4 text-sm text-muted">Loading…</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function AccountMenu({ user, accountsUrl, brand = 'Mirai' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="p-1.5 rounded-full hover:bg-hover" aria-label={`Account: ${user.name} (${user.email})`} title={`${brand} Account\n${user.name}\n${user.email || ''}`}>
        <Avatar src={user.picture} name={user.name} address={user.email} size={32} />
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-[380px] max-w-[92vw] rounded-[28px] bg-[#e9eef6] dark:bg-[#28292a] z-50 shadow-xl p-4 text-center">
          <div className="text-sm">{user.email}</div>
          <Avatar src={user.picture} name={user.name} address={user.email} size={80} className="mx-auto mt-5" />
          <div className="text-[22px] mt-2">Hi, {user.name.split(' ')[0]}!</div>
          <a href={`${accountsUrl}/myaccount`} className="inline-flex mt-4 px-6 h-10 items-center rounded-full border border-[#747775] text-accent text-sm font-medium hover:bg-accent/10">Manage your {brand} Account</a>
          <div className="mt-4 grid grid-cols-2 gap-1 rounded-[24px] overflow-hidden">
            <a href="/auth/login?switch=1" className="flex items-center justify-center gap-2 h-14 bg-surface hover:brightness-95 text-sm"><Icon name="add" />Add account</a>
            <a href="/auth/logout" className="flex items-center justify-center gap-2 h-14 bg-surface hover:brightness-95 text-sm"><Icon name="back" className="rotate-180" />Sign out</a>
          </div>
          <div className="text-xs text-muted mt-4 flex justify-center gap-3"><a href={`${accountsUrl}/myaccount/security`}>Security</a>·<a href={`${accountsUrl}/myaccount/apppasswords`}>App passwords</a></div>
        </div>
      )}
    </div>
  );
}

const TYPES = [['', 'Any type'], ['folder', 'Folders'], ['document', 'Documents'], ['sheet', 'Spreadsheets'], ['pdf', 'PDFs'], ['image', 'Photos & images'], ['video', 'Videos'], ['audio', 'Audio'], ['archive', 'Archives (zip)']];

export default function Header() {
  const { me, setSidebarOpen, theme, setTheme, setDialog } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const input = useRef(null);
  useEffect(() => { setQ(params.get('q') || ''); }, [params]);
  useEffect(() => {
    const k = (e) => { if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); input.current?.focus(); } };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, []);
  const go = (query, type = params.get('type') || '') => {
    const v = query.trim();
    if (!v && !type) return;
    input.current?.blur();
    nav(`/search?${new URLSearchParams({ q: v, ...(type ? { type } : {}) })}`);
  };

  return (
    <header className="h-16 flex items-center gap-2 pl-2 pr-2 sm:pr-3 shrink-0">
      <div className="flex items-center lg:min-w-[238px] lg:pr-4 shrink-0">
        <IconButton icon="menu" label="Main menu" size={48} iconSize={24} onClick={() => setSidebarOpen((o) => !o)} />
        <button type="button" onClick={() => nav('/drive')} className="hidden sm:block pl-1"><Logo name={me.cloudName} /></button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); go(q); }} className="flex-1 min-w-0 max-w-[720px] flex items-center h-12 rounded-full bg-search focus-within:bg-surface focus-within:shadow-[0_1px_1px_0_rgba(65,69,73,.3),0_1px_3px_1px_rgba(65,69,73,.15)]">
        <IconButton icon="search" label="Search" size={44} iconSize={24} className="ml-1" type="submit" />
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search in ${me.cloudName}`} className="flex-1 bg-transparent outline-none text-base min-w-0 placeholder:text-fg2" />
        {q && <IconButton icon="close" label="Clear search" onClick={() => { setQ(''); nav('/drive'); }} />}
        <Menu align="right" width={220} className="mr-1" trigger={({ toggle }) => <IconButton icon="list" label="File type" onClick={toggle} iconSize={20} />}
          items={[{ header: 'Type' }, ...TYPES.map(([v, l]) => ({ label: l, checked: (params.get('type') || '') === v, onClick: () => go(q, v) }))]} />
      </form>
      <div className="flex-1 hidden sm:block" />
      <div className="flex items-center gap-1 shrink-0">
        <IconButton icon="computer" label="Connect a computer or phone (WebDAV)" className="hidden md:grid" iconSize={22} onClick={() => setDialog({ type: 'connect' })} />
        <Menu align="right" width={200} trigger={({ toggle }) => <IconButton icon="theme" label="Theme" iconSize={22} className="hidden sm:grid" onClick={toggle} />}
          items={[{ header: 'Theme' }, ...[['system', 'Device default'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => ({ label: l, checked: theme === v, onClick: () => setTheme(v) }))]} />
        <Bell app="cloud" />
        <div className="hidden sm:block"><Apps accountsUrl={me.accountsUrl} /></div>
        <AccountMenu user={me.user} accountsUrl={me.accountsUrl} brand={me.brand} />
      </div>
    </header>
  );
}
