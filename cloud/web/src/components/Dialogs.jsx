import { useEffect, useState } from 'react';
import Icon, { FileIcon } from './Icons.jsx';
import { Avatar, Button, IconButton, Modal, Spinner, TextField } from './ui.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { bytes, fullDate } from '../lib/format.js';

export default function Dialogs() {
  const { dialog, setDialog } = useApp();
  const close = () => setDialog(null);
  if (!dialog) return null;
  const C = { newFolder: NewFolder, rename: Rename, move: Move, share: Share, connect: Connect, details: Details }[dialog.type];
  return C ? <C {...dialog} close={close} /> : null;
}

function NewFolder({ parent, close }) {
  const { refresh, notify } = useApp();
  const [name, setName] = useState('Untitled folder');
  const [err, setErr] = useState('');
  const go = async () => {
    try { await api.post('/folders', { parent_id: parent, name }); close(); refresh(); notify(`Folder “${name}” created`); } catch (e) { setErr(e.message); }
  };
  return (
    <Modal open onClose={close} title="New folder" width={400} footer={<><Button variant="text" onClick={close}>Cancel</Button><Button variant="text" onClick={go}>Create</Button></>}>
      <TextField value={name} onChange={setName} autoFocus onEnter={go} />
      {err && <p className="text-danger text-sm mt-2">{err}</p>}
    </Modal>
  );
}

function Rename({ file, close }) {
  const { refresh } = useApp();
  const [name, setName] = useState(file.name);
  const [err, setErr] = useState('');
  const go = async () => {
    if (name === file.name) return close();
    try { await api.patch(`/files/${file.id}`, { name }); close(); refresh(); } catch (e) { setErr(e.message); }
  };
  return (
    <Modal open onClose={close} title="Rename" width={400} footer={<><Button variant="text" onClick={close}>Cancel</Button><Button variant="text" onClick={go}>OK</Button></>}>
      <TextField value={name} onChange={setName} autoFocus selectBase={!file.folder} onEnter={go} />
      {err && <p className="text-danger text-sm mt-2">{err}</p>}
    </Modal>
  );
}

/** Folder browser used by Move. */
function Move({ files, close }) {
  const { refresh, notify } = useApp();
  const [at, setAt] = useState('root');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { setData(null); api.get(`/folders/${at}`).then(setData).catch((e) => setErr(e.message)); }, [at]);
  const moving = new Set(files.map((f) => f.id));
  const here = data?.folder?.id;
  const same = files.every((f) => f.parent_id === here);
  const go = async () => {
    try {
      await api.post('/files/move', { ids: files.map((f) => f.id), parent_id: here });
      close(); refresh();
      notify(`${files.length === 1 ? `“${files[0].name}”` : `${files.length} items`} moved to “${data.folder.parent_id ? data.folder.name : 'My Drive'}”`);
    } catch (e) { setErr(e.message); }
  };
  return (
    <Modal open onClose={close} title={`Move ${files.length === 1 ? `“${files[0].name}”` : `${files.length} items`}`} width={520}
      footer={<><Button variant="text" onClick={close}>Cancel</Button><Button disabled={!data || same || data.role === 'viewer'} onClick={go}>Move</Button></>}>
      <div className="flex items-center gap-1 text-sm mb-2 min-h-10">
        {data?.path.length > 1 && <IconButton icon="back" label="Up" size={36} onClick={() => setAt(data.path[data.path.length - 2].id)} />}
        <span className="font-medium truncate">{data ? (data.folder.parent_id ? data.folder.name : 'My Drive') : '…'}</span>
      </div>
      <div className="h-72 overflow-y-auto scroll-thin border border-line rounded-lg">
        {!data ? <div className="h-full grid place-items-center"><Spinner /></div>
          : data.items.filter((i) => i.folder).map((f) => (
            <button key={f.id} type="button" disabled={moving.has(f.id)} onClick={() => setAt(f.id)}
              className="w-full flex items-center gap-3 h-11 px-4 text-sm text-left hover:bg-hover disabled:opacity-40">
              <FileIcon kind="folder" shared={f.shared} /><span className="flex-1 truncate">{f.name}</span><Icon name="chevronRight" className="text-fg2" />
            </button>
          ))}
        {data && !data.items.some((i) => i.folder) && <p className="p-6 text-sm text-fg2 text-center">No folders here. Move into “{data.folder.parent_id ? data.folder.name : 'My Drive'}”?</p>}
      </div>
      {err && <p className="text-danger text-sm mt-2">{err}</p>}
    </Modal>
  );
}

function Share({ file, close }) {
  const { notify, refresh } = useApp();
  const [s, setS] = useState(null);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('viewer');
  const [suggest, setSuggest] = useState([]);
  const [err, setErr] = useState('');
  const [pw, setPw] = useState('');
  const [showOpts, setShowOpts] = useState(false);
  useEffect(() => { api.get(`/files/${file.id}/shares`).then(setS).catch((e) => setErr(e.message)); }, [file.id]);
  useEffect(() => {
    if (who.trim().length < 2) return setSuggest([]);
    const t = setTimeout(() => api.get(`/directory?q=${encodeURIComponent(who.trim())}`).then(setSuggest).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [who]);
  const apply = (p) => p.then((r) => { setS((x) => ({ ...x, ...r })); setErr(''); refresh(); return r; }).catch((e) => { setErr(e.message); throw e; });
  const add = async (email = who) => {
    if (!email.trim()) return;
    await apply(api.post(`/files/${file.id}/shares`, { people: [email.trim()], role })).then(() => { setWho(''); setSuggest([]); notify('Shared'); }).catch(() => {});
  };
  const copy = async (url) => { await navigator.clipboard?.writeText(url).catch(() => {}); notify('Link copied'); };
  const manage = s?.can_manage;
  return (
    <Modal open onClose={close} title={`Share “${file.name}”`} width={560} footer={<Button onClick={close}>Done</Button>}>
      {!s ? <div className="h-40 grid place-items-center"><Spinner /></div> : (
        <div className="space-y-5">
          {manage && (
            <div className="relative">
              <div className="flex gap-2">
                <input value={who} onChange={(e) => setWho(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} placeholder="Add people by name or address"
                  className="flex-1 h-12 px-4 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
                <select value={role} onChange={(e) => setRole(e.target.value)} className="h-12 px-2 rounded-lg border border-line bg-surface text-sm">
                  <option value="viewer">Viewer</option><option value="editor">Editor</option>
                </select>
              </div>
              {suggest.length > 0 && (
                <div className="absolute z-10 left-0 right-0 mt-1 bg-menu rounded-lg shadow-lg py-1">
                  {suggest.map((p) => (
                    <button key={p.email} type="button" onClick={() => add(p.email)} className="w-full flex items-center gap-3 px-4 py-2 hover:bg-hover text-left text-sm">
                      <Avatar src={p.picture} name={p.name} address={p.email} size={32} /><span><span className="block">{p.name}</span><span className="block text-xs text-fg2">{p.email}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {err && <p className="text-danger text-sm">{err}</p>}
          <div>
            <h3 className="font-medium mb-2">People with access</h3>
            <ul className="space-y-1">
              <li className="flex items-center gap-3 py-1.5"><Avatar src={s.owner.picture} name={s.owner.name} size={36} /><span className="flex-1"><span className="block text-sm">{s.owner.name}</span><span className="block text-xs text-fg2">{s.owner.email}</span></span><span className="text-sm text-fg2">Owner</span></li>
              {s.people.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-1.5">
                  <Avatar src={p.picture} name={p.name} address={p.email} size={36} />
                  <span className="flex-1 min-w-0"><span className="block text-sm truncate">{p.name}</span><span className="block text-xs text-fg2 truncate">{p.email}</span></span>
                  {manage ? (
                    <select value={p.role} onChange={(e) => (e.target.value === 'remove' ? apply(api.del(`/shares/${p.id}`)) : apply(api.patch(`/shares/${p.id}`, { role: e.target.value })))} className="h-9 px-2 rounded-lg border border-line bg-surface text-sm">
                      <option value="viewer">Viewer</option><option value="editor">Editor</option><option value="remove">Remove access</option>
                    </select>
                  ) : <span className="text-sm text-fg2">{p.role === 'editor' ? 'Editor' : 'Viewer'}</span>}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-medium mb-2">General access</h3>
            <div className="flex items-center gap-3">
              <span className={`w-9 h-9 rounded-full grid place-items-center ${s.link ? 'bg-[#c4eed0] text-[#0d652d]' : 'bg-chip text-fg2'}`}><Icon name={s.link ? 'public' : 'lock'} size={20} /></span>
              <div className="flex-1">
                {manage ? (
                  <select value={s.link ? 'link' : 'restricted'} onChange={(e) => apply(e.target.value === 'link' ? api.put(`/files/${file.id}/link`, {}) : api.del(`/files/${file.id}/link`))} className="bg-transparent text-sm font-medium -ml-1">
                    <option value="restricted">Restricted</option><option value="link">Anyone with the link</option>
                  </select>
                ) : <div className="text-sm font-medium">{s.link ? 'Anyone with the link' : 'Restricted'}</div>}
                <div className="text-xs text-fg2">{s.link ? `Anyone on the internet with the link can view${s.link.has_password ? ' (password required)' : ''}${s.link.expires_at ? ` until ${new Date(s.link.expires_at).toLocaleDateString()}` : ''}` : 'Only people with access can open with the link'}</div>
              </div>
            </div>
            {s.link && (
              <div className="mt-3 ml-12 space-y-3">
                <div className="flex gap-2">
                  <input readOnly value={s.link.url} onFocus={(e) => e.target.select()} className="flex-1 min-w-0 h-10 px-3 rounded-lg bg-chip text-sm outline-none" />
                  <Button variant="outline" onClick={() => copy(s.link.url)}><Icon name="link" size={18} />Copy link</Button>
                </div>
                {manage && <button type="button" className="text-sm text-accent" onClick={() => setShowOpts((o) => !o)}>{showOpts ? 'Hide link settings' : 'Link settings'}</button>}
                {showOpts && manage && (
                  <div className="space-y-3 text-sm">
                    <label className="flex items-center gap-2"><input type="checkbox" className="w-4 h-4 accent-[var(--accent)]" checked={s.link.allow_download} onChange={(e) => apply(api.put(`/files/${file.id}/link`, { allow_download: e.target.checked }))} />Allow downloading</label>
                    <div className="flex items-center gap-2">
                      <span className="w-24 text-fg2">Expires</span>
                      <input type="date" value={s.link.expires_at ? new Date(s.link.expires_at).toISOString().slice(0, 10) : ''} min={new Date().toISOString().slice(0, 10)}
                        onChange={(e) => apply(api.put(`/files/${file.id}/link`, { expires_at: e.target.value ? new Date(`${e.target.value}T23:59:59`).getTime() : null }))} className="h-9 px-2 rounded-lg border border-line bg-transparent" />
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-24 text-fg2">Password</span>
                      <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={s.link.has_password ? '••••••••  (set)' : 'None'} className="flex-1 h-9 px-3 rounded-lg border border-line bg-transparent outline-none" />
                      <Button variant="text" onClick={() => apply(api.put(`/files/${file.id}/link`, { password: pw })).then(() => { setPw(''); notify(pw ? 'Password set' : 'Password removed'); })}>{pw ? 'Set' : s.link.has_password ? 'Remove' : 'Set'}</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Connect({ close }) {
  const { me, notify } = useApp();
  const copy = (v) => { navigator.clipboard?.writeText(v).catch(() => {}); notify('Copied'); };
  const Row = ({ label, value }) => (
    <div className="flex items-center gap-3 py-2 border-b border-line">
      <span className="w-28 text-fg2 text-sm shrink-0">{label}</span>
      <code className="flex-1 min-w-0 truncate text-sm">{value}</code>
      <IconButton icon="copy" label={`Copy ${label}`} size={36} iconSize={18} onClick={() => copy(value)} />
    </div>
  );
  return (
    <Modal open onClose={close} title="Connect a computer or phone" width={620} footer={<Button onClick={close}>Done</Button>}>
      <p className="text-sm text-fg2">{me.cloudName} speaks <b>WebDAV</b>, so it can be added as a network drive and used like a normal folder.</p>
      <div className="mt-4">
        <Row label="Server" value={me.dav.url} />
        <Row label="Username" value={me.dav.username} />
        <div className="flex items-center gap-3 py-2">
          <span className="w-28 text-fg2 text-sm shrink-0">Password</span>
          <span className="text-sm">An app password — <a className="text-accent" href={`${me.accountsUrl}/myaccount/apppasswords`} target="_blank" rel="noreferrer">create one in your {me.brand} Account</a>{' '}(or your account password while 2-Step Verification is off).</span>
        </div>
      </div>
      <div className="mt-4 grid sm:grid-cols-2 gap-4 text-sm">
        <div><h3 className="font-medium mb-1">Windows</h3><p className="text-fg2">File Explorer → This PC → <i>Map network drive</i> → paste the server address → tick <i>Connect using different credentials</i>. Windows needs <b>https://</b> for this, unless you allow Basic auth over http in the WebClient service settings.</p></div>
        <div><h3 className="font-medium mb-1">macOS</h3><p className="text-fg2">Finder → Go → <i>Connect to Server…</i> (⌘K) → paste the server address → Connect.</p></div>
        <div><h3 className="font-medium mb-1">Linux</h3><p className="text-fg2">Files → <i>Other Locations</i> → Connect to Server: use <code>davs://</code> (or <code>dav://</code>) instead of https:// (http://).</p></div>
        <div><h3 className="font-medium mb-1">iPhone / Android</h3><p className="text-fg2">iOS Files → ⋯ → <i>Connect to Server</i>. On Android, any WebDAV app works (e.g. Material Files, FolderSync, PhotoSync to back up your camera into <code>Photos/</code>).</p></div>
      </div>
    </Modal>
  );
}

function Details({ file, close }) {
  const [d, setD] = useState(null);
  const [desc, setDesc] = useState('');
  const { refresh } = useApp();
  useEffect(() => { api.get(`/files/${file.id}`).then((x) => { setD(x); setDesc(x.description || ''); }); }, [file.id]);
  const saveDesc = () => d && desc !== d.description && api.patch(`/files/${file.id}`, { description: desc }).then(refresh);
  return (
    <Modal open onClose={close} title={file.name} width={520} footer={<Button onClick={close}>Close</Button>}>
      {!d ? <Spinner /> : (
        <div className="space-y-4 text-sm">
          {d.thumb && <img src={`${d.thumb}&s=m`} alt="" className="w-full max-h-64 object-contain rounded-lg checker" />}
          <dl className="grid grid-cols-[130px_1fr] gap-y-2">
            <dt className="text-fg2">Type</dt><dd className="flex items-center gap-2"><FileIcon kind={d.kind} size={18} />{d.folder ? 'Folder' : d.mime}</dd>
            {!d.folder && <><dt className="text-fg2">Size</dt><dd>{bytes(d.size)} ({d.size.toLocaleString()} bytes)</dd></>}
            <dt className="text-fg2">Location</dt><dd className="truncate">{d.path.slice(0, -1).map((p) => p.name).join(' / ') || '—'}</dd>
            <dt className="text-fg2">Owner</dt><dd>{d.owner.me ? 'me' : d.owner.name}</dd>
            <dt className="text-fg2">Modified</dt><dd>{fullDate(d.modified_at)}</dd>
            <dt className="text-fg2">Created</dt><dd>{fullDate(d.created_at)}</dd>
            {d.viewed_at && <><dt className="text-fg2">Opened by me</dt><dd>{fullDate(d.viewed_at)}</dd></>}
          </dl>
          {(d.role === 'owner' || d.role === 'editor') && (
            <label className="block"><span className="text-fg2">Description</span>
              <textarea value={desc} onChange={(e) => setDesc(e.target.value)} onBlur={saveDesc} rows={3} placeholder="Add a description" className="mt-1 w-full p-3 rounded-lg border border-line bg-transparent outline-none focus:border-accent" /></label>
          )}
        </div>
      )}
    </Modal>
  );
}
