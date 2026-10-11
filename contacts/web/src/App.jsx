import { useEffect, useRef, useState } from 'react';
import Bell from '../../../shared/web/Bell.jsx';
import { BrowserRouter, Routes, Route, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppProvider, useApp } from './lib/app.jsx';
import Icon, { Logo } from './components/Icons.jsx';
import { Apps, AccountMenu } from './components/Account.jsx';
import { Avatar, Button, Checkbox, Confirm, IconButton, Menu, Modal, Spinner, Toast } from './components/ui.jsx';
import { api } from './lib/api.js';

const TYPES = { emails: ['home', 'work', 'other'], phones: ['cell', 'home', 'work', 'main', 'other'], addresses: ['home', 'work', 'other'] };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const bday = (b) => {
  if (!b) return '';
  const m = b.match(/^(\d{4}|-{2})-?(\d\d)-(\d\d)$/);
  if (!m) return b;
  const d = new Date(2000, +m[2] - 1, +m[3]);
  return d.toLocaleDateString([], { month: 'long', day: 'numeric', ...(/^\d{4}$/.test(m[1]) ? {} : {}) }) + (/^\d{4}$/.test(m[1]) ? `, ${m[1]}` : '');
};

// ---------------------------------------------------------------- chrome

function Header() {
  const { me, setSidebarOpen, theme, setTheme } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  return (
    <header className="h-16 flex items-center gap-2 pl-2 pr-2 sm:pr-3 shrink-0">
      <div className="flex items-center lg:min-w-[238px] lg:pr-4 shrink-0">
        <IconButton icon="menu" label="Main menu" size={48} iconSize={24} onClick={() => setSidebarOpen((o) => !o)} />
        <button type="button" onClick={() => nav('/')} className="hidden sm:block pl-1"><Logo name={`${me.brand} Contacts`} /></button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); nav(q.trim() ? `/?q=${encodeURIComponent(q.trim())}` : '/'); }}
        className="flex-1 min-w-0 max-w-[720px] flex items-center h-12 rounded-full bg-search focus-within:bg-surface focus-within:shadow-[0_1px_1px_0_rgba(65,69,73,.3),0_1px_3px_1px_rgba(65,69,73,.15)]">
        <IconButton icon="search" label="Search" size={44} iconSize={24} className="ml-1" type="submit" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts" className="flex-1 bg-transparent outline-none text-base min-w-0 placeholder:text-fg2" />
        {q && <IconButton icon="close" label="Clear" onClick={() => { setQ(''); nav('/'); }} />}
      </form>
      <div className="flex-1 hidden sm:block" />
      <Menu align="right" width={200} trigger={({ toggle }) => <IconButton icon="theme" label="Theme" iconSize={22} className="hidden sm:grid" onClick={toggle} />}
        items={[{ header: 'Theme' }, ...[['system', 'Device default'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => ({ label: l, checked: theme === v, onClick: () => setTheme(v) }))]} />
      <Bell app="contacts" />
      <div className="hidden sm:block"><Apps accountsUrl={me.accountsUrl} /></div>
      <AccountMenu user={me.user} accountsUrl={me.accountsUrl} brand={me.brand} />
    </header>
  );
}

function Sidebar({ mobile }) {
  const { sidebarOpen, setSidebarOpen, labels, setEditing, refresh, notify, me } = useApp();
  const nav = useNavigate();
  const file = useRef(null);
  const [newLabel, setNewLabel] = useState(null);
  const [sync, setSync] = useState(false);
  if (!sidebarOpen) return null;
  const go = (to) => { nav(to); if (mobile) setSidebarOpen(false); };
  const importFile = async (f) => {
    const r = await fetch('/api/contacts/import', { method: 'POST', headers: { 'content-type': 'text/vcard' }, body: await f.text() }).then((x) => x.json());
    refresh(); notify(`Imported ${r.imported} contact${r.imported === 1 ? '' : 's'}${r.errors?.length ? ` (${r.errors.length} skipped)` : ''}`);
  };
  const link = ({ isActive }) => `flex items-center gap-4 h-10 pl-6 pr-4 rounded-full text-sm ${isActive ? 'bg-nav font-semibold' : 'hover:bg-hover'}`;
  const body = (
    <aside className={`${mobile ? 'fixed inset-y-0 left-0 z-[120] bg-bg shadow-2xl pt-3' : 'shrink-0'} w-[256px] flex flex-col pr-2 overflow-y-auto scroll-thin pb-6`}>
      <div className="py-2 pl-2 mb-3">
        <button type="button" onClick={() => setEditing({})} className="flex items-center gap-3 h-14 pl-4 pr-6 rounded-2xl bg-surface shadow-[0_1px_2px_rgba(0,0,0,.3),0_1px_3px_1px_rgba(0,0,0,.15)] hover:shadow-[0_1px_3px_rgba(0,0,0,.3),0_4px_8px_3px_rgba(0,0,0,.15)] text-sm font-medium">
          <Icon name="personAdd" size={22} />Create contact
        </button>
      </div>
      <NavLink end to="/" className={link} onClick={() => mobile && setSidebarOpen(false)}><Icon name="person" size={20} />Contacts</NavLink>
      <NavLink to="/starred" className={link} onClick={() => mobile && setSidebarOpen(false)}><Icon name="star" size={20} />Starred<span className="ml-auto text-xs text-fg2">{labels.starred || ''}</span></NavLink>
      <div className="flex items-center justify-between pl-6 pr-1 mt-5 mb-1"><span className="text-sm font-medium">Labels</span><IconButton icon="add" label="Create label" size={32} onClick={() => setNewLabel('')} /></div>
      {labels.labels.map((l) => (
        <NavLink key={l.name} to={`/label/${encodeURIComponent(l.name)}`} className={link} onClick={() => mobile && setSidebarOpen(false)}>
          <Icon name="label" size={20} /><span className="truncate">{l.name}</span><span className="ml-auto text-xs text-fg2">{l.count}</span>
        </NavLink>
      ))}
      <div className="mt-6 space-y-0.5">
        <button type="button" onClick={() => file.current.click()} className="w-full flex items-center gap-4 h-10 pl-6 rounded-full text-sm hover:bg-hover"><Icon name="import" size={20} />Import</button>
        <a href="/api/contacts-export" className="w-full flex items-center gap-4 h-10 pl-6 rounded-full text-sm hover:bg-hover"><Icon name="export" size={20} />Export</a>
        <button type="button" onClick={() => setSync(true)} className="w-full flex items-center gap-4 h-10 pl-6 rounded-full text-sm hover:bg-hover"><Icon name="phone" size={20} />Sync with your phone</button>
        <a href={me.calendarUrl} className="w-full flex items-center gap-4 h-10 pl-6 rounded-full text-sm hover:bg-hover"><Icon name="event" size={20} />{me.brand} Calendar</a>
      </div>
      <input ref={file} type="file" accept=".vcf,text/vcard" hidden onChange={(e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; }} />
      <Modal open={newLabel !== null} onClose={() => setNewLabel(null)} title="Create label" width={400}
        footer={<><Button variant="text" onClick={() => setNewLabel(null)}>Cancel</Button><Button disabled={!newLabel?.trim()} onClick={() => { const n = newLabel.trim(); setNewLabel(null); go(`/label/${encodeURIComponent(n)}`); notify(`Select contacts and choose “Add to ${n}” to fill the label`); }}>Save</Button></>}>
        <input autoFocus value={newLabel || ''} onChange={(e) => setNewLabel(e.target.value)} placeholder="Label name" className="w-full h-12 px-4 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
      </Modal>
      <Modal open={sync} onClose={() => setSync(false)} title="Sync contacts with your phone" width={560} footer={<Button onClick={() => setSync(false)}>Done</Button>}>
        <div className="text-sm space-y-3">
          <p className="text-fg2">Add a <b>CardDAV</b> account in your phone or computer’s contacts app:</p>
          <p>Server: <code>{me.dav.url}</code><br />Username: <code>{me.dav.username}</code><br />Password: an <a className="text-accent" href={`${me.accountsUrl}/myaccount/apppasswords`} target="_blank" rel="noreferrer">app password</a></p>
          <ul className="list-disc pl-5 text-fg2 space-y-1">
            <li><b>iPhone:</b> Settings → Contacts → Accounts → Add Account → Other → Add CardDAV Account.</li>
            <li><b>Android:</b> DAVx⁵ → “Login with URL and user name”.</li>
            <li><b>Thunderbird:</b> Address Book → New Address Book → Add CardDAV Address Book.</li>
          </ul>
        </div>
      </Modal>
    </aside>
  );
  if (!mobile) return body;
  return <><div className="fixed inset-0 bg-black/40 z-[110]" onClick={() => setSidebarOpen(false)} />{body}</>;
}

// ---------------------------------------------------------------- list

function List({ filter }) {
  const { label: rawLabel } = useParams();
  const label = filter === 'starred' ? 'starred' : rawLabel ? decodeURIComponent(rawLabel) : null;
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const { version, refresh, notify, labels } = useApp();
  const nav = useNavigate();
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { setSel(new Set()); }, [label, q]);
  useEffect(() => { api.get(`/contacts?${new URLSearchParams({ ...(q ? { q } : {}), ...(label ? { label } : {}) })}`).then(setList); }, [label, q, version]);
  const bulk = async (action, extra = {}) => { await api.post('/contacts/bulk', { ids: [...sel], action, ...extra }); setSel(new Set()); refresh(); };
  const title = filter === 'starred' ? 'Starred' : label || (q ? `Search: “${q}”` : 'Contacts');
  if (!list) return <div className="p-10 grid place-items-center"><Spinner /></div>;
  const all = list.length > 0 && list.every((c) => sel.has(c.id));
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-4 sm:px-6 h-16 shrink-0">
        {sel.size ? (
          <>
            <IconButton icon="close" label="Clear selection" onClick={() => setSel(new Set())} />
            <span className="text-sm mr-auto">{sel.size} selected</span>
            <Menu align="right" width={240} trigger={({ toggle }) => <IconButton icon="label" label="Manage labels" onClick={toggle} />}
              items={[{ header: 'Add to label' }, ...labels.labels.map((l) => ({ label: l.name, icon: 'label', onClick: () => bulk('label', { label: l.name }).then(() => notify(`Added to ${l.name}`)) })),
                ...(label && label !== 'starred' && !labels.labels.some((l) => l.name === label) ? [{ label, icon: 'label', onClick: () => bulk('label', { label }) }] : []),
                label && label !== 'starred' ? { label: `Remove from ${label}`, icon: 'close', onClick: () => bulk('unlabel', { label }) } : null]} />
            <IconButton icon="star" label="Star" onClick={() => bulk('star').then(() => notify('Starred'))} />
            <IconButton icon="export" label="Export" onClick={() => { location.href = `/api/contacts-export?ids=${[...sel].join(',')}`; }} />
            <IconButton icon="trash" label="Delete" onClick={() => setConfirm(true)} />
          </>
        ) : (
          <h1 className="text-[22px] flex items-baseline gap-2">{title}<span className="text-sm text-fg2">({list.length})</span></h1>
        )}
        {label && label !== 'starred' && !sel.size && (
          <Menu align="right" width={200} className="ml-auto" trigger={({ toggle }) => <IconButton icon="more" label="Label options" onClick={toggle} />} items={[
            { label: 'Rename label', icon: 'edit', onClick: async () => { const to = prompt('Rename label', label); if (to && to !== label) { await api.post('/labels/rename', { from: label, to }); refresh(); nav(`/label/${encodeURIComponent(to)}`); } } },
            { label: 'Delete label (keep contacts)', icon: 'trash', onClick: async () => { await api.post('/labels/rename', { from: label }); refresh(); nav('/'); } },
          ]} />
        )}
      </div>
      <div className="flex-1 overflow-y-auto scroll-thin pb-20">
        {!list.length ? (
          <div className="text-center py-20 text-fg2">
            <div className="w-40 h-40 rounded-full bg-chip grid place-items-center mx-auto mb-6"><Icon name={label ? 'label' : 'contacts'} size={72} className="text-accent" /></div>
            <div className="text-[22px] text-fg">{q ? 'No results' : label ? 'No contacts with this label' : 'No contacts yet'}</div>
            <p className="mt-2 text-sm">{q ? 'Try a name, address, phone number or company.' : label ? 'Select contacts and use the label button to add them.' : 'Create contacts, import a .vcf file, or sync from your phone.'}</p>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface z-10">
              <tr className="text-left text-fg2 border-b border-line h-12">
                <th className="w-14 pl-3"><Checkbox checked={all} indeterminate={sel.size > 0 && !all} onChange={(v) => setSel(v ? new Set(list.map((c) => c.id)) : new Set())} label="Select all" /></th>
                <th className="font-medium">Name</th><th className="font-medium hidden md:table-cell">Email</th><th className="font-medium hidden lg:table-cell">Phone number</th>
                <th className="font-medium hidden xl:table-cell">Job title &amp; company</th><th className="font-medium hidden md:table-cell">Labels</th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.id} onClick={() => nav(`/person/${c.id}`)} className={`group h-14 border-b border-line cursor-pointer ${sel.has(c.id) ? 'bg-selected' : 'hover:bg-hover'}`}>
                  <td className="pl-3" onClick={(e) => e.stopPropagation()}>
                    <span className={sel.size ? 'hidden' : 'group-hover:hidden'}><span className="w-10 h-10 grid place-items-center"><Avatar src={c.photo} name={c.name} address={c.emails[0]?.value} size={32} /></span></span>
                    <span className={sel.size ? '' : 'hidden group-hover:block'}><Checkbox checked={sel.has(c.id)} onChange={() => setSel((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })} /></span>
                  </td>
                  <td className="pr-4"><span className="flex items-center gap-2">{c.name}{c.starred && <Icon name="star" filled size={14} className="text-star" />}</span></td>
                  <td className="hidden md:table-cell text-fg2 truncate max-w-[240px]">{c.emails[0]?.value}</td>
                  <td className="hidden lg:table-cell text-fg2">{c.phones[0]?.value}</td>
                  <td className="hidden xl:table-cell text-fg2 truncate max-w-[240px]">{[c.title, c.org].filter(Boolean).join(', ')}</td>
                  <td className="hidden md:table-cell">{c.labels.slice(0, 3).map((l) => <span key={l} className="inline-block mr-1 px-2 py-0.5 rounded-md border border-line text-xs">{l}</span>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Confirm open={confirm} title={`Delete ${sel.size} contact${sel.size === 1 ? '' : 's'}?`} body="They’ll be removed from every device that syncs with your contacts." confirm="Delete" danger
        onClose={() => setConfirm(false)} onConfirm={() => bulk('delete').then(() => notify('Deleted'))} />
    </div>
  );
}

// ---------------------------------------------------------------- person

function Person() {
  const { id } = useParams();
  const nav = useNavigate();
  const { version, refresh, setEditing, notify, me } = useApp();
  const [c, setC] = useState(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { api.get(`/contacts/${id}`).then(setC).catch(() => nav('/')); }, [id, version, nav]);
  if (!c) return <div className="p-10 grid place-items-center"><Spinner /></div>;
  const star = async () => { await api.patch(`/contacts/${id}`, { starred: !c.starred }); refresh(); };
  const Row = ({ icon, items }) => items.length ? <div className="flex gap-4 py-2"><Icon name={icon} className="text-fg2 shrink-0 mt-0.5" /><div className="space-y-1.5 min-w-0">{items}</div></div> : null;
  return (
    <div className="h-full overflow-y-auto scroll-thin">
      <div className="flex items-center gap-1 px-2 sm:px-4 h-16">
        <IconButton icon="back" label="Back" onClick={() => nav(-1)} />
        <span className="flex-1" />
        <IconButton icon={c.starred ? 'star' : 'star'} filled={c.starred} label={c.starred ? 'Unstar' : 'Star'} onClick={star} />
        <Button onClick={() => setEditing(c)}>Edit</Button>
        <Menu align="right" width={200} trigger={({ toggle }) => <IconButton icon="more" label="More" onClick={toggle} />} items={[
          { label: 'Export', icon: 'export', onClick: () => { location.href = `/api/contacts-export?ids=${c.id}`; } },
          { label: 'Delete', icon: 'trash', onClick: () => setConfirm(true) },
        ]} />
      </div>
      <div className="px-4 sm:px-10 pb-16 max-w-4xl">
        <div className="flex flex-col sm:flex-row items-center sm:items-end gap-6 pb-6 border-b border-line">
          <Avatar src={c.photo} name={c.name} address={c.emails[0]?.value} size={160} className="text-6xl" />
          <div className="text-center sm:text-left">
            <h1 className="text-[28px]">{c.name}</h1>
            {(c.title || c.org) && <p className="text-fg2">{[c.title, c.org].filter(Boolean).join(' · ')}</p>}
            <div className="mt-2 flex flex-wrap gap-1 justify-center sm:justify-start">{c.labels.map((l) => <span key={l} className="px-2 py-0.5 rounded-md border border-line text-xs">{l}</span>)}</div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          {c.emails[0] && <a href={`${me.mailUrl}/compose?to=${encodeURIComponent(c.emails[0].value)}`} target="_blank" rel="noreferrer" className="flex flex-col items-center gap-1 text-xs"><span className="w-12 h-12 rounded-full bg-nav grid place-items-center"><Icon name="email" /></span>Email</a>}
          {c.emails[0] && <a href={`${me.calendarUrl}/`} className="flex flex-col items-center gap-1 text-xs" onClick={(e) => { e.preventDefault(); window.open(me.calendarUrl, '_blank'); }}><span className="w-12 h-12 rounded-full bg-nav grid place-items-center"><Icon name="event" /></span>Schedule</a>}
          {c.phones[0] && <a href={`tel:${c.phones[0].value}`} className="flex flex-col items-center gap-1 text-xs"><span className="w-12 h-12 rounded-full bg-nav grid place-items-center"><Icon name="phone" /></span>Call</a>}
        </div>
        <section className="mt-6 rounded-2xl border border-line p-5 max-w-xl">
          <h2 className="font-medium mb-2">Contact details</h2>
          <Row icon="email" items={c.emails.map((e, i) => <div key={i}><a className="text-accent" href={`${me.mailUrl}/compose?to=${encodeURIComponent(e.value)}`} target="_blank" rel="noreferrer">{e.value}</a> <span className="text-xs text-fg2">· {cap(e.type)}</span></div>)} />
          <Row icon="phone" items={c.phones.map((p, i) => <div key={i}><a href={`tel:${p.value}`}>{p.value}</a> <span className="text-xs text-fg2">· {cap(p.type)}</span></div>)} />
          <Row icon="place" items={c.addresses.map((a, i) => <div key={i} className="whitespace-pre-line">{[a.street, [a.city, a.region, a.postcode].filter(Boolean).join(' '), a.country].filter(Boolean).join('\n')} <span className="text-xs text-fg2">· {cap(a.type)}</span></div>)} />
          <Row icon="cake" items={c.birthday ? [<div key="b">{bday(c.birthday)}</div>] : []} />
          <Row icon="globe" items={c.urls.map((u, i) => <a key={i} className="text-accent block truncate" href={/^https?:/.test(u) ? u : `https://${u}`} target="_blank" rel="noreferrer">{u}</a>)} />
          {!c.emails.length && !c.phones.length && !c.addresses.length && !c.birthday && <p className="text-sm text-fg2">No details yet. <button type="button" className="text-accent" onClick={() => setEditing(c)}>Add some</button></p>}
        </section>
        {c.notes && <section className="mt-4 rounded-2xl border border-line p-5 max-w-xl"><h2 className="font-medium mb-2">Notes</h2><p className="text-sm whitespace-pre-wrap">{c.notes}</p></section>}
      </div>
      <Confirm open={confirm} title="Delete this contact?" body={`${c.name} will be removed from every device that syncs with your contacts.`} confirm="Delete" danger
        onClose={() => setConfirm(false)} onConfirm={async () => { await api.del(`/contacts/${id}`); refresh(); notify('Contact deleted'); nav('/'); }} />
    </div>
  );
}

// ---------------------------------------------------------------- editor

async function resizePhoto(file) {
  const img = await createImageBitmap(file);
  const s = Math.min(img.width, img.height);
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 256, 256);
  return c.toDataURL('image/jpeg', 0.85);
}

function Editor() {
  const { editing, setEditing, refresh, notify, labels } = useApp();
  const nav = useNavigate();
  const [f, setF] = useState(null);
  const [err, setErr] = useState('');
  const photoRef = useRef(null);
  useEffect(() => {
    if (!editing) return setF(null);
    setF({
      given: '', family: '', middle: '', prefix: '', suffix: '', nickname: '', org: '', title: '', notes: '', birthday: '', labels: [], starred: false, photo: null, urls: [],
      ...editing,
      emails: editing.emails?.length ? editing.emails : [{ type: 'home', value: '' }],
      phones: editing.phones?.length ? editing.phones : [{ type: 'cell', value: '' }],
      addresses: editing.addresses || [],
    });
    setErr('');
  }, [editing]);
  if (!editing || !f) return null;
  const close = () => setEditing(null);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const setItem = (k, i, patch) => setF((x) => ({ ...x, [k]: x[k].map((it, j) => (j === i ? { ...it, ...patch } : it)) }));
  const save = async () => {
    const body = { ...f, emails: f.emails.filter((e) => e.value.trim()), phones: f.phones.filter((p) => p.value.trim()), addresses: f.addresses.filter((a) => a.street || a.city || a.country), urls: f.urls.filter(Boolean) };
    if (!body.given && !body.family && !body.org && !body.emails.length && !body.phones.length) return setErr('Add a name, company, email or phone number.');
    if (editing.photo && body.photo === editing.photo && editing.id) delete body.photo; // unchanged (list URLs aren't data URLs)
    try {
      const r = editing.id ? await api.patch(`/contacts/${editing.id}`, body) : await api.post('/contacts', body);
      close(); refresh(); notify(editing.id ? 'Contact saved' : 'Contact created'); nav(`/person/${r.id}`);
    } catch (e) { setErr(e.message); }
  };
  const input = 'h-11 px-3 rounded-lg border border-line bg-transparent outline-none focus:border-accent text-sm min-w-0';
  const multi = (k, placeholder, fieldType) => (
    <div className="space-y-2">
      {f[k].map((it, i) => (
        <div key={i} className="flex gap-2">
          <input value={it.value} type={fieldType} onChange={(e) => setItem(k, i, { value: e.target.value })} placeholder={placeholder} className={`${input} flex-1`} />
          <select value={it.type} onChange={(e) => setItem(k, i, { type: e.target.value })} className={`${input} w-28 bg-surface`}>{TYPES[k].map((t) => <option key={t} value={t}>{cap(t)}</option>)}{!TYPES[k].includes(it.type) && <option value={it.type}>{cap(it.type)}</option>}</select>
          <IconButton icon="close" label="Remove" onClick={() => set(k)(f[k].filter((_, j) => j !== i))} />
        </div>
      ))}
      <button type="button" className="text-sm text-accent" onClick={() => set(k)([...f[k], { type: TYPES[k][0], value: '' }])}>Add {placeholder.toLowerCase()}</button>
    </div>
  );
  return (
    <Modal open onClose={close} title={editing.id ? 'Edit contact' : 'Create contact'} width={640}
      footer={<><Button variant="text" onClick={close}>Cancel</Button><Button onClick={save}>Save</Button></>}>
      <div className="space-y-5">
        <div className="flex items-center gap-4">
          <button type="button" onClick={() => photoRef.current.click()} className="relative group" aria-label="Change photo">
            <Avatar src={f.photo} name={`${f.given} ${f.family}`} size={96} />
            <span className="absolute inset-0 rounded-full bg-black/40 text-white text-xs grid place-items-center opacity-0 group-hover:opacity-100">Change</span>
          </button>
          {f.photo && <button type="button" className="text-sm text-accent" onClick={() => set('photo')(null)}>Remove photo</button>}
          <input ref={photoRef} type="file" accept="image/*" hidden onChange={async (e) => { if (e.target.files[0]) set('photo')(await resizePhoto(e.target.files[0])); }} />
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <input value={f.given} onChange={(e) => set('given')(e.target.value)} placeholder="First name" className={input} autoFocus />
          <input value={f.family} onChange={(e) => set('family')(e.target.value)} placeholder="Last name" className={input} />
          <input value={f.org} onChange={(e) => set('org')(e.target.value)} placeholder="Company" className={input} />
          <input value={f.title} onChange={(e) => set('title')(e.target.value)} placeholder="Job title" className={input} />
        </div>
        <div><h3 className="text-sm font-medium mb-2 flex items-center gap-2"><Icon name="email" size={18} />Email</h3>{multi('emails', 'Email', 'email')}</div>
        <div><h3 className="text-sm font-medium mb-2 flex items-center gap-2"><Icon name="phone" size={18} />Phone</h3>{multi('phones', 'Phone', 'tel')}</div>
        <div>
          <h3 className="text-sm font-medium mb-2 flex items-center gap-2"><Icon name="place" size={18} />Address</h3>
          {f.addresses.map((a, i) => (
            <div key={i} className="grid grid-cols-2 gap-2 mb-3">
              <input value={a.street} onChange={(e) => setItem('addresses', i, { street: e.target.value })} placeholder="Street" className={`${input} col-span-2`} />
              <input value={a.city} onChange={(e) => setItem('addresses', i, { city: e.target.value })} placeholder="City" className={input} />
              <input value={a.region} onChange={(e) => setItem('addresses', i, { region: e.target.value })} placeholder="State / region" className={input} />
              <input value={a.postcode} onChange={(e) => setItem('addresses', i, { postcode: e.target.value })} placeholder="Postal code" className={input} />
              <input value={a.country} onChange={(e) => setItem('addresses', i, { country: e.target.value })} placeholder="Country" className={input} />
            </div>
          ))}
          <button type="button" className="text-sm text-accent" onClick={() => set('addresses')([...f.addresses, { type: 'home', street: '', city: '', region: '', postcode: '', country: '' }])}>Add address</button>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="text-sm"><span className="flex items-center gap-2 font-medium mb-2"><Icon name="cake" size={18} />Birthday</span><input type="date" value={/^\d{4}-\d\d-\d\d$/.test(f.birthday) ? f.birthday : ''} onChange={(e) => set('birthday')(e.target.value)} className={`${input} w-full`} /></label>
          <label className="text-sm"><span className="flex items-center gap-2 font-medium mb-2"><Icon name="globe" size={18} />Website</span><input value={f.urls[0] || ''} onChange={(e) => set('urls')([e.target.value, ...f.urls.slice(1)])} placeholder="https://" className={`${input} w-full`} /></label>
        </div>
        <div>
          <h3 className="text-sm font-medium mb-2 flex items-center gap-2"><Icon name="label" size={18} />Labels</h3>
          <div className="flex flex-wrap gap-2">
            {[...new Set([...labels.labels.map((l) => l.name), ...f.labels])].map((l) => (
              <button type="button" key={l} onClick={() => set('labels')(f.labels.includes(l) ? f.labels.filter((x) => x !== l) : [...f.labels, l])}
                className={`px-3 h-8 rounded-lg border text-sm ${f.labels.includes(l) ? 'bg-nav border-transparent' : 'border-line'}`}>{f.labels.includes(l) && '✓ '}{l}</button>
            ))}
            <input placeholder="New label + Enter" onKeyDown={(e) => { if (e.key === 'Enter' && e.currentTarget.value.trim()) { set('labels')([...f.labels, e.currentTarget.value.trim()]); e.currentTarget.value = ''; } }} className={`${input} !h-8 w-40`} />
          </div>
        </div>
        <label className="block text-sm"><span className="flex items-center gap-2 font-medium mb-2"><Icon name="notes" size={18} />Notes</span><textarea value={f.notes} onChange={(e) => set('notes')(e.target.value)} rows={3} className="w-full p-3 rounded-lg border border-line bg-transparent outline-none focus:border-accent" /></label>
        {err && <p className="text-danger text-sm">{err}</p>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- app

function Layout({ children }) {
  const { me } = useApp();
  const [mobile, setMobile] = useState(window.innerWidth < 1024);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 1024); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  if (me.loading) return <div className="h-full grid place-items-center"><Spinner size={40} /></div>;
  if (!me.user) return <SignIn brand={me.brand} />;
  return (
    <div className="h-full flex flex-col">
      <Header />
      <div className="flex-1 flex min-h-0">
        <Sidebar mobile={mobile} />
        <main className="flex-1 min-w-0 bg-surface sm:rounded-2xl sm:mr-4 sm:mb-4 overflow-hidden">{children}</main>
      </div>
      <Editor />
      <Toast />
    </div>
  );
}

function SignIn({ brand = 'Mirai' }) {
  return (
    <div className="relative h-full overflow-auto grid place-items-center p-6 text-center text-[#E6EFFF] bg-[#1A1F3D]">
      <div className="absolute inset-0 bg-[url(/brand/city.jpg)] bg-cover bg-center scale-105 blur-[2px]" aria-hidden="true" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#1A1F3D]/40 via-[#1A1F3D]/60 to-[#1A1F3D]/95" aria-hidden="true" />
      <div className="relative flex flex-col items-center gap-5 max-w-md">
        <img src="/favicon.svg" width="96" height="96" alt="" />
        <div className="text-4xl flex items-center"><span className="wm">{brand}</span>{brand === 'Mirai' && <span className="wm-kanji -ml-1 mr-3" lang="ja">未<br />来</span>}</div>
        <div className="font-head font-light text-2xl -mt-3">Contacts</div>
        <p className="font-head text-xs tracking-[.3em] uppercase text-[#c9d4ff]">Everyone, everywhere.</p>
        <p className="text-[#d5ddff]">One address book for {brand} Mail, Calendar and your phone.</p>
        <a href={`/auth/login?return=${encodeURIComponent(location.pathname)}`} className="mt-2 h-12 w-64 rounded-full brand-grad font-head font-semibold tracking-wide grid place-items-center shadow-[0_4px_24px_rgba(180,156,255,.45)] hover:brightness-105">Sign in</a>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route path="/person/:id" element={<Layout><Person /></Layout>} />
          <Route path="/starred" element={<Layout><List filter="starred" /></Layout>} />
          <Route path="/label/:label" element={<Layout><List /></Layout>} />
          <Route path="*" element={<Layout><List /></Layout>} />
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
