import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon, { FileIcon } from './Icons.jsx';
import { IconButton, Spinner } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { bytes } from '../lib/format.js';

/** Full-screen viewer for images, video, audio, PDFs and text, with ←/→ between files. */
export function Viewer({ items, index, onIndex, onClose, actions, contentBase }) {
  const f = items[index];
  const [text, setText] = useState(null);
  const [failed, setFailed] = useState(false);
  const src = (q = '') => `${f.url}${q}`;

  useEffect(() => {
    setText(null); setFailed(false);
    if (f?.kind === 'text') fetch(src('?as=text')).then((r) => (r.ok ? r.text() : Promise.reject())).then(setText).catch(() => setFailed(true));
  }, [f?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const k = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && index > 0 && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) onIndex(index - 1);
      else if (e.key === 'ArrowRight' && index < items.length - 1 && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) onIndex(index + 1);
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [index, items.length, onClose, onIndex]);

  if (!f) return null;
  const inlineVideo = f.kind === 'video' && /mp4|webm|quicktime/.test(f.mime);
  let content;
  if (failed) content = <NoPreview f={f} />;
  else if (f.kind === 'image' && f.thumb) {
    // Browsers can't show HEIC/RAW, so images use the server's 1920px preview; the original is one click away.
    const direct = /^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(f.mime) && f.size < 15e6;
    content = <img src={direct ? src() : `${f.thumb}&s=l`} alt={f.name} className="max-w-full max-h-full object-contain shadow-2xl" onError={() => setFailed(true)} />;
  } else if (f.kind === 'image' && /svg/.test(f.mime)) content = <NoPreview f={f} />;
  else if (inlineVideo) content = <video key={f.id} src={src()} controls autoPlay playsInline poster={f.thumb ? `${f.thumb}&s=l` : undefined} className="max-w-full max-h-full bg-black shadow-2xl" onError={() => setFailed(true)} />;
  else if (f.kind === 'audio') content = <div className="bg-surface text-fg rounded-2xl p-8 w-[min(480px,90vw)] text-center"><FileIcon kind="audio" size={72} className="mx-auto mb-4" /><div className="mb-4 truncate">{f.name}</div><audio key={f.id} src={src()} controls autoPlay className="w-full" /></div>;
  else if (f.kind === 'pdf') content = <iframe key={f.id} title={f.name} src={src()} className="w-[min(1000px,96vw)] h-full bg-white rounded shadow-2xl" />;
  else if (f.kind === 'text') content = text == null ? <Spinner /> : <pre className="w-[min(1000px,96vw)] h-full overflow-auto scroll-thin bg-surface text-fg rounded-lg p-6 text-[13px] leading-relaxed whitespace-pre-wrap break-words font-mono shadow-2xl">{text}{f.size > 2 * 1024 * 1024 && '\n\n… (showing the first 2 MB)'}</pre>;
  else content = <NoPreview f={f} />;

  return createPortal(
    <div className="fixed inset-0 z-[150] bg-[#0d1024]/95 text-white flex flex-col" role="dialog" aria-label={f.name}>
      <div className="h-16 flex items-center gap-2 px-3 shrink-0">
        <IconButton icon="back" label="Close" onClick={onClose} className="!text-white hover:!bg-white/10" />
        <FileIcon kind={f.kind} />
        <span className="flex-1 truncate text-[15px]">{f.name}</span>
        {actions?.(f)}
      </div>
      <div className="flex-1 min-h-0 relative flex items-center justify-center px-4 sm:px-20 pb-6" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {content}
        {index > 0 && <IconButton icon="chevronLeft" label="Previous" size={48} iconSize={32} onClick={() => onIndex(index - 1)} className="!absolute left-3 top-1/2 -translate-y-1/2 !text-white bg-black/40 hover:!bg-black/60" />}
        {index < items.length - 1 && <IconButton icon="chevronRight" label="Next" size={48} iconSize={32} onClick={() => onIndex(index + 1)} className="!absolute right-3 top-1/2 -translate-y-1/2 !text-white bg-black/40 hover:!bg-black/60" />}
      </div>
    </div>,
    document.body,
  );
}

function NoPreview({ f }) {
  return (
    <div className="bg-surface text-fg rounded-2xl p-10 text-center max-w-md">
      <FileIcon kind={f.kind} size={72} className="mx-auto" />
      <div className="mt-4 text-lg break-all">{f.name}</div>
      <p className="text-sm text-fg2 mt-1">{bytes(f.size)} · No preview available</p>
      <a href={`${f.url}?download=1`} className="inline-flex items-center gap-2 mt-6 h-10 px-6 rounded-full bg-accent text-accent-fg text-sm font-medium"><Icon name="download" size={18} />Download</a>
    </div>
  );
}

/** The signed-in app's preview, with Drive actions in the top bar. */
export default function Preview() {
  const { preview, setPreview, setDialog, download, trash } = useApp();
  if (!preview) return null;
  const close = () => setPreview(null);
  return (
    <Viewer items={preview.items} index={preview.index} onIndex={(i) => setPreview({ ...preview, index: i })} onClose={close}
      actions={(f) => (
        <>
          <IconButton icon="share" label="Share" onClick={() => setDialog({ type: 'share', file: f })} className="!text-white hover:!bg-white/10" />
          <IconButton icon="download" label="Download" onClick={() => download([f])} className="!text-white hover:!bg-white/10" />
          <IconButton icon="info" label="File information" onClick={() => setDialog({ type: 'details', file: f })} className="!text-white hover:!bg-white/10" />
          {f.owner?.me && <IconButton icon="trash" label="Move to trash" onClick={() => { trash([f]); close(); }} className="!text-white hover:!bg-white/10" />}
        </>
      )} />
  );
}
