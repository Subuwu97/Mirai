import { useEffect, useState } from 'react';
import { Modal, Button } from './ui.jsx';
import Icon from './Icons.jsx';
import { useApp } from '../lib/app.jsx';
import { api } from '../lib/api.js';

const toHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
const toText = (h) => (h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function Row({ title, hint, children }) {
  return (
    <div className="flex flex-col sm:flex-row gap-2 sm:gap-8 py-5 border-b border-line">
      <div className="sm:w-48 shrink-0"><div className="font-medium text-sm">{title}</div>{hint && <div className="text-xs text-fg2 mt-1">{hint}</div>}</div>
      <div className="flex-1 text-sm">{children}</div>
    </div>
  );
}

const Radio = ({ name, value, current, onChange, children }) => (
  <label className="flex items-center gap-3 py-1 cursor-pointer"><input type="radio" name={name} checked={current === value} onChange={() => onChange(value)} className="w-4 h-4 accent-[var(--accent)]" />{children}</label>
);

export default function Settings() {
  const { settingsOpen, setSettingsOpen, me, loadMe, theme, setTheme, notify } = useApp();
  const [tab, setTab] = useState('general');
  const [f, setF] = useState(null);
  const [status, setStatus] = useState(null);
  const [notif, setNotif] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');

  useEffect(() => {
    if (!settingsOpen || !me.mailbox) return;
    const st = me.mailbox.settings || {};
    const v = st.vacation || {};
    const day = (ms) => (ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60e3).toISOString().slice(0, 10) : '');
    setF({ signature: toText(me.mailbox.signature), images: st.images || 'ask', undo: st.undo ?? 5, density: st.density || 'default',
      vacation: { enabled: !!v.enabled, start: day(v.start), end: day(v.end), subject: v.subject || '', message: v.message || '', contactsOnly: !!v.contactsOnly, domainOnly: !!v.domainOnly } });
    api.get('/status').then(setStatus).catch(() => {});
  }, [settingsOpen, me.mailbox]);

  if (!settingsOpen || !f) return null;
  const save = async () => {
    const v = f.vacation;
    if (v.enabled && !v.message.trim()) { notify('Write a message for your vacation responder.'); setTab('general'); return; }
    const toMs = (d) => (d ? new Date(`${d}T00:00:00`).getTime() : null);
    await api.patch('/settings', { signature: f.signature.trim() ? toHtml(f.signature.trim()) : '', settings: { images: f.images, undo: Number(f.undo), density: f.density,
      vacation: { ...v, start: toMs(v.start), end: toMs(v.end) } } });
    await loadMe();
    setSettingsOpen(false);
    notify('Your preferences have been saved.');
  };
  const m = me.mailbox;

  return (
    <Modal open onClose={() => setSettingsOpen(false)} title="Settings" width={820}
      footer={tab === 'general' || tab === 'accounts' ? <><Button variant="text" onClick={() => setSettingsOpen(false)}>Cancel</Button><Button onClick={save}>Save Changes</Button></> : <Button variant="text" onClick={() => setSettingsOpen(false)}>Close</Button>}>
      <div className="flex gap-6 border-b border-line text-sm -mt-2 overflow-x-auto no-scrollbar sticky -top-px z-10 bg-surface">
        {[['general', 'General'], ['filters', 'Filters and Blocked Addresses'], ['imap', 'Forwarding and POP/IMAP'], ['accounts', 'Accounts'], ['shortcuts', 'Keyboard shortcuts']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`h-10 border-b-[3px] whitespace-nowrap ${tab === k ? 'border-accent text-accent font-medium' : 'border-transparent text-fg2'}`}>{l}</button>
        ))}
      </div>
      {tab === 'general' && (
        <>
          <Row title="Theme">
            {[['system', 'Device default'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => <Radio key={k} name="theme" value={k} current={theme} onChange={setTheme}>{l}</Radio>)}
          </Row>
          <Row title="Density">
            {[['default', 'Default'], ['comfortable', 'Comfortable'], ['compact', 'Compact']].map(([k, l]) => <Radio key={k} name="density" value={k} current={f.density} onChange={(density) => setF({ ...f, density })}>{l}</Radio>)}
          </Row>
          <Row title="Undo Send" hint="Send cancellation period">
            <select value={f.undo} onChange={(e) => setF({ ...f, undo: Number(e.target.value) })} className="h-9 px-2 rounded border border-line bg-surface">
              {[0, 5, 10, 20, 30].map((s) => <option key={s} value={s}>{s ? `${s} seconds` : 'Off'}</option>)}
            </select>
          </Row>
          <Row title="Images" hint="Remote images can tell senders when you open a message.">
            <Radio name="images" value="always" current={f.images} onChange={(images) => setF({ ...f, images })}>Always display external images</Radio>
            <Radio name="images" value="ask" current={f.images} onChange={(images) => setF({ ...f, images })}>Ask before displaying external images</Radio>
          </Row>
          <Row title="Signature" hint="Appended at the end of all outgoing messages">
            <textarea value={f.signature} onChange={(e) => setF({ ...f, signature: e.target.value })} rows={4} placeholder={`${m.name}\n${m.address}`} className="w-full rounded border border-line bg-transparent p-2 outline-none focus:border-accent" />
          </Row>
          <Row title="Vacation responder" hint="Sends an automated reply to incoming messages. Each sender gets it at most once every 4 days.">
            <Radio name="vac" value={false} current={f.vacation.enabled} onChange={() => setF({ ...f, vacation: { ...f.vacation, enabled: false } })}>Vacation responder off</Radio>
            <Radio name="vac" value current={f.vacation.enabled} onChange={() => setF({ ...f, vacation: { ...f.vacation, enabled: true } })}>Vacation responder on</Radio>
            <div className={`mt-3 space-y-3 ${f.vacation.enabled ? '' : 'opacity-50 pointer-events-none'}`}>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2">First day: <input type="date" value={f.vacation.start} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, start: e.target.value } })} className="h-9 px-2 rounded border border-line bg-surface" /></label>
                <label className="flex items-center gap-2">Last day: <input type="date" value={f.vacation.end} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, end: e.target.value } })} className="h-9 px-2 rounded border border-line bg-surface" /></label>
              </div>
              <input value={f.vacation.subject} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, subject: e.target.value } })} placeholder="Subject (optional — defaults to Re: original subject)" className="w-full h-10 px-3 rounded border border-line bg-transparent outline-none focus:border-accent" />
              <textarea value={f.vacation.message} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, message: e.target.value } })} rows={5} placeholder="Message" className="w-full rounded border border-line bg-transparent p-2 outline-none focus:border-accent" />
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.vacation.contactsOnly} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, contactsOnly: e.target.checked } })} className="w-4 h-4 accent-[var(--accent)]" />Only send a response to people I've emailed</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.vacation.domainOnly} onChange={(e) => setF({ ...f, vacation: { ...f.vacation, domainOnly: e.target.checked } })} className="w-4 h-4 accent-[var(--accent)]" />Only send a response to people at {status?.domain || 'my domain'}</label>
            </div>
          </Row>
          <Row title="Desktop notifications">
            {notif === 'granted' ? <span className="flex items-center gap-2 text-[#188038]"><Icon name="check" />On — you'll be notified of new mail while this tab is open.</span>
              : notif === 'unsupported' ? 'Not supported by this browser.'
                : <Button variant="outline" onClick={() => Notification.requestPermission().then(setNotif)}>Turn on notifications</Button>}
          </Row>
        </>
      )}
      {tab === 'accounts' && (
        <>
          <Row title="Your address">{m.name} &lt;{m.address}&gt;</Row>
          <Row title="Change account settings" hint="Name, photo, password, 2-Step Verification and recovery email live in your account">
            <a className="text-accent font-medium" href={`${me.accountsUrl}/myaccount`} target="_blank" rel="noreferrer">Manage your Mirai Account</a>
            <div className="mt-2 flex gap-4"><a className="text-accent" href={`${me.accountsUrl}/myaccount/security`} target="_blank" rel="noreferrer">Security</a><a className="text-accent" href={`${me.accountsUrl}/myaccount/two-step`} target="_blank" rel="noreferrer">2-Step Verification</a></div>
          </Row>
          <Row title="Sending to other domains">
            {status ? (status.outbound === 'off' ? <span>Off — this server only delivers between @{status.domain} addresses.</span>
              : status.outbound === 'relay' ? <span>On, through your relay provider.</span>
                : <span>On, delivered directly to recipients' mail servers.</span>) : '…'}
            {status?.queue > 0 && <div className="text-fg2 mt-1">{status.queue} message{status.queue > 1 ? 's' : ''} waiting to be delivered.</div>}
          </Row>
        </>
      )}
      {tab === 'filters' && <FiltersTab />}
      {tab === 'imap' && <ImapTab status={status} m={m} accountsUrl={me.accountsUrl} />}
      {tab === 'shortcuts' && <ShortcutList />}
    </Modal>
  );
}

const SHORTCUTS = [
  ['c', 'Compose'], ['/', 'Search mail'], ['j / k', 'Older / newer conversation'], ['o or Enter', 'Open conversation'], ['u or Esc', 'Back to list'],
  ['x', 'Select conversation'], ['s', 'Star / unstar'], ['e', 'Archive'], ['#', 'Delete'], ['!', 'Report spam'],
  ['r', 'Reply'], ['a', 'Reply all'], ['f', 'Forward'], ['Shift + i', 'Mark as read'], ['Shift + u', 'Mark as unread'], ['Ctrl + Enter', 'Send'],
];

export function ShortcutList() {
  return (
    <div className="grid sm:grid-cols-2 gap-x-10 py-4 text-sm">
      {SHORTCUTS.map(([k, l]) => <div key={k} className="flex justify-between py-1.5 border-b border-line/60"><span>{l}</span><kbd className="font-mono text-xs bg-chip rounded px-2 py-0.5">{k}</kbd></div>)}
    </div>
  );
}

export function ShortcutsHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    const k = (e) => { if (e.key === '?' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) setOpen(true); };
    window.addEventListener('hrm-shortcuts', on);
    document.addEventListener('keydown', k);
    return () => { window.removeEventListener('hrm-shortcuts', on); document.removeEventListener('keydown', k); };
  }, []);
  return <Modal open={open} onClose={() => setOpen(false)} title="Keyboard shortcuts" width={720} footer={<Button variant="text" onClick={() => setOpen(false)}>Close</Button>}><ShortcutList /></Modal>;
}

// ---------------------------------------------------------------- filters

const ACTIONS = [
  ['skip_inbox', 'Skip the Inbox (Archive it)'], ['mark_read', 'Mark as read'], ['star', 'Star it'],
  ['never_spam', 'Never send it to Spam'], ['always_important', 'Always mark it as important'], ['never_important', 'Never mark it as important'],
  ['spam', 'Send it to Spam'], ['delete', 'Delete it'],
];

export function describeFilter(f, labels) {
  const c = f.criteria;
  const parts = [c.from && `from:(${c.from})`, c.to && `to:(${c.to})`, c.subject && `subject:(${c.subject})`, c.has, c.not && `-{${c.not}}`, c.attachment && 'has:attachment',
    c.size_gt && `larger:${c.size_gt}M`, c.size_lt && `smaller:${c.size_lt}M`].filter(Boolean);
  const a = f.actions;
  const label = a.label && labels.find((l) => l.id === a.label);
  const acts = [...ACTIONS.filter(([k]) => a[k]).map(([, l]) => l), label && `Apply label "${label.name}"`, a.forward && `Forward to ${a.forward}`].filter(Boolean);
  return { matches: parts.join(' '), does: acts.join(', ') };
}

export function FilterDialog({ open, onClose, initial, onSaved }) {
  const { labels, notify, refresh, refreshLabels } = useApp();
  const [c, setC] = useState(initial?.criteria || {});
  const [a, setA] = useState(initial?.actions || {});
  const [step, setStep] = useState(1);
  const [preview, setPreview] = useState(null);
  const [applyExisting, setApplyExisting] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (open) { setC(initial?.criteria || {}); setA(initial?.actions || {}); setStep(1); setErr(''); setApplyExisting(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || step !== 2) return;
    api.post('/filters/test', { criteria: c }).then(setPreview).catch(() => setPreview(null));
  }, [open, step, c]);
  if (!open) return null;
  const field = (k, label, ph) => (
    <label className="flex items-center gap-3 text-sm py-1.5"><span className="w-36 text-fg2 shrink-0">{label}</span>
      <input value={c[k] || ''} placeholder={ph} onChange={(e) => setC({ ...c, [k]: e.target.value })} className="flex-1 border-b border-line focus:border-accent outline-none bg-transparent py-1" /></label>
  );
  const save = async () => {
    setErr('');
    try {
      const body = { criteria: c, actions: a, apply_existing: applyExisting };
      const r = initial?.id ? await api.patch(`/filters/${initial.id}`, body) : await api.post('/filters', body);
      notify(r.applied ? `Filter saved and applied to ${r.applied} conversation${r.applied === 1 ? '' : 's'}.` : 'Your filter was created.');
      refresh(); onSaved?.(); onClose();
    } catch (e) { setErr(e.message); }
  };
  const newLabel = async () => {
    const name = prompt('New label name:');
    if (!name?.trim()) return;
    try { const l = await api.post('/labels', { name: name.trim() }); await refreshLabels(); setA({ ...a, label: l.id }); } catch (e) { setErr(e.message); }
  };
  return (
    <Modal open onClose={onClose} title={step === 1 ? (initial?.id ? 'Edit filter' : 'Create a filter') : 'When a message is an exact match for your search criteria:'} width={620}
      footer={step === 1
        ? <><Button variant="text" onClick={onClose}>Cancel</Button><Button onClick={() => (Object.values(c).some(Boolean) ? setStep(2) : setErr('Add at least one search criterion.'))}>Continue</Button></>
        : <><Button variant="text" onClick={() => setStep(1)}>Back</Button><Button onClick={save}>{initial?.id ? 'Update filter' : 'Create filter'}</Button></>}>
      {step === 1 ? (
        <div>
          {field('from', 'From', 'name@example.com, @shop.com')}
          {field('to', 'To')}
          {field('subject', 'Subject')}
          {field('has', 'Has the words')}
          {field('not', "Doesn't have")}
          <div className="flex flex-wrap items-center gap-4 text-sm py-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!c.attachment} onChange={(e) => setC({ ...c, attachment: e.target.checked })} className="w-4 h-4 accent-[var(--accent)]" />Has attachment</label>
            <label className="flex items-center gap-2">Larger than <input type="number" min="0" value={c.size_gt || ''} onChange={(e) => setC({ ...c, size_gt: e.target.value })} className="w-16 h-8 px-2 rounded border border-line bg-surface" /> MB</label>
          </div>
        </div>
      ) : (
        <div className="text-sm">
          {preview && <p className="text-fg2 mb-3">Matches {preview.count} existing conversation{preview.count === 1 ? '' : 's'}{preview.sample.length ? `, e.g. "${preview.sample[0].subject}" from ${preview.sample[0].from}` : ''}.</p>}
          {ACTIONS.map(([k, l]) => (
            <label key={k} className="flex items-center gap-3 py-1.5"><input type="checkbox" checked={!!a[k]} onChange={(e) => setA({ ...a, [k]: e.target.checked })} className="w-4 h-4 accent-[var(--accent)]" />{l}</label>
          ))}
          <label className="flex items-center gap-3 py-1.5"><input type="checkbox" checked={!!a.label} onChange={(e) => setA({ ...a, label: e.target.checked ? (labels[0]?.id || '') : '' })} className="w-4 h-4 accent-[var(--accent)]" />Apply the label:
            <select value={a.label || ''} onChange={(e) => (e.target.value === '__new' ? newLabel() : setA({ ...a, label: e.target.value }))} className="h-8 px-2 rounded border border-line bg-surface">
              <option value="">Choose label…</option>{labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}<option value="__new">New label…</option>
            </select></label>
          <label className="flex items-center gap-3 py-1.5"><input type="checkbox" checked={!!a.forward} onChange={(e) => setA({ ...a, forward: e.target.checked ? ' ' : '' })} className="w-4 h-4 accent-[var(--accent)]" />Forward it to:
            <input value={(a.forward || '').trim()} onChange={(e) => setA({ ...a, forward: e.target.value })} placeholder="address@example.com" className="flex-1 border-b border-line focus:border-accent outline-none bg-transparent py-1" /></label>
          <hr className="my-3 border-line" />
          <label className="flex items-center gap-3 py-1.5"><input type="checkbox" checked={applyExisting} onChange={(e) => setApplyExisting(e.target.checked)} className="w-4 h-4 accent-[var(--accent)]" />Also apply filter to {preview ? preview.count : ''} matching conversation{preview?.count === 1 ? '' : 's'}</label>
        </div>
      )}
      {err && <p className="text-danger text-sm mt-3">{err}</p>}
    </Modal>
  );
}

function FiltersTab() {
  const { labels, notify } = useApp();
  const [filters, setFilters] = useState(null);
  const [blocked, setBlocked] = useState(null);
  const [edit, setEdit] = useState(null);
  const [blockInput, setBlockInput] = useState('');
  const load = () => { api.get('/filters').then(setFilters); api.get('/blocked').then(setBlocked); };
  useEffect(load, []);
  return (
    <div className="text-sm">
      <p className="py-4 text-fg2">The following filters are applied to all incoming mail:</p>
      <div className="border-t border-line">
        {(filters || []).map((f) => {
          const d = describeFilter(f, labels);
          return (
            <div key={f.id} className="flex items-start gap-4 py-3 border-b border-line">
              <div className="flex-1 min-w-0"><div className="font-medium break-words">Matches: {d.matches}</div><div className="text-fg2 break-words">Do this: {d.does}</div></div>
              <button type="button" className="text-accent" onClick={() => setEdit(f)}>edit</button>
              <button type="button" className="text-accent" onClick={async () => { if (confirm('Delete this filter?')) { await api.del(`/filters/${f.id}`); load(); } }}>delete</button>
            </div>
          );
        })}
        {filters && !filters.length && <p className="py-3 text-fg2">You don't have any filters yet.</p>}
      </div>
      <Button variant="text" className="mt-2 -ml-4" onClick={() => setEdit({})}>Create a new filter</Button>

      <p className="pt-8 pb-3 text-fg2">The following email addresses are blocked. Messages from these addresses will appear in Spam:</p>
      <div className="border-t border-line">
        {(blocked || []).map((b) => (
          <div key={b.address} className="flex items-center py-2.5 border-b border-line"><span className="flex-1">{b.address}</span>
            <button type="button" className="text-accent" onClick={async () => { await api.del(`/blocked/${encodeURIComponent(b.address)}`); load(); notify(`${b.address} was unblocked.`); }}>unblock</button></div>
        ))}
        {blocked && !blocked.length && <p className="py-3 text-fg2">You currently have no blocked addresses.</p>}
      </div>
      <form className="flex gap-2 mt-3" onSubmit={async (e) => { e.preventDefault(); try { await api.post('/blocked', { address: blockInput }); setBlockInput(''); load(); } catch (er) { notify(er.message); } }}>
        <input value={blockInput} onChange={(e) => setBlockInput(e.target.value)} placeholder="name@example.com or @example.com" className="flex-1 h-9 px-3 rounded border border-line bg-transparent outline-none focus:border-accent" />
        <Button variant="outline" type="submit" disabled={!blockInput.trim()}>Block</Button>
      </form>
      {edit && <FilterDialog open initial={edit.id ? edit : undefined} onClose={() => setEdit(null)} onSaved={load} />}
    </div>
  );
}

// ---------------------------------------------------------------- mail apps

function Copy({ value }) {
  const { notify } = useApp();
  return <button type="button" className="font-mono bg-chip rounded px-2 py-0.5 hover:bg-line" title="Copy" onClick={() => { navigator.clipboard?.writeText(String(value)); notify('Copied.'); }}>{value}</button>;
}

function ImapTab({ status, m, accountsUrl }) {
  if (!status) return <p className="py-6 text-fg2">Loading…</p>;
  const host = status.hostname && status.hostname !== 'localhost' ? status.hostname : location.hostname;
  return (
    <div className="text-sm">
      <Row title="IMAP access" hint="Use Outlook, Thunderbird, Apple Mail, or your phone's mail app">
        {status.imap ? <span className="flex items-center gap-2 text-[#188038]"><Icon name="check" />IMAP is on</span> : <span>IMAP is turned off on this server (IMAP_ENABLED=false).</span>}
      </Row>
      {status.imap && (
        <>
          <Row title="Incoming mail (IMAP)">
            <table className="text-sm"><tbody>
              <tr><td className="pr-4 py-1 text-fg2">Server</td><td><Copy value={host} /></td></tr>
              {status.imap.tlsPort && <tr><td className="pr-4 py-1 text-fg2">Port</td><td><Copy value={status.imap.tlsPort} /> <span className="text-fg2">SSL/TLS (recommended)</span></td></tr>}
              <tr><td className="pr-4 py-1 text-fg2">{status.imap.tlsPort ? 'or' : 'Port'}</td><td><Copy value={status.imap.port} /> <span className="text-fg2">{status.imap.starttls ? 'STARTTLS' : 'no encryption — local network only'}</span></td></tr>
            </tbody></table>
          </Row>
          <Row title="Outgoing mail (SMTP)">
            <table className="text-sm"><tbody>
              <tr><td className="pr-4 py-1 text-fg2">Server</td><td><Copy value={host} /></td></tr>
              {status.smtp.tlsPort && <tr><td className="pr-4 py-1 text-fg2">Port</td><td><Copy value={status.smtp.tlsPort} /> <span className="text-fg2">SSL/TLS (recommended)</span></td></tr>}
              <tr><td className="pr-4 py-1 text-fg2">{status.smtp.tlsPort ? 'or' : 'Port'}</td><td><Copy value={status.smtp.port} /> <span className="text-fg2">{status.smtp.starttls ? 'STARTTLS' : 'no encryption — local network only'}</span></td></tr>
              <tr><td className="pr-4 py-1 text-fg2">Authentication</td><td>Normal password (required)</td></tr>
            </tbody></table>
          </Row>
          <Row title="Username and password">
            <div>Username: <Copy value={m.address} /></div>
            <div className="mt-2">Password: an <b>app password</b> from your account. <a className="text-accent font-medium" href={`${accountsUrl}/myaccount/apppasswords`} target="_blank" rel="noreferrer">Create an app password</a></div>
            <p className="text-fg2 mt-2 text-xs">While 2-Step Verification is off, your normal account password also works.</p>
          </Row>
          {status.selfSigned && (
            <Row title="Certificate">
              <p className="text-fg2">This server uses a self-signed certificate, so your mail app will ask you to confirm it the first time. Choose "Accept/Trust permanently". Add a real certificate (e.g. Let's Encrypt) with TLS_KEY / TLS_CERT to remove the warning.</p>
            </Row>
          )}
          <Row title="Folders" hint="Labels appear as folders">
            <p className="text-fg2">INBOX, Sent, Drafts, Archive (all mail not in Inbox), Spam, Trash, plus one folder per label. Moving mail to Spam in your mail app trains your spam filter.</p>
          </Row>
        </>
      )}
    </div>
  );
}
