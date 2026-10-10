import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icons.jsx';
import { Avatar, Button, IconButton, Modal, Spinner } from './ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { addDays, dayKey, describeRepeat, fromKey, repeatOptions, startOfDay, timeFull } from '../lib/dates.js';

const STATUS = { accepted: 'Yes', tentative: 'Maybe', declined: 'No', 'needs-action': 'Awaiting' };

export function whenText(e) {
  const s = new Date(e.start);
  if (e.all_day) {
    const last = addDays(fromKey(e.end_date), -1);
    const a = fromKey(e.start_date).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    return dayKey(last) === e.start_date ? a : `${a} – ${last.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}`;
  }
  const same = new Date(e.end - 1).toDateString() === s.toDateString();
  return same
    ? `${s.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} · ${timeFull(e.start)} – ${timeFull(e.end)}`
    : `${s.toLocaleDateString([], { month: 'long', day: 'numeric' })}, ${timeFull(e.start)} – ${new Date(e.end).toLocaleDateString([], { month: 'long', day: 'numeric' })}, ${timeFull(e.end)}`;
}

function Positioned({ rect, children, onClose, width = 448 }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ left: -9999, top: 0 });
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const h = el.offsetHeight; const W = window.innerWidth; const H = window.innerHeight;
    if (W < 640) { setPos({ left: 8, top: Math.max(8, H - h - 8) }); return; }
    let left = (rect.left ?? 0) + (rect.width ?? 0) + 12;
    if (left + width > W - 8) left = Math.max(8, (rect.left ?? 0) - width - 12);
    const top = Math.min(Math.max(8, rect.top ?? 0), H - h - 8);
    setPos({ left, top });
  }, [rect, width]);
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    const m = (e) => { if (ref.current && !ref.current.contains(e.target) && !e.target.closest?.('[data-keep-popover]')) onClose(); };
    document.addEventListener('keydown', k); setTimeout(() => document.addEventListener('mousedown', m), 0);
    return () => { document.removeEventListener('keydown', k); document.removeEventListener('mousedown', m); };
  }, [onClose]);
  return createPortal(
    <div ref={ref} className="fixed z-[160] bg-surface rounded-[24px] shadow-[0_24px_38px_3px_rgba(0,0,0,.14),0_9px_46px_8px_rgba(0,0,0,.12),0_11px_15px_-7px_rgba(0,0,0,.2)] max-w-[calc(100vw-16px)]"
      style={{ ...pos, width }}>{children}</div>, document.body);
}

/** Popover for an existing event, or quick-create for a new one. */
export function Popover() {
  const { popover, setPopover } = useApp();
  if (!popover) return null;
  const close = () => setPopover(null);
  return popover.draft ? <QuickCreate draft={popover.draft} rect={popover.rect} close={close} /> : <Details event={popover.event} rect={popover.rect} close={close} />;
}

function Details({ event: e, rect, close }) {
  const { colorOf, setEditor, refresh, notify, setDialog, me, calendars } = useApp();
  const cal = calendars.find((c) => c.id === e.calendar_id);
  const organizer = e.organizer && e.organizer.email !== me.user.email?.toLowerCase();
  const del = () => {
    const go = async (scope) => {
      const notifyGuests = e.attendees?.length > 1 && !organizer;
      await api.del(`/events/${e.id}?${new URLSearchParams({ scope, recurrence_id: e.recurrence_id || '', notify: notifyGuests ? '1' : '0' })}`);
      close(); refresh(); notify(notifyGuests ? 'Event deleted — guests were told' : 'Event deleted');
    };
    if (e.recurring) setDialog({ type: 'scope', title: 'Delete recurring event', onPick: go, noFollowing: true });
    else go('all');
  };
  const rsvp = async (status) => {
    const r = await api.post(`/events/${e.id}/rsvp`, { status });
    refresh(); close();
    notify(r.mail?.error ? `Saved, but ${r.mail.error}` : `RSVP sent: ${STATUS[status]}`);
  };
  const going = e.attendees?.filter((a) => a.status === 'accepted').length || 0;
  return (
    <Positioned rect={rect} onClose={close}>
      <div className="flex justify-end gap-0.5 p-2 pb-0">
        {!e.readonly && <IconButton icon="edit" label="Edit event" onClick={() => { close(); setEditor({ ...e }); }} />}
        {!e.readonly && <IconButton icon="trash" label="Delete event" onClick={del} />}
        {e.attendees?.length > 0 && <IconButton icon="email" label="Email guests" onClick={() => window.open(`${me.mailUrl}/compose?to=${encodeURIComponent(e.attendees.map((a) => a.email).filter((x) => x !== me.user.email).join(','))}&subject=${encodeURIComponent(e.title)}`, '_blank')} />}
        {e.readonly && e.contact_id && <IconButton icon="person" label="Open contact" onClick={() => window.open(`${me.contactsUrl}/person/${e.contact_id}`, '_blank')} />}
        <IconButton icon="close" label="Close" onClick={close} />
      </div>
      <div className="px-6 pb-6 space-y-4 max-h-[70vh] overflow-y-auto scroll-thin">
        <div className="flex gap-4">
          <span className="w-4 h-4 rounded mt-2 shrink-0" style={{ background: colorOf(e) }} />
          <div className="min-w-0">
            <h2 className={`text-[22px] leading-tight break-words ${e.status === 'cancelled' ? 'line-through' : ''}`}>{e.title || '(No title)'}</h2>
            <p className="text-sm text-fg2 mt-1">{whenText(e)}</p>
            {e.recurrence && <p className="text-sm text-fg2">{describeRepeat(e.recurrence)}</p>}
          </div>
        </div>
        {e.location && <Row icon="place"><a className="hover:underline" href={/^https?:/.test(e.location) ? e.location : `https://www.openstreetmap.org/search?query=${encodeURIComponent(e.location)}`} target="_blank" rel="noreferrer">{e.location}</a></Row>}
        {e.attendees?.length > 0 && (
          <Row icon="shared">
            <div className="text-sm">{e.attendees.length} guests</div>
            <div className="text-xs text-fg2">{going} yes{e.attendees.some((a) => a.status === 'declined') ? `, ${e.attendees.filter((a) => a.status === 'declined').length} no` : ''}{e.attendees.some((a) => a.status === 'needs-action') ? `, ${e.attendees.filter((a) => a.status === 'needs-action').length} awaiting` : ''}</div>
            <ul className="mt-2 space-y-1.5">
              {e.attendees.map((a) => (
                <li key={a.email} className="flex items-center gap-2 text-sm">
                  <span className="relative"><Avatar name={a.name} address={a.email} size={28} />
                    {a.status === 'accepted' && <Icon name="checkCircle" size={14} className="absolute -right-1 -bottom-1 text-[#22a06b] bg-surface rounded-full" />}
                    {a.status === 'declined' && <Icon name="error" size={14} className="absolute -right-1 -bottom-1 text-danger bg-surface rounded-full" />}</span>
                  <span className="truncate">{a.name || a.email}{e.organizer?.email === a.email && <span className="text-xs text-fg2"> · Organizer</span>}</span>
                </li>
              ))}
            </ul>
          </Row>
        )}
        {e.description && <Row icon="notes"><div className="text-sm whitespace-pre-wrap break-words">{e.description}</div></Row>}
        {e.reminders?.length > 0 && <Row icon="bell"><div className="text-sm">{e.reminders.map((m) => (m === 0 ? 'At start' : m % 1440 === 0 ? `${m / 1440} day${m > 1440 ? 's' : ''} before` : m % 60 === 0 ? `${m / 60} hour${m > 60 ? 's' : ''} before` : `${m} minutes before`)).join(', ')}</div></Row>}
        <Row icon="event"><div className="text-sm">{cal?.name || e.calendar_name}</div></Row>
        {organizer && !e.readonly && (
          <div className="flex items-center gap-2 pt-2 border-t border-line">
            <span className="text-sm mr-auto">Going?</span>
            {['accepted', 'declined', 'tentative'].map((s) => (
              <button type="button" key={s} onClick={() => rsvp(s)} className={`h-9 px-4 rounded-full text-sm border ${e.my_status === s ? 'bg-nav border-transparent font-medium' : 'border-line hover:bg-hover'}`}>{STATUS[s]}</button>
            ))}
          </div>
        )}
      </div>
    </Positioned>
  );
}

const Row = ({ icon, children }) => <div className="flex gap-4"><Icon name={icon} className="text-fg2 shrink-0 mt-0.5" /><div className="min-w-0 flex-1">{children}</div></div>;

function QuickCreate({ draft, rect, close }) {
  const { refresh, notify, setEditor, calendars, me } = useApp();
  const [title, setTitle] = useState('');
  const save = async () => {
    await api.post('/events', { ...draft, title, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, calendar_id: calendars.find((c) => !c.virtual && c.is_default)?.id, ...(me.settings?.defaultReminder != null ? { reminders: [me.settings.defaultReminder] } : {}) });
    close(); refresh(); notify('Event saved');
  };
  return (
    <Positioned rect={rect} onClose={close}>
      <div className="flex justify-end p-2 pb-0"><IconButton icon="close" label="Close" onClick={close} /></div>
      <div className="px-6 pb-5 space-y-4">
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder="Add title"
          className="w-full text-[22px] bg-transparent border-b-2 border-line focus:border-accent outline-none pb-1" />
        <p className="text-sm text-fg2">{whenText({ ...draft, start_date: dayKey(new Date(draft.start)), end_date: dayKey(new Date(draft.end)) })}</p>
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={() => { close(); setEditor({ ...draft, title }); }}>More options</Button>
          <Button onClick={save}>Save</Button>
        </div>
      </div>
    </Positioned>
  );
}

// ---------------------------------------------------------------- full editor

const toLocalInput = (ms) => { const d = new Date(ms); return { date: dayKey(d), time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }; };
const fromLocalInput = (date, t) => { const [y, m, d] = date.split('-').map(Number); const [h, mi] = (t || '00:00').split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
const REMINDERS = [[0, 'At time of event'], [5, '5 minutes before'], [10, '10 minutes before'], [30, '30 minutes before'], [60, '1 hour before'], [1440, '1 day before'], [10080, '1 week before']];

export function Editor() {
  const { editor, setEditor, calendars, refresh, notify, setDialog, me } = useApp();
  const [f, setF] = useState(null);
  const [guest, setGuest] = useState('');
  const [sugg, setSugg] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editor) return setF(null);
    const e = editor;
    const s = e.all_day && e.start_date ? fromKey(e.start_date).getTime() : e.start ?? Date.now();
    const en = e.all_day && e.end_date ? addDays(fromKey(e.end_date), -1).getTime() : e.end ?? s + 3600e3;
    setF({
      title: e.title || '', all_day: !!e.all_day, sd: toLocalInput(s).date, st: toLocalInput(s).time, ed: toLocalInput(en).date, et: toLocalInput(en).time,
      location: e.location || '', description: e.description || '', calendar_id: e.calendar_id || calendars.find((c) => c.is_default && !c.virtual)?.id,
      repeat: e.recurrence ? 'custom' : 'none', recurrence: e.recurrence || null, reminders: e.reminders ?? (e.id ? [] : me.settings?.defaultReminder != null ? [me.settings.defaultReminder] : [10]),
      attendees: (e.attendees || []).filter((a) => a.email !== me.user.email?.toLowerCase()), transparency: e.transparency || 'opaque',
    });
    setErr('');
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (guest.trim().length < 2) return setSugg([]);
    const t = setTimeout(() => api.get(`/people?q=${encodeURIComponent(guest.trim())}`).then(setSugg).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [guest]);
  if (!editor || !f) return null;
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const startMs = f.all_day ? Date.UTC(...f.sd.split('-').map((n, i) => (i === 1 ? n - 1 : +n))) : fromLocalInput(f.sd, f.st);
  const endMs = f.all_day ? Date.UTC(...f.ed.split('-').map((n, i) => (i === 1 ? n - 1 : +n))) + 864e5 : fromLocalInput(f.ed, f.et);
  const opts = repeatOptions(fromKey(f.sd));
  const addGuest = (p) => {
    const email = (p?.email || guest).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || f.attendees.some((a) => a.email === email)) return;
    setF((x) => ({ ...x, attendees: [...x.attendees, { email, name: p?.name || '' }] })); setGuest(''); setSugg([]);
  };
  const close = () => setEditor(null);
  const save = async () => {
    if (endMs < startMs) return setErr('The event ends before it starts.');
    const body = {
      title: f.title, all_day: f.all_day, start: startMs, end: endMs, location: f.location, description: f.description, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      recurrence: f.repeat === 'none' ? null : f.repeat === 'custom' ? f.recurrence : opts.find((o) => o.key === f.repeat)?.value,
      reminders: f.reminders, attendees: f.attendees, transparency: f.transparency, calendar_id: f.calendar_id,
    };
    const run = async (scope, sendMail) => {
      setBusy(true);
      try {
        const r = editor.id
          ? await api.patch(`/events/${editor.id}`, { ...body, scope, recurrence_id: editor.recurrence_id, occurrence_start: editor.start, notify: sendMail })
          : await api.post('/events', { ...body, notify: sendMail });
        close(); refresh();
        notify(r.mail?.error ? `Saved, but invitations weren’t sent: ${r.mail.error}` : r.mail?.sent ? `Saved and emailed ${r.mail.sent} guest${r.mail.sent > 1 ? 's' : ''}` : 'Event saved');
      } catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    const withMail = (scope) => (f.attendees.length ? setDialog({ type: 'send', onPick: (send) => run(scope, send), isNew: !editor.id }) : run(scope, false));
    if (editor.id && editor.recurring) setDialog({ type: 'scope', title: 'Edit recurring event', onPick: withMail });
    else withMail('all');
  };
  const input = 'h-10 px-3 rounded-lg bg-chip outline-none focus:ring-2 focus:ring-accent text-sm';
  return createPortal(
    <div className="fixed inset-0 z-[170] bg-surface overflow-y-auto scroll-thin">
      <div className="max-w-5xl mx-auto px-3 sm:px-6 py-3">
        <div className="flex items-center gap-2">
          <IconButton icon="close" label="Discard" onClick={close} />
          <input autoFocus={!f.title} value={f.title} onChange={(e) => set('title')(e.target.value)} placeholder="Add title" className="flex-1 min-w-0 text-[22px] bg-chip rounded-t-md border-b-2 border-line focus:border-accent outline-none px-3 py-2" />
          <Button onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        </div>
        {err && <p className="text-danger text-sm mt-2 ml-12">{err}</p>}
        <div className="mt-4 ml-0 sm:ml-12 flex flex-wrap items-center gap-2 text-sm">
          <input type="date" value={f.sd} onChange={(e) => { const v = e.target.value; setF((x) => ({ ...x, sd: v, ed: x.ed < v ? v : x.ed })); }} className={input} />
          {!f.all_day && <input type="time" step="900" value={f.st} onChange={(e) => {
            const v = e.target.value; const dur = endMs - startMs; const ns = fromLocalInput(f.sd, v); const ne = toLocalInput(ns + dur);
            setF((x) => ({ ...x, st: v, ed: ne.date, et: ne.time }));
          }} className={input} />}
          <span>to</span>
          {!f.all_day && <input type="time" step="900" value={f.et} onChange={(e) => set('et')(e.target.value)} className={input} />}
          <input type="date" value={f.ed} min={f.sd} onChange={(e) => set('ed')(e.target.value)} className={input} />
        </div>
        <div className="mt-3 ml-0 sm:ml-12 flex flex-wrap items-center gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={f.all_day} onChange={(e) => set('all_day')(e.target.checked)} className="w-4 h-4 accent-[var(--accent)]" />All day</label>
          <select value={f.repeat} onChange={(e) => set('repeat')(e.target.value)} className={input}>
            {opts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            {f.repeat === 'custom' && <option value="custom">{describeRepeat(f.recurrence)}</option>}
          </select>
          {f.repeat !== 'none' && (
            <label className="flex items-center gap-2 text-fg2">Ends
              <input type="date" value={(f.repeat === 'custom' ? f.recurrence?.until : f.until) || ''} min={f.sd}
                onChange={(e) => (f.repeat === 'custom' ? set('recurrence')({ ...f.recurrence, until: e.target.value || null, count: null }) : setF((x) => ({ ...x, until: e.target.value, repeat: 'custom', recurrence: { ...opts.find((o) => o.key === x.repeat).value, until: e.target.value } })))} className={input} />
            </label>
          )}
        </div>
        <div className="mt-6 grid md:grid-cols-[1fr_320px] gap-8">
          <div className="space-y-4">
            <Field icon="place"><input value={f.location} onChange={(e) => set('location')(e.target.value)} placeholder="Add location or video call link" className={`${input} w-full`} /></Field>
            <Field icon="bell">
              <div className="space-y-2">
                {f.reminders.map((m, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <select value={m} onChange={(e) => set('reminders')(f.reminders.map((x, j) => (j === i ? Number(e.target.value) : x)))} className={input}>
                      {REMINDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      {!REMINDERS.some(([v]) => v === m) && <option value={m}>{m} minutes before</option>}
                    </select>
                    <IconButton icon="close" label="Remove reminder" onClick={() => set('reminders')(f.reminders.filter((_, j) => j !== i))} />
                  </div>
                ))}
                <button type="button" className="text-sm text-accent" onClick={() => set('reminders')([...f.reminders, 30])}>Add notification</button>
              </div>
            </Field>
            <Field icon="event">
              <div className="flex flex-wrap gap-2">
                <select value={f.calendar_id} onChange={(e) => set('calendar_id')(e.target.value)} className={input}>
                  {calendars.filter((c) => !c.virtual).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <select value={f.transparency} onChange={(e) => set('transparency')(e.target.value)} className={input}>
                  <option value="opaque">Busy</option><option value="transparent">Free</option>
                </select>
              </div>
            </Field>
            <Field icon="notes"><textarea value={f.description} onChange={(e) => set('description')(e.target.value)} rows={6} placeholder="Add description" className="w-full p-3 rounded-lg bg-chip outline-none focus:ring-2 focus:ring-accent text-sm" /></Field>
          </div>
          <div>
            <h3 className="font-medium mb-2">Guests</h3>
            <div className="relative" data-keep-popover>
              <input value={guest} onChange={(e) => setGuest(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addGuest()} placeholder="Add guests" className={`${input} w-full`} />
              {sugg.length > 0 && (
                <div className="absolute z-10 left-0 right-0 mt-1 bg-menu rounded-lg shadow-lg py-1">
                  {sugg.map((p) => (
                    <button key={p.email} type="button" onClick={() => addGuest(p)} className="w-full flex items-center gap-3 px-3 py-2 hover:bg-hover text-left text-sm">
                      <Avatar src={p.picture} name={p.name} address={p.email} size={28} /><span className="min-w-0"><span className="block truncate">{p.name}</span><span className="block text-xs text-fg2 truncate">{p.email}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <ul className="mt-3 space-y-1">
              {f.attendees.map((a) => (
                <li key={a.email} className="group flex items-center gap-2 text-sm py-1">
                  <Avatar name={a.name} address={a.email} size={28} />
                  <span className="flex-1 min-w-0 truncate">{a.name || a.email}{a.status && a.status !== 'needs-action' && <span className="text-xs text-fg2"> · {STATUS[a.status]}</span>}</span>
                  <IconButton icon="close" label={`Remove ${a.email}`} size={30} onClick={() => set('attendees')(f.attendees.filter((x) => x.email !== a.email))} />
                </li>
              ))}
            </ul>
            {f.attendees.length > 0 && <p className="text-xs text-fg2 mt-3">Guests get an email invitation from your {me.brand} Mail address and can answer Yes, Maybe or No from any mail app.</p>}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
const Field = ({ icon, children }) => <div className="flex gap-4"><Icon name={icon} className="text-fg2 mt-2.5 shrink-0" /><div className="flex-1 min-w-0">{children}</div></div>;

// ---------------------------------------------------------------- small dialogs

export function Dialogs() {
  const { dialog, setDialog } = useApp();
  if (!dialog) return null;
  const close = () => setDialog(null);
  if (dialog.type === 'scope') return <ScopeDialog {...dialog} close={close} />;
  if (dialog.type === 'send') {
    return (
      <Modal open onClose={close} title={dialog.isNew ? 'Send invitation emails?' : 'Send update emails?'} width={460}
        footer={<><Button variant="text" onClick={() => { close(); dialog.onPick(false); }}>Don’t send</Button><Button onClick={() => { close(); dialog.onPick(true); }}>Send</Button></>}>
        <p className="text-sm text-fg2">{dialog.isNew ? 'Would you like to send invitation emails to guests?' : 'Would you like to send update emails to existing guests?'}</p>
      </Modal>
    );
  }
  if (dialog.type === 'calendar') return <CalendarDialog cal={dialog.cal} close={close} />;
  return null;
}

function ScopeDialog({ title, onPick, close, noFollowing }) {
  const [v, setV] = useState('this');
  return (
    <Modal open onClose={close} title={title} width={380} footer={<><Button variant="text" onClick={close}>Cancel</Button><Button onClick={() => { close(); onPick(v); }}>OK</Button></>}>
      <div className="space-y-3 text-sm">
        {[['this', 'This event'], !noFollowing && ['following', 'This and following events'], ['all', 'All events']].filter(Boolean).map(([k, l]) => (
          <label key={k} className="flex items-center gap-3"><input type="radio" name="scope" checked={v === k} onChange={() => setV(k)} className="w-4 h-4 accent-[var(--accent)]" />{l}</label>
        ))}
      </div>
    </Modal>
  );
}

const COLORS = ['#d50000', '#e67c73', '#f4511e', '#f6bf26', '#33b679', '#0b8043', '#039be5', '#3f51b5', '#7986cb', '#8e24aa', '#616161', '#4b55c9', '#e0609b', '#2bb3a3'];

function CalendarDialog({ cal, close }) {
  const { loadCalendars, refresh, notify, me } = useApp();
  const [f, setF] = useState({ name: cal?.name || '', description: cal?.description || '', color: cal?.color || COLORS[11] });
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);
  const save = async () => {
    setBusy(true);
    try {
      if (cal) await api.patch(`/calendars/${cal.id}`, f); else await api.post('/calendars', f);
      close(); loadCalendars(); refresh();
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  };
  const importFile = async (file) => {
    const text = await file.text();
    const r = await fetch(`/api/calendars/${cal.id}/import`, { method: 'POST', headers: { 'content-type': 'text/calendar' }, body: text }).then((x) => x.json());
    refresh(); notify(`Imported ${r.imported} event${r.imported === 1 ? '' : 's'}${r.errors?.length ? ` (${r.errors.length} skipped)` : ''}`);
  };
  const del = async () => {
    if (!confirm(`Delete “${cal.name}” and all its events?`)) return;
    try { await api.del(`/calendars/${cal.id}`); close(); loadCalendars(); refresh(); } catch (e) { notify(e.message); }
  };
  return (
    <Modal open onClose={close} title={cal ? 'Calendar settings' : 'Create new calendar'} width={520}
      footer={<><Button variant="text" onClick={close}>Cancel</Button><Button onClick={save} disabled={busy || !f.name.trim()}>{cal ? 'Save' : 'Create calendar'}</Button></>}>
      <div className="space-y-4">
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Name" className="w-full h-12 px-4 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
        <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Description" rows={3} className="w-full p-3 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
        <div className="flex flex-wrap gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={c} onClick={() => setF({ ...f, color: c })} className="w-7 h-7 rounded-full grid place-items-center" style={{ background: c }}>{f.color === c && <Icon name="check" size={16} className="text-white" />}</button>)}</div>
        {cal && (
          <div className="pt-3 border-t border-line space-y-2 text-sm">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => fileRef.current.click()}><Icon name="import" size={18} />Import .ics</Button>
              <a href={`/api/calendars/${cal.id}/export`} className="inline-flex items-center gap-2 h-10 px-6 rounded-full border border-line text-accent text-sm font-medium hover:bg-accent/10"><Icon name="export" size={18} />Export</a>
              <Button variant="text" className="!text-danger" onClick={del}>Delete</Button>
            </div>
            <input ref={fileRef} type="file" accept=".ics,text/calendar" hidden onChange={(e) => e.target.files[0] && importFile(e.target.files[0])} />
            <p className="text-xs text-fg2">Address for apps: <code>{me.dav.path}calendars/{me.user.username}/{cal.id}/</code></p>
          </div>
        )}
      </div>
    </Modal>
  );
}

