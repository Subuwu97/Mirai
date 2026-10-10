import { useEffect } from 'react';
import { FileIcon } from '../components/Icons.jsx';
import { Spinner } from '../components/ui.jsx';
import { useApp } from '../lib/app.jsx';
import { bytes, shortDate } from '../lib/format.js';

const PARTS = [['images', 'Photos & images', '#FF7EB6'], ['videos', 'Videos', '#B49CFF'], ['documents', 'Documents', '#5CC8FF'], ['audio', 'Audio', '#4b55c9'], ['other', 'Other', '#8f99b8'], ['trash', 'Trash', '#c3cae6']];

export default function Storage() {
  const { storage, refreshStorage, setPreview } = useApp();
  useEffect(() => { refreshStorage(); }, [refreshStorage]);
  if (!storage) return <div className="h-full grid place-items-center"><Spinner /></div>;
  const pct = (n) => (n / storage.quota) * 100;
  const files = storage.largest;
  return (
    <div className="h-full overflow-y-auto scroll-thin px-4 sm:px-8 py-6">
      <h1 className="text-[22px]">Storage</h1>
      <div className="mt-6 max-w-3xl">
        <div className="text-4xl font-head font-light">{bytes(storage.used)} <span className="text-lg text-fg2">of {bytes(storage.quota, 0)} used</span></div>
        <div className="mt-4 h-3 rounded-full bg-line overflow-hidden flex">
          {PARTS.map(([k, , c]) => storage.breakdown[k] > 0 && <div key={k} style={{ width: `${Math.max(0.5, pct(storage.breakdown[k]))}%`, background: c }} title={k} />)}
        </div>
        <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          {PARTS.map(([k, l, c]) => (
            <li key={k} className="flex items-center gap-2"><span className="w-3 h-3 rounded-full" style={{ background: c }} />{l}<span className="text-fg2">{bytes(storage.breakdown[k])}</span></li>
          ))}
        </ul>
        <p className="text-xs text-fg2 mt-3">Items in Trash count toward your storage until they’re deleted forever (automatically after 30 days).</p>
      </div>
      <h2 className="text-base font-medium mt-10 mb-2">Files using storage</h2>
      <div className="border-t border-line">
        {files.map((f, i) => (
          <button type="button" key={f.id} onClick={() => setPreview({ items: files, index: i })} className="w-full grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_140px_120px] items-center h-12 px-2 border-b border-line text-sm hover:bg-hover text-left">
            <span className="flex items-center gap-3 min-w-0"><FileIcon kind={f.kind} /><span className="truncate">{f.name}</span></span>
            <span className="hidden sm:block text-fg2">{shortDate(f.modified_at)}</span>
            <span className="text-fg2 text-right">{bytes(f.size)}</span>
          </button>
        ))}
        {!files.length && <p className="p-6 text-sm text-fg2">Nothing here yet.</p>}
      </div>
    </div>
  );
}
