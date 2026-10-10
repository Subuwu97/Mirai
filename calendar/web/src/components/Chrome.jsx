import { useEffect, useState } from 'react';
import Bell from '../../../../shared/web/Bell.jsx';
import { useNavigate } from 'react-router-dom';
import Icon, { Logo } from './Icons.jsx';
import { Apps, AccountMenu } from './Account.jsx';
import { Button, IconButton, Menu, Modal } from './ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { addDays, addMonths, isToday, rangeLabel, sameDay, startOfMonth, startOfWeek, step, startOfDay } from '../lib/dates.js';

const VIEWS = [['day', 'Day', 'D'], ['week', 'Week', 'W'], ['month', 'Month', 'M'], ['schedule', 'Schedule', 'A'], ['4day', '4 days', 'X']];

export function Header() {
  const { me, setSidebarOpen, view, setView, date, setDate, weekStart, theme, setTheme, setDialog } = useApp();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      const v = VIEWS.find(([, , key]) => key.toLowerCase() === e.key.toLowerCase());
      if (v) setView(v[0]);
      else if (e.key === 't') setDate(startOfDay(new Date()));
      else if (e.key === 'j' || e.key === 'n') setDate((d) => step(view, d, 1));
      else if (e.key === 'k' || e.key === 'p') setDate((d) => step(view, d, -1));
      else if (e.key === '/') { e.preventDefault(); setSearching(true); }
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [view, setView, setDate]);
  return (
    <header className="h-16 flex items-center gap-1 sm:gap-2 pl-2 pr-2 sm:pr-3 shrink-0">
      <IconButton icon="menu" label="Main menu" size={48} iconSize={24} onClick={() => setSidebarOpen((o) => !o)} />
      <button type="button" onClick={() => nav('/')} className="hidden md:block pl-1 pr-6"><Logo name={`${me.brand} Calendar`} /></button>
      {searching ? (
        <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`); }} className="flex-1 flex items-center h-12 max-w-[720px] rounded-full bg-search">
          <IconButton icon="back" label="Close search" onClick={() => { setSearching(false); setQ(''); nav('/'); }} className="ml-1" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events" className="flex-1 bg-transparent outline-none text-base min-w-0" />
          <IconButton icon="search" label="Search" type="submit" className="mr-1" />
        </form>
      ) : (
        <>
          <Button variant="outline" className="!px-2.5 sm:!px-6 !h-9 !text-fg" onClick={() => { setDate(startOfDay(new Date())); nav('/'); }}><Icon name="today" size={18} className="sm:hidden" /><span className="hidden sm:inline">Today</span></Button>
          <IconButton icon="chevronLeft" label="Previous period" size={36} onClick={() => setDate((d) => step(view, d, -1))} />
          <IconButton icon="chevronRight" label="Next period" size={36} onClick={() => setDate((d) => step(view, d, 1))} />
          <h1 className="text-lg sm:text-[22px] truncate ml-1">{rangeLabel(view, date, weekStart)}</h1>
          <div className="flex-1" />
          <IconButton icon="search" label="Search (/)" onClick={() => setSearching(true)} />
          <IconButton icon="settings" label="Settings" className="hidden sm:grid" onClick={() => setDialog({ type: 'settings' })} />
          <Menu align="right" width={200} trigger={({ toggle }) => (
            <button type="button" onClick={toggle} aria-label="Change view" className="h-9 px-2 sm:px-4 rounded-full border border-line text-sm flex items-center gap-1 hover:bg-hover"><span className="hidden sm:inline">{VIEWS.find((v) => v[0] === view)?.[1]}</span><Icon name={view === 'month' ? 'today' : view === 'schedule' ? 'schedule' : 'event'} size={18} className="sm:hidden" /><Icon name="expand" size={18} /></button>
          )} items={[...VIEWS.map(([k, l, key]) => ({ label: l, hint: key, checked: view === k, onClick: () => { setView(k); nav('/'); } })), { divider: true },
            ...[['system', 'Device theme'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => ({ label: l, checked: theme === v, onClick: () => setTheme(v) }))]} />
        </>
      )}
      <Bell app="calendar" />
      <div className="hidden sm:block"><Apps accountsUrl={me.accountsUrl} /></div>
      <AccountMenu user={me.user} accountsUrl={me.accountsUrl} brand={me.brand} />
    </header>
  );
}

export function MiniMonth() {
  const { date, setDate, weekStart, events } = useApp();
  const [month, setMonth] = useState(startOfMonth(date));
  useEffect(() => setMonth(startOfMonth(date)), [date]);
  const start = startOfWeek(month, weekStart);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const busy = new Set(events.map((e) => new Date(e.start).toDateString()));
  return (
    <div className="px-3 select-none">
      <div className="flex items-center justify-between pl-2 mb-1">
        <span className="text-sm font-medium">{month.toLocaleDateString([], { month: 'long', year: 'numeric' })}</span>
        <span className="flex"><IconButton icon="chevronLeft" label="Previous month" size={28} iconSize={18} onClick={() => setMonth((m) => addMonths(m, -1))} /><IconButton icon="chevronRight" label="Next month" size={28} iconSize={18} onClick={() => setMonth((m) => addMonths(m, 1))} /></span>
      </div>
      <div className="grid grid-cols-7 text-center text-[10px] text-fg2">
        {days.slice(0, 7).map((d) => <span key={d} className="h-6 leading-6">{d.toLocaleDateString([], { weekday: 'narrow' })}</span>)}
        {days.map((d) => (
          <button key={d} type="button" onClick={() => setDate(d)}
            className={`h-7 w-7 mx-auto rounded-full text-[11px] relative ${isToday(d) ? 'bg-accent text-accent-fg' : sameDay(d, date) ? 'bg-nav font-semibold' : d.getMonth() !== month.getMonth() ? 'text-muted hover:bg-hover' : 'hover:bg-hover'}`}>
            {d.getDate()}{busy.has(d.toDateString()) && !isToday(d) && <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-accent/70" />}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ mobile }) {
  const { sidebarOpen, setSidebarOpen, calendars, loadCalendars, setEditor, setDialog, date, me } = useApp();
  if (!sidebarOpen) return null;
  const toggle = async (c) => { await api.patch(`/calendars/${c.id}`, { hidden: !c.hidden }); loadCalendars(); };
  const body = (
    <aside className={`${mobile ? 'fixed inset-y-0 left-0 z-[120] bg-bg shadow-2xl pt-3' : 'shrink-0'} w-[256px] flex flex-col overflow-y-auto scroll-thin pb-6`}>
      <div className="py-2 pl-2 mb-3">
        <button type="button" onClick={() => { const s = new Date(date); s.setHours(new Date().getHours() + 1, 0, 0, 0); setEditor({ start: s.getTime(), end: s.getTime() + 3600e3 }); if (mobile) setSidebarOpen(false); }}
          className="flex items-center gap-3 h-14 pl-4 pr-6 rounded-2xl bg-surface shadow-[0_1px_2px_rgba(0,0,0,.3),0_1px_3px_1px_rgba(0,0,0,.15)] hover:shadow-[0_1px_3px_rgba(0,0,0,.3),0_4px_8px_3px_rgba(0,0,0,.15)] text-sm font-medium">
          <Icon name="add" size={24} />Create
        </button>
      </div>
      <MiniMonth />
      <div className="mt-6 px-3">
        <div className="flex items-center justify-between pl-2"><span className="text-sm font-medium">My calendars</span><IconButton icon="add" label="Create new calendar" size={32} onClick={() => setDialog({ type: 'calendar' })} /></div>
        <ul>
          {calendars.map((c) => (
            <li key={c.id} className="group flex items-center gap-1 h-9 pl-2 rounded-full hover:bg-hover">
              <label className="flex-1 flex items-center gap-3 text-sm cursor-pointer min-w-0">
                <span className="w-[18px] h-[18px] rounded-[4px] grid place-items-center shrink-0 border-2" style={{ background: c.hidden ? 'transparent' : c.color, borderColor: c.color }}>{!c.hidden && <Icon name="check" size={14} className="text-white" />}</span>
                <input type="checkbox" className="sr-only" checked={!c.hidden} onChange={() => toggle(c)} />
                <span className="truncate">{c.name}</span>
              </label>
              {!c.virtual && <IconButton icon="more" label={`Options for ${c.name}`} size={30} className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => setDialog({ type: 'calendar', cal: c })} />}
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-auto pt-6 px-5 text-xs text-fg2 space-y-2">
        <button type="button" className="flex items-center gap-2 hover:text-fg" onClick={() => setDialog({ type: 'settings' })}><Icon name="phone" size={16} />Sync with your phone or computer</button>
        <a className="flex items-center gap-2 hover:text-fg" href={me.contactsUrl}><Icon name="contacts" size={16} />{me.brand} Contacts</a>
      </div>
    </aside>
  );
  if (!mobile) return body;
  return <><div className="fixed inset-0 bg-black/40 z-[110]" onClick={() => setSidebarOpen(false)} />{body}</>;
}

const TZS = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

export function Settings() {
  const { dialog, setDialog, me, loadMe, refresh, notify } = useApp();
  const [s, setS] = useState(me.settings || {});
  useEffect(() => { setS(me.settings || {}); }, [me.settings, dialog]);
  if (dialog?.type !== 'settings') return null;
  const close = () => setDialog(null);
  const save = async () => { await api.patch('/settings', s); await loadMe(); refresh(); close(); notify('Settings saved'); };
  const copy = (v) => { navigator.clipboard?.writeText(v).catch(() => {}); notify('Copied'); };
  const sel = 'h-10 px-3 rounded-lg border border-line bg-surface text-sm';
  return (
    <Modal open onClose={close} title="Settings" width={640} footer={<><Button variant="text" onClick={close}>Cancel</Button><Button onClick={save}>Save</Button></>}>
      <div className="space-y-6 text-sm">
        <section className="space-y-3">
          <h3 className="font-medium">General</h3>
          <label className="flex items-center justify-between gap-4">Time zone<select value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })} className={`${sel} max-w-[60%]`}>{(TZS.length ? TZS : [s.timezone]).map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="flex items-center justify-between gap-4">Start of week<select value={s.weekStart} onChange={(e) => setS({ ...s, weekStart: Number(e.target.value) })} className={sel}><option value={0}>Sunday</option><option value={1}>Monday</option><option value={6}>Saturday</option></select></label>
          <label className="flex items-center justify-between gap-4">Default notification<select value={s.defaultReminder === null ? -1 : (s.defaultReminder ?? 10)} onChange={(e) => setS({ ...s, defaultReminder: Number(e.target.value) })} className={sel}>{[[-1, 'None'], [0, 'At time of event'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="flex items-center justify-between gap-4">Show birthdays from {me.brand} Contacts<input type="checkbox" checked={s.birthdays !== false} onChange={(e) => setS({ ...s, birthdays: e.target.checked })} className="w-4 h-4 accent-[var(--accent)]" /></label>
          {'Notification' in window && Notification.permission !== 'granted' && <Button variant="outline" onClick={() => Notification.requestPermission()}><Icon name="bell" size={18} />Allow desktop notifications</Button>}
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">Sync with your phone and computer (CalDAV / CardDAV)</h3>
          <p className="text-fg2">Calendars and contacts sync with the apps you already use. Add an account of type <b>CalDAV</b> (and <b>CardDAV</b> for contacts):</p>
          {[['Server', me.dav.url], ['Username', me.dav.username]].map(([l, v]) => (
            <div key={l} className="flex items-center gap-3 py-1 border-b border-line"><span className="w-24 text-fg2">{l}</span><code className="flex-1 truncate">{v}</code><IconButton icon="copy" label={`Copy ${l}`} size={32} iconSize={16} onClick={() => copy(v)} /></div>
          ))}
          <p className="text-fg2">Password: an <a className="text-accent" href={`${me.accountsUrl}/myaccount/apppasswords`} target="_blank" rel="noreferrer">app password</a>.</p>
          <ul className="text-fg2 list-disc pl-5 space-y-1">
            <li><b>iPhone / iPad:</b> Settings → Calendar → Accounts → Add Account → Other → Add CalDAV Account (and Contacts → Add CardDAV Account).</li>
            <li><b>Android:</b> install DAVx⁵, choose “Login with URL and user name”.</li>
            <li><b>Thunderbird:</b> New Calendar → On the Network → enter the server and username; Address Book → Add CardDAV Address Book.</li>
            <li><b>macOS:</b> System Settings → Internet Accounts → Add Other Account → CalDAV / CardDAV account (Manual).</li>
          </ul>
        </section>
      </div>
    </Modal>
  );
}
