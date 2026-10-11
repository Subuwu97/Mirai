import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icons.jsx';
import { IconButton, Avatar, Menu, Spinner, Button } from './ui.jsx';
import { LabelChip } from './ThreadList.jsx';
import Composer from './Composer.jsx';
import SnoozeButton from './Snooze.jsx';
import { FilterDialog } from './Settings.jsx';
import CloudPicker from './CloudPicker.jsx';
import { useApp } from '../lib/app.jsx';
import { api } from '../lib/api.js';
import { fullDate, relative, listDate, size, linkifyText, nameOrMe, who, fileIcon } from '../lib/format.js';

/** Renders untrusted email HTML in a sandboxed iframe: no scripts, no forms, remote images opt-in. */
function HtmlBody({ html, allowRemote, collapseQuotes }) {
  const ref = useRef(null);
  const doc = useMemo(() => {
    const img = `'self' data:${allowRemote ? ' https: http:' : ''}`;
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'${allowRemote ? ' https:' : ''}; font-src data:${allowRemote ? ' https:' : ''}; media-src 'none'">
<base target="_blank">
<style>html,body{margin:0;padding:0;color-scheme:light;background:#fff}body{font:14px/1.5 Roboto,Arial,sans-serif;color:#222;overflow-wrap:anywhere}
img{max-width:100%;height:auto}a{color:#4b55c9}blockquote{margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex}
.hrm-hide .hrm_quote,.hrm-hide .gmail_quote,.hrm-hide blockquote[type=cite]{display:none}pre{white-space:pre-wrap}</style></head>
<body class="${collapseQuotes ? 'hrm-hide' : ''}">${html}</body></html>`;
  }, [html, allowRemote, collapseQuotes]);

  const fit = useCallback(() => {
    const f = ref.current;
    const d = f?.contentDocument;
    if (d?.documentElement) f.style.height = `${Math.max(d.documentElement.scrollHeight, d.body?.scrollHeight || 0) + 4}px`;
  }, []);

  useEffect(() => {
    const f = ref.current;
    if (!f) return;
    let ro;
    const onLoad = () => {
      fit();
      const d = f.contentDocument;
      d?.querySelectorAll('img').forEach((im) => im.addEventListener('load', fit));
      if (d?.body && 'ResizeObserver' in window) { ro = new ResizeObserver(fit); ro.observe(d.body); }
    };
    f.addEventListener('load', onLoad);
    return () => { f.removeEventListener('load', onLoad); ro?.disconnect(); };
  }, [doc, fit]);

  return <iframe ref={ref} title="Message" srcDoc={doc} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="w-full border-0 block rounded bg-white" style={{ height: 60 }} />;
}

function TextBody({ text, collapse }) {
  const lines = text.split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (/^On .+wrote:\s*$/.test(lines[i]) || (lines[i].startsWith('>') && lines.slice(i).every((l) => l.startsWith('>') || !l.trim()))) { cut = i; break; }
  }
  const shown = collapse ? lines.slice(0, cut).join('\n').trimEnd() : text;
  return <div className="mail-text text-sm" dangerouslySetInnerHTML={{ __html: linkifyText(shown) }} />;
}

const hasQuote = (m) => (m.html ? /class="(hrm_quote|gmail_quote)|<blockquote/i.test(m.html) : /^On .+wrote:\s*$/m.test(m.text) || /^>/m.test(m.text));
const hasRemote = (html) => /<img[^>]+src=["']?https?:|url\(["']?https?:/i.test(html || '');

function Attachments({ list, messageId }) {
  const { me, notify } = useApp();
  const [saving, setSaving] = useState(null); // attachment id, or 'all'
  if (!list.length) return null;
  const cloud = !!me.suite;
  const save = async (folder) => {
    const r = await api.post(saving === 'all' ? `/messages/${messageId}/save-to-cloud` : `/attachments/${saving}/save-to-cloud`, { folder_id: folder.id });
    notify(`Saved ${r.saved.length === 1 ? `“${r.saved[0].name}”` : `${r.saved.length} files`} to “${r.folder}”`, { label: 'Open', onClick: () => window.open(r.url, '_blank') });
  };
  return (
    <div className="mt-4 pt-4 border-t border-line">
      <div className="text-sm font-medium mb-3 flex items-center gap-2">
        <span>{list.length} attachment{list.length > 1 ? 's' : ''}</span>
        {cloud && list.length > 1 && <button type="button" onClick={() => setSaving('all')} className="ml-auto flex items-center gap-1.5 text-xs text-fg2 hover:text-accent font-normal" title="Save all to Minami Cloud"><Icon name="cloudUpload" size={18} />Save all to Cloud</button>}
      </div>
      <div className="flex flex-wrap gap-3">
        {list.map((a) => {
          const ic = fileIcon(a.content_type, a.filename);
          const isImg = a.content_type.startsWith('image/');
          return (
            <div key={a.id} className="group relative w-[180px] h-[120px] rounded-lg border border-line overflow-hidden bg-read">
              {isImg ? <img src={a.url} alt="" className="absolute inset-0 w-full h-full object-cover" /> : <div className="absolute inset-0 grid place-items-center"><span className="text-white text-xs font-bold px-2 py-1 rounded" style={{ background: ic.color }}>{ic.label}</span></div>}
              <div className="absolute inset-x-0 bottom-0 bg-surface/95 px-2 py-1.5 flex items-center gap-2 text-xs">
                <span className="text-white text-[9px] font-bold px-1 rounded" style={{ background: ic.color }}>{ic.label}</span>
                <span className="truncate flex-1" title={a.filename}>{a.filename}</span>
              </div>
              <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition flex flex-col items-center justify-center gap-2 text-white text-xs">
                <span className="px-2 text-center line-clamp-2">{a.filename}</span><span>{size(a.size)}</span>
                <div className="flex gap-2">
                  <a href={`${a.url}?download=1`} title="Download" className="w-9 h-9 grid place-items-center rounded-full bg-white/20 hover:bg-white/30"><Icon name="download" /></a>
                  {cloud && <button type="button" title="Save to Minami Cloud" onClick={() => setSaving(a.id)} className="w-9 h-9 grid place-items-center rounded-full bg-white/20 hover:bg-white/30"><Icon name="cloudUpload" /></button>}
                  <a href={a.url} target="_blank" rel="noreferrer" title="Open" className="w-9 h-9 grid place-items-center rounded-full bg-white/20 hover:bg-white/30"><Icon name="openNew" /></a>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <CloudPicker open={!!saving} mode="folder" onPick={save} onClose={() => setSaving(null)} />
    </div>
  );
}

const ANSWERS = [['accepted', 'Yes'], ['tentative', 'Maybe'], ['declined', 'No']];

/** Meeting invitation: when, where, who — with Yes / Maybe / No and "Add to calendar" (Mirai Calendar). */
function InviteCard({ m }) {
  const { me, notify } = useApp();
  const inv = m.invite;
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (me.suite && !m.is_me) api.get(`/messages/${m.id}/invite`).then(setSt).catch(() => setSt({ exists: false })); }, [m.id, m.is_me, me.suite]);
  const d = new Date(inv.start);
  const when = inv.all_day
    ? new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    : `${d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} – ${new Date(inv.end).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}`;
  const act = async (response) => {
    setBusy(true);
    try {
      const r = await api.post(`/messages/${m.id}/invite`, response ? { response } : {});
      setSt({ exists: !!r.event, event: r.event });
      notify(r.status === 'cancelled' ? 'Removed from your calendar' : r.status === 'reply_recorded' ? 'Reply recorded in your calendar'
        : response ? `${ANSWERS.find((a) => a[0] === response)[1]} — ${inv.organizer ? `${inv.organizer.name || inv.organizer.email} was told` : 'saved'}${r.mail?.error ? ` (but the reply email failed: ${r.mail.error})` : ''}`
          : 'Added to your calendar', r.event ? { label: 'View', onClick: () => window.open(r.event.url, '_blank') } : null);
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  };
  const mine = st?.event?.status;
  const isReply = inv.method === 'REPLY';
  const replier = isReply && inv.attendees[0];
  return (
    <div className="mt-4 sm:ml-[52px] rounded-2xl border border-line overflow-hidden max-w-xl">
      <div className="flex gap-4 p-4">
        <div className="w-14 shrink-0 rounded-xl overflow-hidden text-center border border-line">
          <div className="bg-[#ea4335] text-white text-[10px] font-semibold py-0.5 uppercase">{d.toLocaleDateString([], { month: 'short', ...(inv.all_day ? { timeZone: 'UTC' } : {}) })}</div>
          <div className="text-2xl py-1">{inv.all_day ? d.getUTCDate() : d.getDate()}</div>
        </div>
        <div className="min-w-0 flex-1 text-sm">
          <div className={`text-base font-medium ${inv.cancelled ? 'line-through' : ''}`}>{inv.title}</div>
          {inv.cancelled && <div className="text-danger text-xs font-medium mt-0.5">This event has been cancelled</div>}
          {replier && <div className="text-xs mt-0.5">{replier.name || replier.email} answered <b>{{ accepted: 'Yes', tentative: 'Maybe', declined: 'No' }[replier.status] || replier.status}</b></div>}
          <div className="text-fg2 mt-1 flex items-start gap-2"><Icon name="calendar" size={16} className="mt-0.5 shrink-0" />{when}{inv.recurring && ' · repeats'}</div>
          {inv.location && <div className="text-fg2 mt-1 flex items-start gap-2"><Icon name="place" size={16} className="mt-0.5 shrink-0" /><span className="break-words">{inv.location}</span></div>}
          {inv.attendees.length > 0 && <div className="text-fg2 mt-1 flex items-start gap-2"><Icon name="people" size={16} className="mt-0.5 shrink-0" /><span className="line-clamp-2">{inv.attendees.map((a) => a.name || a.email).join(', ')}</span></div>}
        </div>
      </div>
      {me.suite && !m.is_me && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 bg-read border-t border-line text-sm">
          {inv.cancelled || isReply ? (
            <Button variant="tonal" disabled={busy || (inv.cancelled && !st?.exists)} onClick={() => act()}>{inv.cancelled ? (st?.exists ? 'Remove from calendar' : 'Not in your calendar') : 'Update calendar'}</Button>
          ) : (
            <>
              <span className="mr-1">Going?</span>
              {ANSWERS.map(([k, l]) => (
                <button type="button" key={k} disabled={busy} onClick={() => act(k)}
                  className={`h-9 px-4 rounded-full border text-sm ${mine === k ? 'bg-nav border-transparent font-medium' : 'border-line hover:bg-hover'}`}>{mine === k && <Icon name="check" size={16} className="inline mr-1 -mt-0.5" />}{l}</button>
              ))}
              <span className="flex-1" />
              {st?.exists
                ? <a href={st.event.url} target="_blank" rel="noreferrer" className="text-accent text-sm">View in Calendar</a>
                : <Button variant="text" disabled={busy || !st} onClick={() => act()}><Icon name="calendar" size={18} />Add to calendar</Button>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Details({ m }) {
  const row = (k, v) => v && <tr><td className="text-muted pr-3 py-0.5 align-top text-right whitespace-nowrap">{k}:</td><td className="py-0.5">{v}</td></tr>;
  const fmt = (list) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
  const auth = m.auth;
  return (
    <div className="absolute z-30 mt-1 rounded-lg bg-menu shadow-xl border border-line p-4 text-xs max-w-[520px]" onClick={(e) => e.stopPropagation()}>
      <table><tbody>
        {row('from', `${m.from.name ? `${m.from.name} ` : ''}<${m.from.address}>`)}
        {row('reply-to', m.reply_to)}
        {row('to', fmt(m.to))}{row('cc', fmt(m.cc))}{row('bcc', fmt(m.bcc))}
        {row('date', fullDate(m.date))}{row('subject', m.subject)}
        {auth && row('security', <span className="flex gap-3">{['spf', 'dkim', 'dmarc'].map((k) => <span key={k} className={auth[k] === 'pass' ? 'text-[#188038]' : auth[k] === 'fail' ? 'text-danger' : ''}>{k.toUpperCase()}: {auth[k]}</span>)}</span>)}
        {m.is_me && row('security', 'Sent from Mirai Mail')}
      </tbody></table>
    </div>
  );
}

function Message({ m, me, expanded, onToggle, onReply, onForward, threadFolder, imagesAlways, onStar }) {
  const { act, notify, settings, me: app } = useApp();
  const [showDetails, setShowDetails] = useState(false);
  const [showQuote, setShowQuote] = useState(false);
  const [imgs, setImgs] = useState(imagesAlways);
  const rec = [...m.to, ...m.cc, ...m.bcc].map((a) => nameOrMe(a, me));
  const remote = m.html && hasRemote(m.html);

  if (!expanded) {
    return (
      <div onClick={onToggle} className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-read border-t border-line">
        <Avatar name={who(m.from)} address={m.from.address} size={40} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2"><span className={`font-bold truncate ${m.unread ? '' : ''}`}>{m.is_me ? 'me' : who(m.from)}</span>{m.folder === 'drafts' && <span className="text-danger text-sm">Draft</span>}</div>
          <div className="text-sm text-fg2 truncate">{m.snippet}</div>
        </div>
        {m.attachments.length > 0 && <Icon name="attach" size={16} className="text-muted rotate-45" />}
        <span className="text-xs text-fg2 shrink-0">{listDate(m.date)}</span>
      </div>
    );
  }
  return (
    <div className="px-4 pt-4 pb-5 border-t border-line first:border-t-0">
      <div className="flex gap-3">
        <Avatar name={who(m.from)} address={m.from.address} size={40} />
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0 cursor-pointer" onClick={onToggle}>
              <span className="font-bold">{who(m.from)}</span>
              <span className="text-xs text-fg2 ml-1">&lt;{m.from.address}&gt;</span>
            </div>
            <span className="text-xs text-fg2 whitespace-nowrap mt-0.5 hidden sm:inline" title={fullDate(m.date)}>{fullDate(m.date)} ({relative(m.date)})</span>
            <IconButton icon="star" filled={m.starred} label={m.starred ? 'Starred' : 'Not starred'} size={32} className={m.starred ? '!text-star' : ''} onClick={() => onStar(m)} />
            <IconButton icon="reply" label="Reply" size={32} onClick={() => onReply(m, 'reply')} />
            <Menu align="right" width={240} trigger={({ toggle }) => <IconButton icon="more" label="More" size={32} onClick={toggle} />}
              items={[
                { label: 'Reply', icon: 'reply', onClick: () => onReply(m, 'reply') },
                rec.length > 1 && { label: 'Reply all', icon: 'replyAll', onClick: () => onReply(m, 'replyAll') },
                { label: 'Forward', icon: 'forward', onClick: () => onForward(m) },
                { divider: true },
                { label: 'Delete this message', icon: 'trash', onClick: () => act({ action: threadFolder === 'trash' ? 'delete' : 'trash', message_ids: [m.id], message: 'Message deleted.', undo: threadFolder === 'trash' ? null : 'restore' }) },
                threadFolder !== 'spam' && !m.is_me && { label: `Report spam`, icon: 'spam', onClick: () => act({ action: 'spam', message_ids: [m.id], message: 'Message marked as spam.', undo: 'notspam' }) },
                { label: 'Mark unread from here', icon: 'markunread', onClick: () => act({ action: 'unread', message_ids: [m.id] }).then(() => notify('Marked as unread.')) },
                { divider: true },
                app.suite && !m.is_me && { label: `Add ${who(m.from)} to Contacts`, icon: 'personAdd', onClick: async () => {
                  const r = await api.get(`/contacts/lookup?email=${encodeURIComponent(m.from.address)}`).catch(() => null);
                  const c = r?.exists ? r : await api.post('/contacts/add', { name: m.from.name, email: m.from.address }).catch((e) => { notify(e.message); return null; });
                  if (c) notify(r?.exists ? 'Already in your contacts' : 'Added to Contacts', { label: 'Open', onClick: () => window.open(c.url, '_blank') });
                } },
                { label: 'Print', icon: 'print', onClick: () => window.print() },
                { label: 'Show original', icon: 'draft', onClick: () => window.open(`/api/messages/${m.id}/original`, '_blank') },
              ]} />
          </div>
          <div className="relative">
            <button type="button" className="text-xs text-fg2 flex items-center" onClick={() => setShowDetails((s) => !s)}>
              to {rec.slice(0, 3).join(', ') || 'undisclosed recipients'}{rec.length > 3 ? ` +${rec.length - 3}` : ''} <Icon name="expand" size={16} />
            </button>
            {showDetails && <Details m={m} />}
          </div>
        </div>
      </div>
      {m.auth?.dmarc === 'fail' && <div className="mt-3 ml-[52px] rounded-lg bg-[#fce8e6] text-[#a50e0e] dark:bg-[#5c1a17] dark:text-[#f6aea9] p-3 text-sm flex gap-2"><Icon name="warning" />Be careful with this message. It failed sender authentication (DMARC), so it may not really be from {m.from.address}.</div>}
      {remote && !imgs && (
        <div className="mt-3 ml-[52px] text-xs text-fg2 flex flex-wrap gap-x-3 items-center rounded bg-read px-3 py-2">
          <Icon name="image" size={16} />Images are not displayed.
          <button type="button" className="text-accent font-medium" onClick={() => setImgs(true)}>Display images below</button>
          <button type="button" className="text-accent" onClick={async () => { await api.patch('/settings', { settings: { ...settings, images: 'always' } }); setImgs(true); notify('Images will always be displayed. Change this in Settings.'); }}>Always display images</button>
        </div>
      )}
      {m.invite && <InviteCard m={m} />}
      <div className="mt-4 sm:ml-[52px]">
        {m.html ? <HtmlBody html={m.html} allowRemote={imgs} collapseQuotes={!showQuote} /> : <TextBody text={m.text || ''} collapse={!showQuote} />}
        {hasQuote(m) && (
          <button type="button" title={showQuote ? 'Hide expanded content' : 'Show trimmed content'} onClick={() => setShowQuote((s) => !s)}
            className="mt-2 px-1.5 h-3 leading-[0] rounded-sm bg-chip hover:bg-line text-fg2 text-base">⋯</button>
        )}
        <Attachments list={m.attachments} messageId={m.id} />
      </div>
    </div>
  );
}

export default function ThreadView({ threadId, folder, back }) {
  const { me, act, refreshCounts, labels, compose, settings, version, notify, refresh } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState(new Set());
  const [reply, setReply] = useState(null); // {mode, message}
  const [filterFor, setFilterFor] = useState(null);
  const blockSender = async (from) => {
    if (!confirm(`Block ${from.address}?\n\nFuture messages from this sender will go to Spam, and existing ones will move there too.`)) return;
    await api.post('/blocked', { address: from.address });
    notify(`${from.address} was blocked. Future messages will go to Spam.`);
    refresh(); back();
  };
  const myAddr = me.mailbox.address;

  const load = useCallback(() => api.get(`/threads/${threadId}?folder=${folder}`).then((d) => {
    setData(d);
    setExpanded((prev) => {
      if (prev.size) return new Set([...prev].filter((id) => d.messages.some((m) => m.id === id)).concat(d.messages.filter((m) => m.was_unread).map((m) => m.id)));
      const s = new Set(d.messages.filter((m) => m.was_unread).map((m) => m.id));
      s.add(d.messages[d.messages.length - 1].id);
      return s;
    });
    refreshCounts();
  }).catch(() => setError(true)), [threadId, folder, refreshCounts]);

  useEffect(() => { setData(null); setExpanded(new Set()); setReply(null); setError(false); }, [threadId]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { if (data) document.title = `${data.subject || '(no subject)'} - ${myAddr} - Mail`; }, [data, myAddr]);

  const messages = data?.messages.filter((m) => m.folder !== 'drafts') || [];
  const drafts = data?.messages.filter((m) => m.folder === 'drafts') || [];
  const last = messages[messages.length - 1];
  const doAct = (action, message, undo) => { act({ action, thread_ids: [threadId], folder, message, undo }); if (!['read', 'star', 'unstar', 'label', 'unlabel', 'important', 'unimportant'].includes(action)) back(); };
  const isInbox = data?.folders.includes('inbox');

  const startReply = useCallback((m, mode) => { setReply({ mode, message: m, key: Date.now() }); setTimeout(() => document.getElementById('inline-reply')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50); }, []);
  const startForward = useCallback((m) => startReply(m, 'forward'), [startReply]);

  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable || e.ctrlKey || e.metaKey || !last) return;
      if (e.key === 'r') { e.preventDefault(); startReply(last, 'reply'); }
      else if (e.key === 'a') { e.preventDefault(); startReply(last, 'replyAll'); }
      else if (e.key === 'f') { e.preventDefault(); startForward(last); }
      else if (e.key === 'u' || e.key === 'Escape') back();
      else if (e.key === 'e') doAct(isInbox ? 'archive' : 'inbox', isInbox ? 'Conversation archived.' : 'Conversation moved to Inbox.', isInbox ? 'inbox' : 'archive');
      else if (e.key === '#') doAct('trash', 'Conversation moved to Trash.', 'restore');
      else if (e.key === '!') doAct('spam', 'Conversation marked as spam.', 'notspam');
      else if (e.key === 'U' && e.shiftKey) doAct('unread');
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  if (error) return <div className="p-10 text-center text-fg2">This conversation could not be found. <button type="button" className="text-accent" onClick={back}>Go back</button></div>;
  if (!data) return <div className="grid place-items-center h-40"><Spinner /></div>;

  const imagesAlways = settings.images === 'always';
  const replyAllPossible = last && [...last.to, ...last.cc].filter((a) => a.address !== myAddr).length + (last.is_me ? 0 : 1) > 1;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center h-12 px-2 shrink-0 gap-1 no-print">
        <IconButton icon="back" label={`Back to ${folder}`} onClick={back} />
        {folder === 'trash' ? <IconButton icon="unarchive" label="Not trash" onClick={() => doAct('restore', 'Conversation restored.')} />
          : folder === 'spam' ? <IconButton icon="inbox" label="Not spam" onClick={() => doAct('notspam', 'Conversation moved to Inbox.')} />
            : isInbox ? <IconButton icon="archive" label="Archive" onClick={() => doAct('archive', 'Conversation archived.', 'inbox')} />
              : <IconButton icon="unarchive" label="Move to Inbox" onClick={() => doAct('inbox', 'Conversation moved to Inbox.', 'archive')} />}
        {folder !== 'spam' && <IconButton icon="spam" label="Report spam" onClick={() => doAct('spam', 'Conversation marked as spam.', 'notspam')} />}
        <IconButton icon="trash" label={folder === 'trash' ? 'Delete forever' : 'Delete'} onClick={() => (folder === 'trash' ? confirm('Delete this conversation forever?') && doAct('delete', 'Conversation deleted forever.') : doAct('trash', 'Conversation moved to Trash.', 'restore'))} />
        <span className="w-px h-5 bg-line mx-2" />
        <IconButton icon="markunread" label="Mark as unread" onClick={() => doAct('unread')} />
        {folder !== 'trash' && folder !== 'spam' && <SnoozeButton onSnooze={(until) => { act({ action: 'snooze', thread_ids: [threadId], folder, until, undo: 'unsnooze', message: `Snoozed until ${new Date(until).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` }); back(); }} />}
        <Menu width={220} trigger={({ toggle }) => <IconButton icon="label" label="Labels" onClick={toggle} />}
          items={labels.length ? [{ header: 'Label as:' }, ...labels.map((l) => ({ label: l.name, icon: 'labelF', iconColor: l.color, checked: data.labels.some((x) => x.id === l.id),
            onClick: async () => { const has = data.labels.some((x) => x.id === l.id); await act({ action: has ? 'unlabel' : 'label', thread_ids: [threadId], folder, label_id: l.id }); load(); } }))] : [{ header: 'Create a label from the sidebar first' }]} />
        <Menu width={220} trigger={({ toggle }) => <IconButton icon="more" label="More" onClick={toggle} />}
          items={[
            { label: 'Mark as important', icon: 'important', onClick: () => doAct('important') },
            last && !last.is_me && { label: 'Filter messages like these', icon: 'filter', onClick: () => setFilterFor(last) },
            last && !last.is_me && { label: `Block "${last.from.name || last.from.address}"`, icon: 'block', onClick: () => blockSender(last.from) },
            { label: 'Mark as not important', icon: 'importantO', onClick: () => doAct('unimportant') },
            { label: 'Print all', icon: 'print', onClick: () => window.print() },
          ]} />
      </div>
      <div className="flex-1 overflow-y-auto scroll-thin min-h-0 pb-16">
        <div className="flex items-start gap-3 pl-[72px] pr-6 pt-4 pb-3">
          <h1 className="text-[22px] leading-7 flex-1 break-words">
            {data.subject || '(no subject)'}
            {isInbox && <span className="inline-flex align-middle ml-2"><LabelChip label={{ name: 'Inbox', color: 'var(--chip)' }} onRemove={() => doAct('archive', 'Conversation archived.', 'inbox')} /></span>}
            {data.labels.map((l) => <span key={l.id} className="inline-flex align-middle ml-1.5"><LabelChip label={l} onRemove={async () => { await act({ action: 'unlabel', thread_ids: [threadId], folder, label_id: l.id }); load(); }} /></span>)}
          </h1>
          <IconButton icon="print" label="Print all" className="hidden sm:grid no-print" onClick={() => window.print()} />
        </div>
        {folder === 'spam' && last?.spam && <SpamBanner m={last} onNotSpam={() => doAct('notspam', 'Conversation moved to Inbox. Future messages like this won\'t be marked as spam.')} />}
        {data.messages.some((m) => m.snoozed_until) && folder !== 'trash' && (
          <div className="mx-6 mb-3 text-sm text-[#b06000] dark:text-[#fdd663] flex items-center gap-2"><Icon name="snooze" size={18} />
            Snoozed until {new Date(Math.max(...data.messages.map((m) => m.snoozed_until || 0))).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
            <button type="button" className="text-accent ml-2" onClick={() => doAct('unsnooze', 'Conversation moved to Inbox.')}>Unsnooze</button></div>
        )}
        <div className="mx-2 sm:mx-4">
          {messages.map((m) => (
            <Message key={m.id} m={m} me={myAddr} threadFolder={folder} imagesAlways={imagesAlways}
              expanded={expanded.has(m.id)} onToggle={() => setExpanded((s) => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })}
              onReply={startReply} onForward={startForward}
              onStar={(x) => act({ action: x.starred ? 'unstar' : 'star', message_ids: [x.id] }).then(load)} />
          ))}
          {drafts.map((d) => (
            <div key={d.id} className="flex items-center gap-3 px-4 py-3 border-t border-line">
              <Avatar name={me.mailbox.name} address={myAddr} size={40} />
              <div className="flex-1 min-w-0"><span className="text-danger font-medium">Draft</span> <span className="text-sm text-fg2 truncate">{d.snippet}</span></div>
              <Button variant="text" onClick={() => compose({ draft_id: d.id, thread_id: threadId })}>Edit</Button>
            </div>
          ))}
          <div id="inline-reply" className="pl-0 sm:pl-[52px] pt-4 no-print">
            {reply ? (
              <Composer key={reply.key} inline init={{ mode: reply.mode, message: reply.message, subject: data.subject }}
                onClose={() => setReply(null)} onSent={() => { setReply(null); load(); }} />
            ) : last && (
              <div className="flex flex-wrap gap-3 px-4">
                <Button variant="outline" className="!text-fg2 !px-5" onClick={() => startReply(last, 'reply')}><Icon name="reply" />Reply</Button>
                {replyAllPossible && <Button variant="outline" className="!text-fg2 !px-5" onClick={() => startReply(last, 'replyAll')}><Icon name="replyAll" />Reply all</Button>}
                <Button variant="outline" className="!text-fg2 !px-5" onClick={() => startForward(last)}><Icon name="forward" />Forward</Button>
              </div>
            )}
          </div>
        </div>
      </div>
      {filterFor && <FilterDialog open onClose={() => setFilterFor(null)} initial={{ criteria: { from: filterFor.from.address } }} />}
    </div>
  );
}


function SpamBanner({ m, onNotSpam }) {
  const [open, setOpen] = useState(false);
  const top = m.spam.reasons.filter((r) => r.points > 0);
  return (
    <div className="mx-6 mb-4 rounded-lg bg-[#f2f2f2] dark:bg-[#2a2b2d] p-4 text-sm flex gap-4 items-start">
      <span className="w-9 h-9 rounded-full bg-[#fce8e6] dark:bg-[#5c1a17] grid place-items-center shrink-0 text-danger"><Icon name="spam" /></span>
      <div className="flex-1">
        <div className="font-medium">Why is this message in spam?</div>
        <p className="text-fg2 mt-1">{top[0]?.text || 'It is similar to messages that were identified as spam in the past.'}</p>
        {open && top.length > 1 && <ul className="list-disc pl-5 mt-2 text-fg2 space-y-0.5">{top.slice(1).map((r, i) => <li key={i}>{r.text}</li>)}</ul>}
        <div className="flex gap-2 mt-3">
          <Button variant="outline" className="!h-9 !px-4" onClick={onNotSpam}>Report not spam</Button>
          {top.length > 1 && <Button variant="text" className="!h-9 !px-3" onClick={() => setOpen((o) => !o)}>{open ? 'Hide details' : 'Learn more'}</Button>}
        </div>
      </div>
    </div>
  );
}
