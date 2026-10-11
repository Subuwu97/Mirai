import { useState } from 'react';
import Icon, { FileIcon } from './Icons.jsx';
import { IconButton } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { bytes } from '../lib/format.js';

const kindOf = (name) => {
  const e = name.split('.').pop().toLowerCase();
  if (/^(jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?)$/.test(e)) return 'image';
  if (/^(mp4|mov|m4v|webm|mkv|avi)$/.test(e)) return 'video';
  if (/^(mp3|m4a|wav|flac|ogg|aac)$/.test(e)) return 'audio';
  if (e === 'pdf') return 'pdf';
  return 'file';
};

export default function Uploads() {
  const { uploads, cancelUpload, retryUpload, clearUploads } = useApp();
  const [min, setMin] = useState(false);
  if (!uploads.length) return null;
  const active = uploads.filter((u) => u.status === 'queued' || u.status === 'uploading');
  const done = uploads.filter((u) => u.status === 'done').length;
  const failed = uploads.filter((u) => u.status === 'error').length;
  const total = active.reduce((n, u) => n + u.size, 0);
  const sent = active.reduce((n, u) => n + u.loaded, 0);
  const title = active.length ? `Uploading ${active.length} item${active.length === 1 ? '' : 's'}` : failed ? `${failed} upload${failed === 1 ? '' : 's'} failed` : `${done} upload${done === 1 ? '' : 's'} complete`;
  return (
    <div className="fixed right-4 bottom-4 z-[140] w-[min(380px,calc(100vw-32px))] rounded-2xl bg-surface shadow-[0_4px_8px_3px_rgba(0,0,0,.15),0_1px_3px_rgba(0,0,0,.3)] overflow-hidden">
      <div className="flex items-center gap-1 h-14 pl-5 pr-2 bg-chip">
        <span className="flex-1 font-medium">{title}</span>
        <IconButton icon={min ? 'collapse' : 'expand'} label={min ? 'Expand' : 'Minimize'} onClick={() => setMin((m) => !m)} />
        <IconButton icon="close" label="Close" onClick={() => (active.length ? cancelUpload('all') : clearUploads())} />
      </div>
      {active.length > 0 && <div className="px-5 py-2 text-xs text-fg2 flex justify-between"><span>{bytes(sent)} of {bytes(total)}</span><button type="button" className="text-accent" onClick={() => cancelUpload('all')}>Cancel all</button></div>}
      {!min && (
        <ul className="max-h-72 overflow-y-auto scroll-thin">
          {uploads.map((u) => (
            <li key={u.id} className="group flex items-center gap-3 h-12 px-5 hover:bg-hover">
              <FileIcon kind={kindOf(u.name)} />
              <span className="flex-1 min-w-0">
                <span className={`block truncate text-sm ${u.status === 'canceled' ? 'line-through text-muted' : ''}`}>{u.path ? `${u.path}/` : ''}{u.name}</span>
                {u.status === 'error' && <span className="block text-xs text-danger truncate">{u.error}</span>}
              </span>
              {u.status === 'uploading' && (
                <svg width="24" height="24" viewBox="0 0 36 36" className="-rotate-90"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--line)" strokeWidth="4" />
                  <circle cx="18" cy="18" r="15" fill="none" stroke="var(--accent)" strokeWidth="4" strokeDasharray={`${(u.loaded / Math.max(1, u.size)) * 94.2} 94.2`} /></svg>
              )}
              {u.status === 'queued' && <IconButton icon="close" label="Cancel" size={32} onClick={() => cancelUpload(u.id)} />}
              {u.status === 'uploading' && <IconButton icon="close" label="Cancel" size={32} className="hidden group-hover:grid" onClick={() => cancelUpload(u.id)} />}
              {u.status === 'done' && <Icon name="checkCircle" className="text-[#22a06b]" />}
              {u.status === 'error' && <IconButton icon="refresh" label="Retry" size={32} onClick={() => retryUpload(u.id)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
