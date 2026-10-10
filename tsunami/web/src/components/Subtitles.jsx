import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './ui.jsx';
import Icon from './Icons.jsx';
import { api, uploadWithProgress } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';

const COMMON = [['en', 'English'], ['ja', 'Japanese'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt-BR', 'Portuguese (Brazil)'],
  ['it', 'Italian'], ['ko', 'Korean'], ['zh-Hans', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)'], ['ru', 'Russian'], ['ar', 'Arabic'],
  ['hi', 'Hindi'], ['id', 'Indonesian'], ['nl', 'Dutch'], ['pl', 'Polish'], ['sv', 'Swedish'], ['tr', 'Turkish'], ['uk', 'Ukrainian'], ['vi', 'Vietnamese'], ['th', 'Thai']];

/** Subtitle tracks for a video: upload .srt / .vtt / .ass per language, rename or remove them. */
export default function Subtitles({ videoId, initial, onChange }) {
  const { notify } = useApp();
  const [tracks, setTracks] = useState(initial || null);
  const [lang, setLang] = useState(() => (navigator.language || 'en').split('-')[0]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef(null);
  useEffect(() => { if (!initial && videoId) api.get(`/videos/${videoId}/subtitles`).then(setTracks).catch(() => setTracks([])); }, [videoId, initial]);
  const update = (next) => { setTracks(next); onChange?.(next); };

  const upload = async (f) => {
    if (!f) return;
    setBusy(true);
    const fd = new FormData();
    fd.append('lang', lang); fd.append('label', label); fd.append('file', f);
    try {
      const t = await uploadWithProgress(`/videos/${videoId}/subtitles`, fd);
      update([...(tracks || []), t]);
      setLabel('');
      notify(`Added ${t.label} subtitles`);
    } catch (e) { notify(e.message); } finally { setBusy(false); file.current.value = ''; }
  };
  const remove = async (t) => {
    await api.del(`/videos/${videoId}/subtitles/${t.id}`);
    update(tracks.filter((x) => x.id !== t.id));
  };

  return (
    <div>
      <h4 className="font-medium flex items-center gap-2"><Icon name="cc" size={20} />Subtitles</h4>
      <p className="text-xs text-fg2 mb-3">Upload SRT, WebVTT or ASS files. Viewers turn them on with the CC button or the <kbd className="px-1 rounded bg-chip">c</kbd> key. Subtitles inside MKV/MP4 uploads are added automatically.</p>
      <div className="space-y-1.5 mb-3">
        {(tracks || []).map((t) => (
          <div key={t.id} className="flex items-center gap-3 rounded-lg bg-chip pl-3 pr-1 h-10 text-sm">
            <span className="font-medium">{t.label}</span>
            <span className="text-xs text-fg2">{t.lang}{t.source === 'embedded' ? ' · from the video file' : ''}</span>
            <span className="flex-1" />
            <a href={t.url} download className="text-xs text-accent px-2">Download</a>
            <IconButton icon="trash" label="Remove" size={32} iconSize={18} onClick={() => remove(t)} />
          </div>
        ))}
        {tracks && !tracks.length && <p className="text-sm text-fg2">No subtitles yet.</p>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block rounded-lg border border-line px-3 pt-1.5 pb-1 text-sm">
          <span className="block text-xs text-fg2">Language</span>
          <input list="tsu-langs" value={lang} onChange={(e) => setLang(e.target.value.trim())} className="bg-transparent outline-none w-28" />
          <datalist id="tsu-langs">{COMMON.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</datalist>
        </label>
        <label className="block rounded-lg border border-line px-3 pt-1.5 pb-1 text-sm flex-1 min-w-[140px]">
          <span className="block text-xs text-fg2">Name shown to viewers (optional)</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder={COMMON.find(([c]) => c === lang)?.[1] || ''} className="bg-transparent outline-none w-full" />
        </label>
        <Button variant="tonal" disabled={busy || !videoId || !lang} onClick={() => file.current.click()}><Icon name="add" size={20} />{busy ? 'Adding…' : 'Add file'}</Button>
        <input ref={file} type="file" accept=".srt,.vtt,.ass,.ssa" hidden onChange={(e) => upload(e.target.files[0])} />
      </div>
    </div>
  );
}
