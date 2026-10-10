import { useEffect, useRef, useState } from 'react';
import Icon from './Icons.jsx';
import { Avatar, IconButton, useClickOutside } from './ui.jsx';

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

