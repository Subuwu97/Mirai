import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './ui.jsx';
import Icon from './Icons.jsx';
import { api, uploadWithProgress } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';

const COMMON = [['en', 'English'], ['ja', 'Japanese'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt-BR', 'Portuguese (Brazil)'],
  ['it', 'Italian'], ['ko', 'Korean'], ['zh-Hans', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)'], ['ru', 'Russian'], ['ar', 'Arabic'],
  ['hi', 'Hindi'], ['id', 'Indonesian'], ['nl', 'Dutch'], ['pl', 'Polish'], ['sv', 'Swedish'], ['tr', 'Turkish'], ['uk', 'Ukrainian'], ['vi', 'Vietnamese'], ['th', 'Thai']];

const PICTURE_NAMES = { hdmv_pgs_subtitle: 'Blu-ray (PGS)', dvd_subtitle: 'DVD', dvb_subtitle: 'DVB', xsub: 'XSUB', dvb_teletext: 'Teletext' };

/**
 * Subtitle tracks for a video: upload .srt / .vtt / .ass per language, rename or remove them. Tracks found inside the
 * uploaded file are listed too ("from the video file"); pictureSubs are image-based streams that can't be shown.
 */
export default function Subtitles({ videoId, initial, onChange, pictureSubs, canRecheck }) {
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
  const [renaming, setRenaming] = useState(null); // { id, label }
  const rename = async () => {
    try {
      const t = await api.patch(`/videos/${videoId}/subtitles/${renaming.id}`, { label: renaming.label });
      update(tracks.map((x) => (x.id === t.id ? t : x)));
      setRenaming(null);
    } catch (e) { notify(e.message); }
  };
  const [pics, setPics] = useState(pictureSubs || []);
  const recheck = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/videos/${videoId}/subtitles/recheck`);
      setTracks(await api.get(`/videos/${videoId}/subtitles`));
      const v = await api.get(`/videos/${videoId}`).catch(() => null);
      if (v) setPics(v.picture_subs || []);
      notify(r.text ? `Found ${r.text} subtitle track${r.text === 1 ? '' : 's'} in the video file` : 'No text subtitles in the video file');
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  };

  return (
    <div>
      <h4 className="font-medium flex items-center gap-2"><Icon name="cc" size={20} />Subtitles</h4>
      <p className="text-xs text-fg2 mb-3">Upload SRT, WebVTT or ASS files. Viewers turn them on with the CC button or the <kbd className="px-1 rounded bg-chip">c</kbd> key. Subtitles inside MKV/MP4 uploads are added automatically.</p>
      <div className="space-y-1.5 mb-3">
        {(tracks || []).map((t) => (
          <div key={t.id} className="flex items-center gap-3 rounded-lg bg-chip pl-3 pr-1 h-10 text-sm" data-sub-track={t.source}>
            {renaming?.id === t.id ? (
              <input autoFocus value={renaming.label} maxLength={60} onChange={(e) => setRenaming({ ...renaming, label: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') rename(); if (e.key === 'Escape') setRenaming(null); }}
                className="h-7 rounded border border-line bg-transparent px-2 outline-none focus:border-accent min-w-0 flex-1" aria-label="Track name" />
            ) : <span className="font-medium truncate">{t.label}</span>}
            <span className="text-xs text-fg2 whitespace-nowrap">{t.lang}{t.source === 'embedded' ? ' · from the video file' : ''}{t.default ? ' · default' : ''}{t.forced ? ' · forced' : ''}</span>
            <span className="flex-1" />
            {renaming?.id === t.id
              ? <Button variant="text" onClick={rename}>Save</Button>
              : <IconButton icon="edit" label="Rename" size={32} iconSize={18} onClick={() => setRenaming({ id: t.id, label: t.label })} />}
            <a href={t.url} download className="text-xs text-accent px-2">Download</a>
            <IconButton icon="trash" label="Remove" size={32} iconSize={18} onClick={() => remove(t)} />
          </div>
        ))}
        {tracks && !tracks.length && <p className="text-sm text-fg2">No subtitles yet.</p>}
      </div>
      {pics.length > 0 && (
        <p className="rounded-lg bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs p-3 mb-3 flex gap-2" data-picture-subs>
          <Icon name="info" size={16} className="shrink-0" />
          <span>This video has picture-based subtitles that can’t be shown as captions ({pics.map((x) => `${PICTURE_NAMES[x.codec] || x.codec}${x.lang && x.lang !== 'und' ? `, ${x.lang}` : ''}`).join('; ')}). They’re images of text, not text. To add them, upload an .srt or .vtt version below.</span>
        </p>
      )}
      {canRecheck && <Button variant="text" className="-ml-3 mb-2" disabled={busy} onClick={recheck}><Icon name="refresh" size={20} />Check the video file for subtitles again</Button>}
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
