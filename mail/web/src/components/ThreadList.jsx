import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from './Icons.jsx';
import { IconButton, Checkbox, Menu, Spinner } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { api } from '../lib/api.js';
import { listDate, fullDate, avatarColor } from '../lib/format.js';
import SnoozeButton from './Snooze.jsx';

const TITLES = { inbox: 'Inbox', starred: 'Starred', snoozed: 'Snoozed', important: 'Important', sent: 'Sent', drafts: 'Drafts', all: 'All Mail', spam: 'Spam', trash: 'Trash' };

export function LabelChip({ label, onRemove, small }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded ${small ? 'px-1 text-[11px] leading-4' : 'px-1.5 text-xs leading-5'} text-[#1f1f1f] whitespace-nowrap`} style={{ background: label.color }}>
      {label.name}
      {onRemove && <button type="button" onClick={onRemove} aria-label={`Remove label ${label.name}`} className="opacity-60 hover:opacity-100"><Icon name="close" size={12} /></button>}
    </span>
  );
}

function Senders({ t }) {
  const list = t.senders.slice(0, 3);
  return (
    <span className="truncate">
      {t.has_draft && !t.senders.length ? null : list.map((s, i) => (
        <span key={i}>{i > 0 && ', '}<span className={s.unread ? 'font-bold text-fg' : ''}>{s.name}</span></span>
      ))}
      {t.senders.length > 3 && ' …'}
      {t.has_draft && <span className="text-danger">{t.senders.length ? ', ' : ''}Draft</span>}
      {t.count > 1 && <span className="text-muted font-normal"> {t.count}</span>}
    </span>
  );
}

function useNarrow() {
  const [n, setN] = useState(() => window.innerWidth < 768);
  useEffect(() => { const on = () => setN(window.innerWidth < 768); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on); }, []);
  return n;
}

function MobileRow({ t, selected, onOpen, onSelect, onStar }) {
  const lead = t.senders[0]?.name || '';
  return (
    <div role="listitem" onClick={onOpen} className={`flex gap-3 px-4 py-3 ${selected ? 'bg-selected' : ''} active:bg-hover`}>
      <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(); }} aria-label="Select" className="shrink-0">
        {selected ? <span className="w-10 h-10 rounded-full bg-accent text-accent-fg grid place-items-center"><Icon name="check" /></span>
          : <span className="w-10 h-10 rounded-full grid place-items-center text-white text-lg" style={{ background: avatarColor(lead) }}>{lead.replace(/^To: /, '')[0]?.toUpperCase() || '?'}</span>}
      </button>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <div className={`flex-1 truncate text-base ${t.unread ? 'font-bold' : ''}`}><Senders t={t} /></div>
          <span className={`text-xs shrink-0 ${t.unread ? 'font-bold' : 'text-fg2'}`}>{listDate(t.date)}</span>
        </div>
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <div className={`truncate text-sm ${t.unread ? 'font-bold' : ''}`}>{t.subject || '(no subject)'}</div>
            <div className="truncate text-sm text-fg2">{t.snippet}</div>
          </div>
          <IconButton icon="star" filled={t.starred} label="Star" size={32} className={t.starred ? '!text-star' : 'text-muted'} onClick={(e) => { e.stopPropagation(); onStar(); }} />
        </div>
      </div>
    </div>
  );
}

export default function ThreadList({ folder, labelId, q, basePath }) {
  const narrow = useNarrow();
  const { version, act, refresh, labels, compose, counts, settings } = useApp();
  const nav = useNavigate();
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState(new Set());
  const [focus, setFocus] = useState(0);

  const url = useMemo(() => {
    const p = new URLSearchParams({ page: String(page) });
    if (q) p.set('q', q); else if (labelId) p.set('label', labelId); else p.set('folder', folder);
    return `/threads?${p}`;
  }, [folder, labelId, q, page]);

  useEffect(() => { setPage(0); setSel(new Set()); setFocus(0); }, [folder, labelId, q]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.get(url).then((d) => alive && setData(d)).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [url, version]);

  const items = data?.items || [];
  const ctx = data?.folder || folder;
  const label = labels.find((l) => l.id === labelId);
  const title = q ? `Search results` : label ? label.name : TITLES[folder];
  useEffect(() => { document.title = `${title}${folder === 'inbox' && counts.inbox ? ` (${counts.inbox})` : ''} - Mail`; }, [title, folder, counts.inbox]);

  const selected = [...sel];
  const allChecked = items.length > 0 && sel.size === items.length;
  const anyUnread = items.some((t) => sel.has(t.id) && t.unread);
  const toggle = (id, on) => setSel((s) => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n; });
  const run = useCallback((action, extra = {}) => {
    const ids = extra.ids || selected;
    if (!ids.length) return;
    const msgs = { archive: 'Conversation archived.', trash: 'Conversation moved to Trash.', spam: 'Conversation marked as spam.', notspam: 'Conversation moved to Inbox.', restore: 'Conversation restored.', delete: 'Conversation deleted forever.', inbox: 'Conversation moved to Inbox.', label: 'Label added.', move: 'Conversation moved.' };
    const undo = { archive: 'inbox', trash: 'restore', spam: 'notspam', inbox: 'archive' }[action];
    const n = ids.length;
    act({ action, thread_ids: ids, folder: ctx, label_id: extra.label_id, undo, message: msgs[action] && (n > 1 ? msgs[action].replace('Conversation', `${n} conversations`) : msgs[action]) });
    setSel(new Set());
  }, [selected, act, ctx]);

  const open = (t) => {
    if (ctx === 'drafts' && t.draft_id) { compose({ draft_id: t.draft_id, thread_id: t.id }); return; }
    nav(`${basePath}/${t.id}`);
  };

  // Keyboard: j/k move, x select, enter/o open, e archive, # trash, s star, shift+i/u read/unread
  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable || e.ctrlKey || e.metaKey) return;
      const t = items[focus];
      if (e.key === 'j') setFocus((f) => Math.min(items.length - 1, f + 1));
      else if (e.key === 'k') setFocus((f) => Math.max(0, f - 1));
      else if (e.key === 'x' && t) toggle(t.id, !sel.has(t.id));
      else if ((e.key === 'Enter' || e.key === 'o') && t) open(t);
      else if (e.key === 'e') run(ctx === 'inbox' ? 'archive' : 'inbox', { ids: selected.length ? selected : t ? [t.id] : [] });
      else if (e.key === '#') run('trash', { ids: selected.length ? selected : t ? [t.id] : [] });
      else if (e.key === 's' && t) act({ action: t.starred ? 'unstar' : 'star', thread_ids: [t.id], folder: ctx });
      else if (e.key === 'I' && e.shiftKey) run('read', { ids: selected.length ? selected : t ? [t.id] : [] });
      else if (e.key === 'U' && e.shiftKey) run('unread', { ids: selected.length ? selected : t ? [t.id] : [] });
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  });

  const start = data ? page * data.page_size + 1 : 0;
  const end = data ? Math.min(data.total, start + items.length - 1) : 0;
  const dense = settings.density === 'compact' ? 'h-8' : settings.density === 'comfortable' ? 'h-12' : 'h-10';

  const bulk = ctx === 'trash' ? [['restore', 'Not trash', 'unarchive'], ['delete', 'Delete forever', 'trash']]
    : ctx === 'spam' ? [['notspam', 'Not spam', 'inbox'], ['delete', 'Delete forever', 'trash']]
      : ctx === 'drafts' ? [['delete', 'Discard drafts', 'trash']]
        : [[ctx === 'inbox' || labelId ? 'archive' : 'inbox', ctx === 'inbox' || labelId ? 'Archive' : 'Move to Inbox', ctx === 'inbox' || labelId ? 'archive' : 'unarchive'], ['spam', 'Report spam', 'spam'], ['trash', 'Delete', 'trash']];

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className={`flex items-center h-12 pl-2 pr-4 shrink-0 gap-1 ${narrow && sel.size === 0 ? 'hidden' : ''}`}>
        <div className="flex items-center">
          <Checkbox checked={allChecked} indeterminate={sel.size > 0 && !allChecked} onChange={(on) => setSel(on ? new Set(items.map((t) => t.id)) : new Set())} />
          <Menu width={160} trigger={({ toggle: t }) => <IconButton icon="expand" label="Select" size={20} iconSize={18} onClick={t} className="-ml-2" />}
            items={[
              { label: 'All', onClick: () => setSel(new Set(items.map((t) => t.id))) },
              { label: 'None', onClick: () => setSel(new Set()) },
              { label: 'Read', onClick: () => setSel(new Set(items.filter((t) => !t.unread).map((t) => t.id))) },
              { label: 'Unread', onClick: () => setSel(new Set(items.filter((t) => t.unread).map((t) => t.id))) },
              { label: 'Starred', onClick: () => setSel(new Set(items.filter((t) => t.starred).map((t) => t.id))) },
              { label: 'Unstarred', onClick: () => setSel(new Set(items.filter((t) => !t.starred).map((t) => t.id))) },
            ]} />
        </div>
        {sel.size === 0 ? (
          <>
            <IconButton icon="refresh" label="Refresh" onClick={refresh} />
            {(ctx === 'trash' || ctx === 'spam') && items.length > 0 && (
              <button type="button" className="ml-2 text-sm text-accent hover:underline" onClick={async () => {
                if (!confirm(`Delete all messages in ${TITLES[ctx]} forever?`)) return;
                await api.post(`/folders/${ctx}/empty`); refresh();
              }}>Empty {TITLES[ctx]} now</button>
            )}
          </>
        ) : (
          <>
            {bulk.map(([a, l, i]) => <IconButton key={a} icon={i} label={l} onClick={() => run(a)} />)}
            <span className="w-px h-5 bg-line mx-2" />
            <IconButton icon={anyUnread ? 'markread' : 'markunread'} label={anyUnread ? 'Mark as read' : 'Mark as unread'} onClick={() => run(anyUnread ? 'read' : 'unread')} />
            {['inbox', 'all', 'starred', 'important', 'snoozed'].includes(ctx) && <SnoozeButton onSnooze={(until) => { act({ action: 'snooze', thread_ids: selected, folder: ctx, until, message: 'Snoozed.', undo: 'unsnooze' }); setSel(new Set()); }} />}
            {ctx === 'snoozed' && <IconButton icon="inbox" label="Unsnooze" onClick={() => run('unsnooze')} />}
            {ctx !== 'drafts' && ctx !== 'trash' && ctx !== 'spam' && (
              <>
                <Menu width={220} trigger={({ toggle: t }) => <IconButton icon="label" label="Labels" onClick={t} />}
                  items={labels.length ? [{ header: 'Label as:' }, ...labels.map((l) => ({ label: l.name, icon: 'labelF', iconColor: l.color, onClick: () => run('label', { label_id: l.id }) }))] : [{ header: 'Create a label from the sidebar first' }]} />
                <Menu width={220} trigger={({ toggle: t }) => <IconButton icon="more" label="More" onClick={t} />}
                  items={[
                    { label: 'Add star', icon: 'star', onClick: () => run('star') },
                    { label: 'Remove star', icon: 'star', onClick: () => run('unstar') },
                    { label: 'Mark as important', icon: 'important', onClick: () => run('important') },
                    { label: 'Mark as not important', icon: 'importantO', onClick: () => run('unimportant') },
                    labels.length && { divider: true },
                    ...labels.map((l) => ({ label: `Move to ${l.name}`, icon: 'labelF', iconColor: l.color, onClick: () => run('move', { label_id: l.id }) })),
                  ]} />
              </>
            )}
          </>
        )}
        <div className="flex-1" />
        {data && data.total > 0 && (
          <div className="flex items-center gap-1 text-xs text-fg2">
            <span className="mr-2" title={`${data.total} conversations`}>{start}–{end} of {data.total.toLocaleString()}</span>
            <IconButton icon="chevronLeft" label="Newer" size={36} disabled={page === 0} onClick={() => setPage((p) => p - 1)} />
            <IconButton icon="chevronRight" label="Older" size={36} disabled={end >= data.total} onClick={() => setPage((p) => p + 1)} />
          </div>
        )}
      </div>

      {q && <div className="px-6 pb-2 text-sm text-fg2">Results for <b className="text-fg">{q}</b></div>}
      {(ctx === 'trash' || ctx === 'spam') && items.length > 0 && (
        <div className="mx-4 mb-2 px-4 py-2 rounded-lg bg-read text-sm text-fg2 text-center">Messages that have been in {TITLES[ctx]} more than 30 days will be automatically deleted.</div>
      )}

      <div className="flex-1 overflow-y-auto scroll-thin min-h-0" role="list">
        {loading && !data && <div className="grid place-items-center py-20"><Spinner /></div>}
        {data && items.length === 0 && (
          <div className="text-center py-16 text-sm text-fg2">
            {q ? 'No messages matched your search. Try using search options such as sender, date, size and more.'
              : ctx === 'inbox' ? <><p className="text-base mb-1">Your Primary tab is empty.</p><p>Mail sent to {''}your address will show up here.</p></>
                : ctx === 'drafts' ? 'You don\'t have any saved drafts. Saving a draft allows you to keep a message you aren\'t ready to send yet.'
                  : ctx === 'snoozed' ? "Nothing snoozed. Snooze a conversation and it will come back to the top of your inbox when you choose."
                  : ctx === 'starred' ? 'No starred messages. Stars let you give messages a special status to make them easier to find.'
                    : ctx === 'spam' ? 'Hooray, no spam here!'
                      : ctx === 'trash' ? 'No conversations in Trash.'
                        : 'No conversations here.'}
          </div>
        )}
        {narrow && <div className="px-4 pt-1 pb-1 text-xs font-medium text-fg2 uppercase tracking-wide">{title}</div>}
        {items.map((t, i) => {
          const isSel = sel.has(t.id);
          if (narrow) return <MobileRow key={t.id} t={t} selected={isSel} onOpen={() => (sel.size ? toggle(t.id, !isSel) : open(t))} onSelect={() => toggle(t.id, !isSel)} onStar={() => act({ action: t.starred ? 'unstar' : 'star', thread_ids: [t.id], folder: ctx })} />;
          return (
            <div key={t.id} role="listitem" draggable
              onDragStart={(e) => { const ids = isSel ? selected : [t.id]; e.dataTransfer.setData('application/x-threads', JSON.stringify(ids)); e.dataTransfer.setData('application/x-folder', ctx); e.dataTransfer.effectAllowed = 'move'; }}
              onClick={() => { setFocus(i); open(t); }}
              className={`group relative flex items-center ${dense} pr-4 cursor-pointer border-b border-line/60 text-sm
                ${isSel ? 'bg-selected' : t.unread ? 'bg-surface' : 'bg-read'} hover:shadow-[inset_1px_0_0_#dadce0,inset_-1px_0_0_#dadce0,0_1px_2px_0_rgba(60,64,67,.3),0_1px_3px_1px_rgba(60,64,67,.15)] hover:z-10
                ${focus === i ? 'before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[3px] before:bg-accent' : ''}`}>
              <div className="flex items-center pl-2 shrink-0">
                <Checkbox checked={isSel} onChange={(on) => toggle(t.id, on)} />
                <IconButton icon="star" filled={t.starred} label={t.starred ? 'Starred' : 'Not starred'} size={32} className={t.starred ? '!text-star' : 'opacity-60 group-hover:opacity-100'}
                  onClick={(e) => { e.stopPropagation(); act({ action: t.starred ? 'unstar' : 'star', thread_ids: [t.id], folder: ctx }); }} />
                <IconButton icon={t.important ? 'important' : 'importantO'} label={t.important ? 'Important' : 'Not important'} size={32} className={`hidden md:grid ${t.important ? '!text-[#f4b400]' : 'opacity-0 group-hover:opacity-60'}`}
                  onClick={(e) => { e.stopPropagation(); act({ action: t.important ? 'unimportant' : 'important', thread_ids: [t.id], folder: ctx }); }} />
              </div>
              <div className={`w-[120px] md:w-[200px] shrink-0 pl-2 pr-6 truncate ${t.unread ? 'font-bold' : ''}`}><Senders t={t} /></div>
              <div className="flex-1 min-w-0 flex items-center gap-1.5 truncate">
                {q && t.folders.includes('inbox') && <span className="text-[11px] rounded px-1 bg-chip text-fg2 shrink-0">Inbox</span>}
                {t.labels.map((l) => <LabelChip key={l.id} label={l} small />)}
                <span className={`truncate ${t.unread ? 'font-bold' : ''}`}>{t.subject || '(no subject)'}</span>
                <span className="text-muted truncate"> - {t.snippet}</span>
                {t.attachments && <Icon name="attach" size={16} className="text-muted shrink-0 rotate-45" />}
              </div>
              <div className={`row-date w-[80px] shrink-0 text-right text-xs ${t.unread ? 'font-bold' : 'text-fg2'}`} title={fullDate(t.date)}>{t.snoozed_until && ctx === 'snoozed' ? <span className="text-[#b06000] dark:text-[#fdd663]">{new Date(t.snoozed_until).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span> : listDate(t.date)}</div>
              <div className="row-actions items-center shrink-0 -mr-2" onClick={(e) => e.stopPropagation()}>
                {ctx !== 'trash' && ctx !== 'spam' && ctx !== 'drafts' && (ctx === 'inbox' || labelId
                  ? <IconButton icon="archive" label="Archive" size={36} onClick={() => run('archive', { ids: [t.id] })} />
                  : <IconButton icon="unarchive" label="Move to Inbox" size={36} onClick={() => run('inbox', { ids: [t.id] })} />)}
                {ctx === 'trash' ? <IconButton icon="unarchive" label="Not trash" size={36} onClick={() => run('restore', { ids: [t.id] })} />
                  : <IconButton icon="trash" label={ctx === 'drafts' || ctx === 'spam' ? 'Delete forever' : 'Delete'} size={36} onClick={() => run(ctx === 'drafts' || ctx === 'spam' ? 'delete' : 'trash', { ids: [t.id] })} />}
                {['inbox', 'all', 'starred', 'important', 'snoozed'].includes(ctx) && <SnoozeButton size={36} align="right" onSnooze={(until) => act({ action: 'snooze', thread_ids: [t.id], folder: ctx, until, message: `Snoozed until ${new Date(until).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, undo: 'unsnooze' })} />}
                {ctx !== 'drafts' && <IconButton icon={t.unread ? 'markread' : 'markunread'} label={t.unread ? 'Mark as read' : 'Mark as unread'} size={36} onClick={() => run(t.unread ? 'read' : 'unread', { ids: [t.id] })} />}
              </div>
            </div>
          );
        })}
        {data && items.length > 0 && <div className="text-center text-xs text-muted py-6">Mirai Mail · conversations are stored on your own server</div>}
      </div>
    </div>
  );
}
