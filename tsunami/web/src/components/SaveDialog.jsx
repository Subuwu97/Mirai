import { useEffect, useState } from 'react';
import { Modal, Button, Field, Select } from './ui.jsx';
import Icon from './Icons.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';

export default function SaveDialog({ open, onClose, videoId }) {
  const { notify } = useApp();
  const [lists, setLists] = useState(null);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [vis, setVis] = useState('private');

  useEffect(() => {
    if (!open) return;
    setCreating(false); setTitle('');
    api.get(`/videos/${videoId}/playlists`).then(setLists).catch(() => setLists([]));
  }, [open, videoId]);

  const toggle = async (p) => {
    const has = !p.has;
    setLists((ls) => ls.map((x) => (x.id === p.id ? { ...x, has } : x)));
    if (has) await api.put(`/playlists/${p.id}/items/${videoId}`); else await api.del(`/playlists/${p.id}/items/${videoId}`);
    notify(has ? `Saved to ${p.title}` : `Removed from ${p.title}`);
  };

  const create = async () => {
    if (!title.trim()) return;
    await api.post('/playlists', { title, visibility: vis, video_id: videoId });
    notify(`Saved to ${title}`);
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="Save video to…" width={340}>
      <div className="flex flex-col">
        {(lists || []).map((p) => (
          <label key={p.id} className="flex items-center gap-4 py-2 cursor-pointer">
            <input type="checkbox" checked={p.has} onChange={() => toggle(p)} className="w-5 h-5 accent-[var(--color-accent)]" />
            <span className="flex-1 truncate">{p.title}</span>
            <Icon name={p.visibility === 'public' ? 'globe' : p.visibility === 'unlisted' ? 'link' : 'lock'} size={18} className="text-fg2" />
          </label>
        ))}
      </div>
      {creating ? (
        <div className="space-y-3 mt-3">
          <Field label="Name" value={title} onChange={setTitle} max={150} autoFocus />
          <Select label="Visibility" value={vis} onChange={setVis} options={[{ value: 'private', label: 'Private' }, { value: 'unlisted', label: 'Unlisted' }, { value: 'public', label: 'Public' }]} />
          <div className="flex justify-end"><Button variant="text" onClick={create} disabled={!title.trim()}>Create</Button></div>
        </div>
      ) : (
        <button type="button" onClick={() => setCreating(true)} className="flex items-center gap-4 py-3 w-full text-left mt-1"><Icon name="create" />New playlist</button>
      )}
    </Modal>
  );
}
