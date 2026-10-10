import { useEffect, useRef, useState } from 'react';
import Bell from '../../../../shared/web/Bell.jsx';
import { useNavigate, useParams } from 'react-router-dom';
import Icon, { Logo } from './Icons.jsx';
import { Avatar, IconButton, useClickOutside } from './ui.jsx';
import { useApp } from '../lib/app.jsx';

function Apps() {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState(null);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  useEffect(() => {
    if (open && !apps) fetch(`${me.accountsUrl}/api/apps`).then((r) => r.json()).then(setApps).catch(() => setApps([]));
  }, [open, apps, me.accountsUrl]);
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

function AccountMenu() {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  const m = me.mailbox;
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="p-1.5 rounded-full hover:bg-hover" aria-label={`Account: ${m.name} (${m.address})`} title={`${me.brand || 'Mirai'} Account\n${m.name}\n${m.address}`}>
        <Avatar src={m.picture} name={m.name} address={m.address} size={32} />
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-[380px] max-w-[92vw] rounded-[28px] bg-[#e9eef6] dark:bg-[#28292a] z-50 shadow-xl p-4 text-center">
          <div className="text-sm">{m.address}</div>
          <Avatar src={m.picture} name={m.name} address={m.address} size={80} className="mx-auto mt-5" />
          <div className="text-[22px] mt-2">Hi, {m.name.split(' ')[0]}!</div>
          <a href={`${me.accountsUrl}/myaccount`} className="inline-flex mt-4 px-6 h-10 items-center rounded-full border border-[#747775] text-accent text-sm font-medium hover:bg-accent/10">Manage your Mirai Account</a>
          <div className="mt-4 grid grid-cols-2 gap-1 rounded-[24px] overflow-hidden">
            <a href="/auth/login?switch=1" className="flex items-center justify-center gap-2 h-14 bg-surface hover:brightness-95 text-sm"><Icon name="add" />Add account</a>
            <a href="/auth/logout" className="flex items-center justify-center gap-2 h-14 bg-surface hover:brightness-95 text-sm"><Icon name="back" className="rotate-180" />Sign out</a>
          </div>
          <div className="text-xs text-muted mt-4 flex justify-center gap-3"><a href={`${me.accountsUrl}/myaccount/security`}>Security</a>·<a href={`${me.accountsUrl}/myaccount/personal-info`}>Personal info</a></div>
        </div>
      )}
    </div>
  );
}

const OPS = [['from', 'From'], ['to', 'To'], ['subject', 'Subject'], ['has', 'Has the words']];

export default function Header() {
  const { setSidebarOpen, setSettingsOpen } = useApp();
  const params = useParams();
  const nav = useNavigate();
  const [q, setQ] = useState(params.q ? decodeURIComponent(params.q) : '');
  const [adv, setAdv] = useState(false);
  const [f, setF] = useState({});
  const input = useRef(null);
  const advRef = useRef(null);
  useClickOutside(advRef, () => setAdv(false), adv);

  useEffect(() => { setQ(params.q ? decodeURIComponent(params.q) : ''); }, [params.q]);
  useEffect(() => {
    const k = (e) => { if (e.key === '/' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) { e.preventDefault(); input.current?.focus(); } };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, []);

  const go = (query) => { const v = query.trim(); if (!v) return; input.current?.blur(); setAdv(false); nav(`/search/${encodeURIComponent(v)}`); };
  const advSearch = () => {
    const parts = [];
    if (f.from) parts.push(`from:${f.from}`); if (f.to) parts.push(`to:${f.to}`);
    if (f.subject) parts.push(`subject:"${f.subject}"`); if (f.has) parts.push(f.has);
    if (f.attachment) parts.push('has:attachment');
    go(parts.join(' '));
  };

  return (
    <header className="h-16 flex items-center gap-2 pl-2 pr-2 sm:pr-3 shrink-0">
      <div className="flex items-center lg:w-[238px] shrink-0">
        <IconButton icon="menu" label="Main menu" size={48} iconSize={24} onClick={() => setSidebarOpen((o) => !o)} />
        <button type="button" onClick={() => nav('/mail/inbox')} className="hidden sm:block pl-1"><Logo /></button>
      </div>
      <div className="flex-1 min-w-0 max-w-[720px] relative" ref={advRef}>
        <form onSubmit={(e) => { e.preventDefault(); go(q); }} className={`flex items-center h-12 rounded-full bg-search focus-within:bg-surface focus-within:shadow-[0_1px_1px_0_rgba(65,69,73,.3),0_1px_3px_1px_rgba(65,69,73,.15)] ${adv ? '!rounded-b-none !rounded-t-3xl bg-surface shadow' : ''}`}>
          <IconButton icon="search" label="Search" size={44} iconSize={24} className="ml-1" type="submit" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search mail" className="flex-1 bg-transparent outline-none text-base min-w-0 placeholder:text-fg2" />
          {q && <IconButton icon="close" label="Clear search" onClick={() => { setQ(''); nav('/mail/inbox'); }} />}
          <IconButton icon="tune" label="Show search options" className="mr-1 hidden sm:grid" iconSize={22} onClick={() => setAdv((a) => !a)} />
        </form>
        {adv && (
          <div className="absolute inset-x-0 top-12 z-40 bg-surface rounded-b-2xl shadow-lg p-5 space-y-3">
            {OPS.map(([k, l]) => (
              <label key={k} className="flex items-center gap-3 text-sm">
                <span className="w-32 text-fg2">{l}</span>
                <input value={f[k] || ''} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && advSearch()} className="flex-1 border-b border-line focus:border-accent outline-none bg-transparent py-1" />
              </label>
            ))}
            <label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={!!f.attachment} onChange={(e) => setF((x) => ({ ...x, attachment: e.target.checked }))} className="accent-[var(--accent)] w-4 h-4" />Has attachment</label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="h-9 px-4 rounded text-sm text-fg2 hover:bg-hover" onClick={() => setF({})}>Clear filter</button>
              <button type="button" className="h-9 px-6 rounded bg-accent text-accent-fg text-sm font-medium" onClick={advSearch}>Search</button>
            </div>
            <p className="text-xs text-muted">Tip: operators like <code>is:unread</code>, <code>in:sent</code>, <code>label:work</code>, <code>newer_than:7d</code> also work in the search box.</p>
          </div>
        )}
      </div>
      <div className="flex-1 hidden sm:block" />
      <div className="flex items-center gap-1 shrink-0">
        <IconButton icon="help" label="Keyboard shortcuts" className="hidden md:grid" iconSize={24} onClick={() => window.dispatchEvent(new Event('hrm-shortcuts'))} />
        <IconButton icon="settings" label="Settings" iconSize={24} className="hidden sm:grid" onClick={() => setSettingsOpen(true)} />
        <Bell app="mail" />
        <div className="hidden sm:block"><Apps /></div>
        <AccountMenu />
      </div>
    </header>
  );
}
