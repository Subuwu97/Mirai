import { useEffect, useState } from 'react';
import Icon from './Icons.jsx';
import { Button, IconButton, Modal, Spinner } from './ui.jsx';
import { api } from '../lib/api.js';
import { size } from '../lib/format.js';

/**
 * Minami Cloud browser for Mail.
 *   mode 'folder' — choose where to save ("Save to Cloud"); onPick(folder)
 *   mode 'files'  — choose files to attach;                 onPick([file, …])
 */
export default function CloudPicker({ open, mode = 'folder', title, onPick, onClose }) {
  const [at, setAt] = useState('root');
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState([]);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState(null);
  useEffect(() => { if (open) { setAt('root'); setSel([]); } }, [open]);
  useEffect(() => {
    if (!open) return;
    setData(null); setErr('');
    api.get(`/cloud/folders/${at}`).then(setData).catch((e) => setErr(e.message));
  }, [open, at]);
  if (!open) return null;
  const items = (data?.items || []).filter((i) => mode === 'files' || i.folder);
  const pick = async () => {
    setBusy(true);
    try { await onPick(mode === 'folder' ? data.folder : sel); onClose(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const makeFolder = async () => {
    const f = await api.post('/cloud/folders', { parent_id: data.folder.id, name: newName || 'Untitled folder' }).catch((e) => { setErr(e.message); return null; });
    setNewName(null);
    if (f) setAt(f.id);
  };
  const here = data ? (data.folder.parent_id ? data.folder.name : 'My Drive') : '';
  return (
    <Modal open onClose={onClose} title={title || (mode === 'folder' ? 'Save to Minami Cloud' : 'Insert files using Minami Cloud')} width={560}
      footer={<>
        {mode === 'folder' && data && data.writable && <Button variant="text" className="mr-auto" onClick={() => setNewName('')}><Icon name="newFolder" size={18} />New folder</Button>}
        <Button variant="text" onClick={onClose}>Cancel</Button>
        <Button disabled={busy || !data || (mode === 'files' ? !sel.length : !data.writable)} onClick={pick}>{busy ? <Spinner size={18} /> : mode === 'folder' ? `Save in “${here}”` : `Insert${sel.length ? ` (${sel.length})` : ''}`}</Button>
      </>}>
      <div className="flex items-center gap-1 text-sm mb-2 min-h-10 flex-wrap">
        {(data?.path || []).map((p, i) => (
          <span key={p.id} className="flex items-center">
            {i > 0 && <Icon name="chevronRight" size={18} className="text-fg2" />}
            <button type="button" onClick={() => setAt(p.id)} className="px-2 py-1 rounded-full hover:bg-hover">{p.name}</button>
          </span>
        ))}
      </div>
      {newName !== null && (
        <div className="flex gap-2 mb-2">
          <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && makeFolder()} placeholder="Folder name" className="flex-1 h-10 px-3 rounded-lg border border-line bg-transparent outline-none focus:border-accent" />
          <Button onClick={makeFolder}>Create</Button>
        </div>
      )}
      <div className="h-72 overflow-y-auto scroll-thin border border-line rounded-lg">
        {err ? <p className="p-6 text-sm text-danger">{err}</p> : !data ? <div className="h-full grid place-items-center"><Spinner /></div> : !items.length
          ? <p className="p-6 text-sm text-fg2 text-center">{mode === 'folder' ? 'No folders here.' : 'This folder is empty.'}</p>
          : items.map((f) => {
            const on = sel.some((x) => x.id === f.id);
            return (
              <button key={f.id} type="button" onClick={() => (f.folder ? setAt(f.id) : setSel((s) => (on ? s.filter((x) => x.id !== f.id) : [...s, f])))}
                className={`w-full flex items-center gap-3 h-11 px-4 text-sm text-left ${on ? 'bg-selected' : 'hover:bg-hover'}`}>
                <Icon name={f.folder ? 'folder' : 'file'} className={f.folder ? 'text-fg2' : 'text-accent'} />
                <span className="flex-1 truncate">{f.name}</span>
                {!f.folder && <span className="text-xs text-fg2">{size(f.size)}</span>}
                {f.folder ? <Icon name="chevronRight" className="text-fg2" /> : on && <Icon name="check" className="text-accent" />}
              </button>
            );
          })}
      </div>
      {mode === 'files' && <p className="text-xs text-fg2 mt-2">Files are copied into the message (up to 25 MB in total). For bigger files, share a link from Minami Cloud.</p>}
    </Modal>
  );
}
