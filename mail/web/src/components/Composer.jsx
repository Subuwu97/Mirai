import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from './Icons.jsx';
import { IconButton, Avatar, Menu, Spinner } from './ui.jsx';
import CloudPicker from './CloudPicker.jsx';
import { useApp } from '../lib/app.jsx';
import { api, upload } from '../lib/api.js';
import { esc, fullDate, size as fmtSize, fileIcon, linkifyText } from '../lib/format.js';

const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
const MAX_TOTAL = 25 * 1024 * 1024;

function parseTyped(text) {
  return text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean).flatMap((s) => {
    const m = s.match(/^(.*)<([^>]+)>$/);
    if (m) return [{ name: m[1].trim().replace(/^"|"$/g, ''), address: m[2].trim().toLowerCase() }];
    return s.split(/\s+/).filter(Boolean).map((a) => ({ name: '', address: a.toLowerCase() }));
  });
}

// ---------------------------------------------------------------- recipients with autocomplete chips

function RecipientField({ label, value, onChange, autoFocus, right }) {
  const [text, setText] = useState('');
  const [sugg, setSugg] = useState([]);
  const [hi, setHi] = useState(0);
  const input = useRef(null);
  const timer = useRef();

  useEffect(() => {
    clearTimeout(timer.current);
    const q = text.trim();
    if (q.length < 1) { setSugg([]); return; }
    timer.current = setTimeout(() => api.get(`/contacts?q=${encodeURIComponent(q)}`).then((r) => { setSugg(r.filter((c) => !value.some((v) => v.address === c.address))); setHi(0); }).catch(() => {}), 150);
  }, [text, value]);

  const add = (list) => {
    const merged = [...value];
    for (const a of list) if (a.address && !merged.some((x) => x.address === a.address)) merged.push(a);
    onChange(merged);
    setText(''); setSugg([]);
  };
  const commit = () => { if (text.trim()) add(parseTyped(text)); };

  return (
    <div className="relative flex items-start border-b border-line px-4 min-h-10" onClick={() => input.current?.focus()}>
      <span className="text-sm text-fg2 py-2.5 pr-2 shrink-0">{label}</span>
      <div className="flex-1 flex flex-wrap items-center gap-1 py-1.5 min-w-0">
        {value.map((a) => {
          const bad = !EMAIL_RE.test(a.address);
          return (
            <span key={a.address} title={a.address} className={`inline-flex items-center gap-1 h-6 pl-0.5 pr-1 rounded-full text-sm border ${bad ? 'border-danger text-danger' : 'border-line bg-surface'}`}>
              <Avatar name={a.name} address={a.address} size={20} />
              <span className="max-w-[220px] truncate">{a.name || a.address}</span>
              <button type="button" aria-label={`Remove ${a.address}`} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x.address !== a.address)); }} className="opacity-60 hover:opacity-100"><Icon name="close" size={14} /></button>
            </span>
          );
        })}
        <input ref={input} autoFocus={autoFocus} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => setTimeout(commit, 150)}
          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[,;\n]|\s\S+@/.test(t)) { e.preventDefault(); add(parseTyped(t)); } }}
          onKeyDown={(e) => {
            if (sugg.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : -1) + sugg.length) % sugg.length); return; }
            if ((e.key === 'Enter' || e.key === 'Tab') && sugg.length && text.trim()) { e.preventDefault(); add([sugg[hi]]); return; }
            if (e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) { if (text.trim()) { e.preventDefault(); commit(); } }
            if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
          }}
          className="flex-1 min-w-[120px] bg-transparent outline-none text-sm h-7" aria-label={label} />
      </div>
      {right}
      {sugg.length > 0 && (
        <div className="absolute left-4 top-full z-40 w-[360px] max-w-[90%] bg-menu rounded-lg shadow-xl py-2">
          {sugg.map((c, i) => (
            <button key={c.address} type="button" onMouseDown={(e) => { e.preventDefault(); add([c]); }} onMouseEnter={() => setHi(i)}
              className={`w-full flex items-center gap-3 px-4 py-2 text-left ${i === hi ? 'bg-hover' : ''}`}>
              <Avatar src={c.picture} name={c.name} address={c.address} size={32} />
              <span className="min-w-0"><span className="block text-sm truncate">{c.name || c.address}</span><span className="block text-xs text-fg2 truncate">{c.address}{c.directory ? ' · directory' : ''}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- rich text toolbar

function FormatBar({ editor }) {
  const cmd = (c, v) => { editor.current?.focus(); document.execCommand(c, false, v); editor.current?.dispatchEvent(new Event('input', { bubbles: true })); };
  const B = ({ icon, label, onClick }) => <IconButton icon={icon} label={label} size={32} iconSize={18} onMouseDown={(e) => e.preventDefault()} onClick={onClick} />;
  return (
    <div className="flex items-center flex-wrap gap-0.5 mx-4 mb-2 px-1 rounded-full bg-read shadow-sm">
      <Menu up width={150} trigger={({ toggle }) => <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={toggle} className="h-8 px-2 text-sm text-fg2 rounded hover:bg-hover">Size ▾</button>}
        items={[['Small', '2'], ['Normal', '3'], ['Large', '5'], ['Huge', '6']].map(([l, v]) => ({ label: l, onClick: () => cmd('fontSize', v) }))} />
      <span className="w-px h-5 bg-line mx-1" />
      <B icon="bold" label="Bold (Ctrl+B)" onClick={() => cmd('bold')} />
      <B icon="italic" label="Italic (Ctrl+I)" onClick={() => cmd('italic')} />
      <B icon="underline" label="Underline (Ctrl+U)" onClick={() => cmd('underline')} />
      <Menu up width={180} trigger={({ toggle }) => <IconButton icon="format" label="Text color" size={32} iconSize={18} onMouseDown={(e) => e.preventDefault()} onClick={toggle} />}
        items={[['Default', 'inherit'], ['Red', '#d93025'], ['Orange', '#e37400'], ['Green', '#188038'], ['Blue', '#1a73e8'], ['Purple', '#9334e6'], ['Gray', '#5f6368']].map(([l, c]) => ({ label: l, icon: 'format', iconColor: c === 'inherit' ? undefined : c, onClick: () => cmd('foreColor', c === 'inherit' ? '#000000' : c) }))} />
      <span className="w-px h-5 bg-line mx-1" />
      <B icon="ol" label="Numbered list" onClick={() => cmd('insertOrderedList')} />
      <B icon="ul" label="Bulleted list" onClick={() => cmd('insertUnorderedList')} />
      <B icon="quote" label="Quote" onClick={() => cmd('formatBlock', 'blockquote')} />
      <B icon="clear" label="Remove formatting" onClick={() => cmd('removeFormat')} />
    </div>
  );
}

// ---------------------------------------------------------------- building reply / forward content

function quoteOf(m) {
  const body = m.html ? m.html : `<div>${linkifyText(m.text || '').replace(/\n/g, '<br>')}</div>`;
  const who = m.from.name ? `${esc(m.from.name)} &lt;<a href="mailto:${esc(m.from.address)}">${esc(m.from.address)}</a>&gt;` : `&lt;${esc(m.from.address)}&gt;`;
  return `<div class="hrm_quote"><div dir="ltr">On ${esc(fullDate(m.date))}, ${who} wrote:<br></div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${body}</blockquote></div>`;
}

function forwardBlock(m) {
  const list = (l) => l.map((a) => (a.name ? `${esc(a.name)} &lt;${esc(a.address)}&gt;` : esc(a.address))).join(', ');
  const body = m.html ? m.html : linkifyText(m.text || '').replace(/\n/g, '<br>');
  return `<div class="hrm_forward"><br>---------- Forwarded message ---------<br>From: <b>${esc(m.from.name || '')}</b> &lt;${esc(m.from.address)}&gt;<br>Date: ${esc(fullDate(m.date))}<br>Subject: ${esc(m.subject)}<br>To: ${list(m.to)}<br>${m.cc.length ? `Cc: ${list(m.cc)}<br>` : ''}<br>${body}</div>`;
}

const prefixed = (p, s = '') => (new RegExp(`^${p}:`, 'i').test(s.trim()) ? s : `${p}: ${s}`.trim());

function initialState(init, me, signature) {
  const sig = signature ? `<br><div class="hrm_signature">-- <br>${signature}</div>` : '';
  if (init.restore) return init.restore;
  const base = { to: init.to ? [].concat(init.to) : [], cc: [], bcc: [], subject: init.subject || '', html: sig ? `<br>${sig}` : '', quote: '', uploads: [], fwd: [], replyToId: null, draftId: init.draft_id || null, mode: init.mode || 'new' };
  const m = init.message;
  if (!m) return base;
  const self = (a) => a.address === me;
  if (init.mode === 'forward') {
    return { ...base, subject: prefixed('Fwd', m.subject), html: `<br>${sig}${forwardBlock(m)}`, fwd: m.attachments.map((a) => ({ id: a.id, filename: a.filename, size: a.size, content_type: a.content_type })), replyToId: m.id, mode: 'forward' };
  }
  let to;
  let cc = [];
  if (m.is_me) to = m.to;
  else to = [m.reply_to ? { address: (m.reply_to.match(/<([^>]+)>/)?.[1] || m.reply_to).toLowerCase(), name: '' } : m.from];
  if (init.mode === 'replyAll') {
    to = [...to, ...m.to.filter((a) => !self(a) && !to.some((t) => t.address === a.address))];
    cc = m.cc.filter((a) => !self(a) && !to.some((t) => t.address === a.address));
  }
  return { ...base, to, cc, subject: prefixed('Re', m.subject), html: sig ? `<br>${sig}` : '', quote: quoteOf(m), replyToId: m.id, mode: init.mode };
}

// Pending sends survive the composer closing (needed for Undo).
const pendingSends = new Map();

// ---------------------------------------------------------------- the composer

export default function Composer({ init = {}, inline, onClose, onSent, frame }) {
  const app = useApp();
  const { me, notify, compose, refresh, settings } = app;
  const nav = useNavigate();
  const myAddr = me.mailbox.address;
  const [s, setS] = useState(() => initialState(init, myAddr, me.mailbox.signature));
  const [loading, setLoading] = useState(!!init.draft_id && !init.restore);
  const [showCc, setShowCc] = useState(s.cc.length > 0);
  const [showBcc, setShowBcc] = useState(s.bcc.length > 0);
  const [showFormat, setShowFormat] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);
  const [showQuote, setShowQuote] = useState(false);
  const [saveState, setSaveState] = useState('');
  const [uploading, setUploading] = useState(null);
  const [drag, setDrag] = useState(false);
  const editor = useRef(null);
  const fileInput = useRef(null);
  const dirty = useRef(false);
  const saveTimer = useRef();
  const draftIdRef = useRef(s.draftId);

  // Load an existing draft
  useEffect(() => {
    if (!init.draft_id || init.restore) return;
    api.get(`/threads/${init.thread_id}?folder=drafts&peek=1`).then((t) => {
      const d = t.messages.find((m) => m.id === init.draft_id) || t.messages.find((m) => m.folder === 'drafts');
      if (!d) return;
      const st = { to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, html: d.html || '', quote: '', uploads: d.draft?.uploads || [], fwd: d.draft?.forward_attachments || [], replyToId: d.draft?.reply_to_id || null, draftId: d.id, mode: d.draft?.mode || 'new' };
      draftIdRef.current = d.id;
      setS(st); setShowCc(st.cc.length > 0); setShowBcc(st.bcc.length > 0);
      if (editor.current) editor.current.innerHTML = st.html;
    }).finally(() => setLoading(false));
  }, [init.draft_id, init.thread_id, init.restore]);

  useEffect(() => { if (editor.current && !loading) { editor.current.innerHTML = s.html; } }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!editor.current) return;
    if (inline || s.mode !== 'new') { editor.current.focus(); const r = document.createRange(); r.setStart(editor.current, 0); r.collapse(true); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch) => { dirty.current = true; setS((x) => ({ ...x, ...patch })); };

  const payload = useCallback((st = s) => ({
    to: st.to, cc: st.cc, bcc: st.bcc, subject: st.subject,
    html: st.html + (st.quote && !showQuote ? st.quote : ''),
    uploads: st.uploads.map((u) => u.id), forward_attachments: st.fwd, reply_to_id: st.replyToId, mode: st.mode,
  }), [s, showQuote]);

  const isEmpty = (st = s) => !st.to.length && !st.cc.length && !st.bcc.length && !st.subject.trim() && !st.html.replace(/<div class="hrm_signature">[\s\S]*$/, '').replace(/<[^>]+>|&nbsp;|\s/g, '') && !st.uploads.length;

  const saveDraft = useCallback(async () => {
    if (isEmpty()) return null;
    setSaveState('Saving…');
    const r = await api.post('/drafts', { id: draftIdRef.current, ...payload() });
    draftIdRef.current = r.id;
    setS((x) => ({ ...x, draftId: r.id }));
    setSaveState('Draft saved');
    return r.id;
  }, [payload]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autosave 2s after the last change
  useEffect(() => {
    if (!dirty.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { saveDraft().catch(() => setSaveState('Couldn\'t save')); }, 2000);
    return () => clearTimeout(saveTimer.current);
  }, [s, saveDraft]);

  const addFiles = async (files) => {
    const list = [...files];
    if (!list.length) return;
    const total = list.reduce((n, f) => n + f.size, 0) + s.uploads.reduce((n, u) => n + u.size, 0);
    if (total > MAX_TOTAL) { notify('The files you are trying to send exceed the 25 MB attachment limit.'); return; }
    setUploading({ names: list.map((f) => f.name).join(', '), pct: 0 });
    try {
      const up = await upload(list, (p) => setUploading((u) => u && { ...u, pct: p }));
      set({ uploads: [...s.uploads, ...up] });
    } catch (e) { notify(e.message); }
    setUploading(null);
  };

  const discard = async () => {
    clearTimeout(saveTimer.current);
    if (draftIdRef.current) await api.del(`/drafts/${draftIdRef.current}`).catch(() => {});
    for (const u of s.uploads) api.del(`/uploads/${u.id}`).catch(() => {});
    refresh();
    onClose();
    notify('Draft discarded.');
  };

  const close = async () => {
    clearTimeout(saveTimer.current);
    if (!isEmpty() && dirty.current) { await saveDraft().catch(() => {}); notify('Draft saved.'); refresh(); }
    onClose();
  };

  const send = () => {
    const all = [...s.to, ...s.cc, ...s.bcc];
    if (!all.length) { notify('Please specify at least one recipient.'); return; }
    const bad = all.find((a) => !EMAIL_RE.test(a.address));
    if (bad) { alert(`The address "${bad.address}" was not recognized. Please make sure that all addresses are properly formed.`); return; }
    const body = s.html.replace(/<div class="hrm_signature">[\s\S]*$/, '').replace(/<[^>]+>|&nbsp;|\s/g, '');
    if (!s.subject.trim() && !body && !confirm('Send this message without a subject or text in the body?')) return;
    clearTimeout(saveTimer.current);

    const snapshot = { ...s, draftId: draftIdRef.current };
    const data = { ...payload(snapshot), forward_attachments: snapshot.fwd.map((f) => f.id), draft_id: draftIdRef.current };
    const undoSec = settings.undo ?? 5;
    const key = Date.now();
    onClose();
    const doSend = async () => {
      pendingSends.delete(key);
      notify('Sending…', null, 0);
      try {
        const r = await api.post('/send', data);
        notify(r.queued ? `Message sent. Delivering to ${r.queued} outside recipient${r.queued > 1 ? 's' : ''}…` : 'Message sent.', { label: 'View message', onClick: () => nav(`/mail/sent/${r.thread_id}`) });
        refresh();
        onSent?.(r);
      } catch (e) {
        notify(e.message || 'Message not sent.');
        compose({ restore: snapshot });
      }
    };
    if (!undoSec) { doSend(); return; }
    pendingSends.set(key, setTimeout(doSend, undoSec * 1000));
    notify('Sending…', { label: 'Undo', onClick: () => { clearTimeout(pendingSends.get(key)); pendingSends.delete(key); compose({ restore: snapshot }); notify('Sending undone.'); } }, undoSec * 1000);
  };

  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); send(); } };

  if (loading) return <div className="grid place-items-center h-40"><Spinner /></div>;

  const fields = (
    <>
      <RecipientField label={inline ? (s.mode === 'forward' ? 'To' : 'To') : 'To'} value={s.to} onChange={(to) => set({ to })} autoFocus={!inline && s.mode !== 'reply' && s.mode !== 'replyAll'}
        right={(!showCc || !showBcc) && <span className="flex gap-2 text-sm text-fg2 py-2.5 pl-2 shrink-0">{!showCc && <button type="button" className="hover:underline" onClick={() => setShowCc(true)}>Cc</button>}{!showBcc && <button type="button" className="hover:underline" onClick={() => setShowBcc(true)}>Bcc</button>}</span>} />
      {showCc && <RecipientField label="Cc" value={s.cc} onChange={(cc) => set({ cc })} autoFocus={showCc && !s.cc.length} />}
      {showBcc && <RecipientField label="Bcc" value={s.bcc} onChange={(bcc) => set({ bcc })} autoFocus={showBcc && !s.bcc.length} />}
      {(!inline || s.mode === 'forward') && (
        <input value={s.subject} onChange={(e) => set({ subject: e.target.value })} placeholder="Subject" className="w-full h-10 px-4 border-b border-line bg-transparent outline-none text-sm" />
      )}
    </>
  );

  const editorArea = (
    <div className="flex-1 overflow-y-auto scroll-thin px-4 py-3 min-h-0 relative"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}>
      <div ref={editor} contentEditable suppressContentEditableWarning className="editor text-sm" data-placeholder={inline ? '' : ''}
        onInput={(e) => set({ html: e.currentTarget.innerHTML })} onKeyDown={onKey}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); } }} />
      {s.quote && (
        showQuote
          ? <div className="mt-2 text-sm opacity-80" dangerouslySetInnerHTML={{ __html: s.quote }} />
          : <button type="button" title="Show trimmed content" onClick={() => setShowQuote(true)} className="mt-3 px-1.5 h-3 leading-[0] rounded-sm bg-chip hover:bg-line text-fg2">⋯</button>
      )}
      {(s.uploads.length > 0 || s.fwd.length > 0 || uploading) && (
        <div className="mt-4 flex flex-col gap-1.5">
          {[...s.fwd.map((f) => ({ ...f, fwd: true })), ...s.uploads].map((u) => {
            const ic = fileIcon(u.content_type, u.filename);
            return (
              <div key={u.id} className="flex items-center gap-2 h-8 px-2 rounded bg-read text-sm max-w-[420px]">
                <span className="text-white text-[9px] font-bold px-1 rounded" style={{ background: ic.color }}>{ic.label}</span>
                <span className="truncate flex-1 text-accent font-medium">{u.filename}</span><span className="text-fg2 text-xs">({fmtSize(u.size)})</span>
                <IconButton icon="close" label="Remove attachment" size={24} iconSize={16} onClick={() => (u.fwd ? set({ fwd: s.fwd.filter((x) => x.id !== u.id) }) : (set({ uploads: s.uploads.filter((x) => x.id !== u.id) }), api.del(`/uploads/${u.id}`)))} />
              </div>
            );
          })}
          {uploading && <div className="flex items-center gap-2 h-8 px-2 rounded bg-read text-sm max-w-[420px]"><span className="truncate flex-1">{uploading.names}</span><span className="w-24 h-1 bg-line rounded overflow-hidden"><span className="block h-full bg-accent" style={{ width: `${uploading.pct * 100}%` }} /></span></div>}
        </div>
      )}
      {drag && <div className="absolute inset-2 rounded-lg border-2 border-dashed border-accent bg-accent/10 grid place-items-center text-accent font-medium">Drop files here</div>}
    </div>
  );

  const footer = (
    <div className="shrink-0">
      {showFormat && <FormatBar editor={editor} />}
      <div className="flex items-center gap-1 px-4 pb-3 pt-1">
        <div className="flex rounded-full bg-accent text-accent-fg overflow-hidden">
          <button type="button" onClick={send} className="h-9 pl-5 pr-4 text-sm font-medium hover:brightness-110" title="Send (Ctrl+Enter)">Send</button>
        </div>
        <IconButton icon="format" label="Formatting options" active={showFormat} onClick={() => setShowFormat((f) => !f)} className="ml-2" />
        <IconButton icon="attach" label="Attach files" className="rotate-45" onClick={() => fileInput.current.click()} />
        {app.me.suite && <IconButton icon="cloud" label="Insert files using Minami Cloud" onClick={() => setCloudOpen(true)} />}
        <CloudPicker open={cloudOpen} mode="files" onClose={() => setCloudOpen(false)} onPick={async (files) => {
          const total = files.reduce((n, f) => n + f.size, 0) + s.uploads.reduce((n, u) => n + u.size, 0);
          if (total > MAX_TOTAL) throw new Error('These files are over the 25 MB attachment limit. Share a link from Minami Cloud instead.');
          const up = await api.post('/uploads/from-cloud', { ids: files.map((f) => f.id) });
          set({ uploads: [...s.uploads, ...up] });
        }} />
        <IconButton icon="link" label="Insert link (Ctrl+K)" onMouseDown={(e) => e.preventDefault()} onClick={() => { const u = prompt('Link to (URL):', 'https://'); if (u && /^(https?:|mailto:)/.test(u)) { editor.current.focus(); document.execCommand('createLink', false, u); set({ html: editor.current.innerHTML }); } }} />
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        <span className="flex-1 text-xs text-fg2 text-right pr-2">{saveState}</span>
        <IconButton icon="trash" label="Discard draft" onClick={discard} />
      </div>
    </div>
  );

  if (inline) {
    return (
      <div className="rounded-2xl shadow-[0_1px_2px_0_rgba(60,64,67,.3),0_2px_6px_2px_rgba(60,64,67,.15)] bg-surface flex flex-col mx-2 sm:mx-0 max-w-[1000px]">
        <div className="flex items-center gap-1 px-3 pt-2">
          <Icon name={s.mode === 'forward' ? 'forward' : s.mode === 'replyAll' ? 'replyAll' : 'reply'} className="text-fg2 mx-1" />
          <button type="button" title="Pop out reply" onClick={() => { onClose(); compose({ restore: { ...s, draftId: draftIdRef.current } }); }} className="ml-auto"><Icon name="openNew" className="text-fg2" /></button>
        </div>
        {fields}
        <div className="min-h-[140px] flex flex-col">{editorArea}</div>
        {footer}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0" onKeyDown={(e) => e.key === 'Escape' && close()}>
      {frame?.({ close, title: s.subject || 'New Message' })}
      {fields}
      {editorArea}
      {footer}
    </div>
  );
}

// ---------------------------------------------------------------- floating windows (bottom-right, like Gmail)

export function ComposeDock() {
  const { composers, updateComposer, closeComposer } = useApp();
  const [mobile, setMobile] = useState(window.innerWidth < 640);
  useEffect(() => { const on = () => setMobile(window.innerWidth < 640); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  if (!composers.length) return null;
  return (
    <>
      {composers.some((c) => c.maximized && !c.minimized) && <div className="fixed inset-0 z-[90] bg-black/40" />}
      <div className="fixed bottom-0 right-4 z-[100] flex items-end gap-4 pointer-events-none max-sm:inset-0 max-sm:right-0">
        {composers.map((c) => {
          const header = ({ close, title }) => (
            <div className="flex items-center h-10 pl-4 pr-2 rounded-t-lg bg-read dark:bg-[#2a2b2d] cursor-pointer shrink-0" onClick={() => updateComposer(c.key, { minimized: !c.minimized })}>
              <span className="flex-1 text-sm font-medium truncate">{title}</span>
              {!mobile && <IconButton icon="minimize" label="Minimize" size={28} iconSize={16} onClick={(e) => { e.stopPropagation(); updateComposer(c.key, { minimized: !c.minimized }); }} />}
              {!mobile && <IconButton icon={c.maximized ? 'minimize2' : 'maximize'} label={c.maximized ? 'Exit full screen' : 'Full screen'} size={28} iconSize={14} onClick={(e) => { e.stopPropagation(); updateComposer(c.key, { maximized: !c.maximized, minimized: false }); }} />}
              <IconButton icon="close" label="Save & close" size={28} iconSize={16} onClick={(e) => { e.stopPropagation(); close(); }} />
            </div>
          );
          const style = mobile ? 'fixed inset-0 rounded-none'
            : c.maximized && !c.minimized ? 'fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[min(1100px,90vw)] h-[85vh] rounded-lg'
              : c.minimized ? 'w-[260px] h-10 rounded-t-lg' : 'w-[540px] h-[min(560px,calc(100vh-80px))] rounded-t-lg';
          return (
            <div key={c.key} className={`pointer-events-auto bg-surface flex flex-col overflow-hidden shadow-[0_8px_10px_1px_rgba(0,0,0,.14),0_3px_14px_2px_rgba(0,0,0,.12),0_5px_5px_-3px_rgba(0,0,0,.2)] ${style}`}>
              {c.minimized && (
                <div className="flex items-center h-10 pl-4 pr-2 bg-read dark:bg-[#2a2b2d] cursor-pointer" onClick={() => updateComposer(c.key, { minimized: false })}>
                  <span className="flex-1 text-sm font-medium truncate">{c.init.restore?.subject || c.init.subject || 'New Message'}</span>
                  <IconButton icon="maximize" label="Restore" size={28} iconSize={14} onClick={(e) => { e.stopPropagation(); updateComposer(c.key, { minimized: false }); }} />
                </div>
              )}
              {/* kept mounted while minimized so nothing typed is lost */}
              <div className={c.minimized ? 'hidden' : 'flex flex-col flex-1 min-h-0'}><Composer init={c.init} onClose={() => closeComposer(c.key)} frame={header} /></div>
            </div>
          );
        })}
      </div>
    </>
  );
}
