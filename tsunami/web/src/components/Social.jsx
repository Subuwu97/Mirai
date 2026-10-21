import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, Button, Menu, IconButton, Modal } from './ui.jsx';
import Icon from './Icons.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import { compact, timeAgo, linkify } from '../lib/format.js';
import { MemberBadge } from './Membership.jsx';

export function SubscribeButton({ channel, onChange, className = '' }) {
  const { me, requireLogin, notify } = useApp();
  const [sub, setSub] = useState(channel.subscribed);
  useEffect(() => setSub(channel.subscribed), [channel.subscribed, channel.id]);
  if (me.channels?.some((c) => c.id === channel.id)) return null;
  const click = requireLogin(async () => {
    const next = !sub;
    setSub(next);
    try {
      const r = await api.post(`/channels/${channel.id}/subscribe`, { subscribed: next });
      onChange?.(r);
      notify(next ? `Subscribed to ${channel.name}` : 'Subscription removed');
    } catch (e) { setSub(!next); notify(e.message); }
  });
  return (
    <button type="button" onClick={click}
      className={`h-9 px-4 rounded-full text-sm font-medium transition-colors ${sub ? 'bg-chip hover:bg-chip-hover inline-flex items-center gap-1.5 pl-3' : 'bg-fg text-bg hover:opacity-85'} ${className}`}>
      {sub && <Icon name="bell" size={20} />}{sub ? 'Subscribed' : 'Subscribe'}
    </button>
  );
}

export function RichText({ text, onSeek }) {
  return linkify(text || '', onSeek).map((p, i) => {
    if (typeof p === 'string') return <span key={i}>{p}</span>;
    if (p.type === 'url') return <a key={p.key} href={p.value} target="_blank" rel="noreferrer noopener" className="text-accent break-all">{p.value}</a>;
    if (p.type === 'time') return onSeek ? <button key={p.key} type="button" onClick={() => onSeek(p.seconds)} className="text-accent">{p.value}</button> : <span key={p.key}>{p.value}</span>;
    return <Link key={p.key} to={`/results?search_query=${encodeURIComponent(p.value)}`} className="text-accent">{p.value}</Link>;
  });
}

function CommentBox({ onSubmit, placeholder = 'Add a comment…', autoFocus, onCancel, initial = '', submitLabel = 'Comment', small }) {
  const { me, requireLogin } = useApp();
  const [text, setText] = useState(initial);
  const [focused, setFocused] = useState(!!autoFocus);
  const ref = useRef(null);
  useEffect(() => {
    const t = ref.current;
    if (t) { t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px`; }
  }, [text]);
  const send = async () => {
    if (!text.trim()) return;
    await onSubmit(text.trim());
    setText(''); setFocused(false); onCancel?.();
  };
  return (
    <div className="flex gap-4">
      {me.user && <Avatar src={me.channel?.avatar || me.user.picture} name={me.user.name} size={small ? 24 : 40} />}
      <div className="flex-1">
        <textarea ref={ref} rows={1} value={text} autoFocus={autoFocus} placeholder={placeholder}
          onFocus={requireLogin(() => setFocused(true))} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(); }}
          className="w-full resize-none bg-transparent outline-none border-b border-line focus:border-fg pb-1 text-sm overflow-hidden" maxLength={2000} />
        {focused && (
          <div className="flex justify-end gap-2 mt-2">
            <Button variant="tonal" className="bg-transparent" onClick={() => { setText(initial); setFocused(false); onCancel?.(); }}>Cancel</Button>
            <Button variant="accent" disabled={!text.trim()} onClick={send}>{submitLabel}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Comment({ c, video, onDelete, onSeek, onReplyAdded, onUpdate }) {
  const { requireLogin, me } = useApp();
  const [liked, setLiked] = useState(c.liked);
  const [likes, setLikes] = useState(c.likes);
  const [replying, setReplying] = useState(false);
  const [showReplies, setShowReplies] = useState(false);
  const [replies, setReplies] = useState(null);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(!!c.hidden);
  // Moderators hide a comment (only its author and staff still see it) or bring it back.
  const moderate = async () => { await api.post(`/admin/comments/${c.id}`, { action: hidden ? 'restore' : 'hide' }); setHidden(!hidden); };
  const long = c.text.length > 300 || c.text.split('\n').length > 5;

  const like = requireLogin(async () => {
    const r = await api.post(`/comments/${c.id}/like`, { liked: !liked });
    setLiked(r.liked); setLikes(r.likes);
  });
  const loadReplies = async () => {
    if (!showReplies && !replies) setReplies(await api.get(`/comments/${c.id}/replies`));
    setShowReplies((s) => !s);
  };
  const reply = async (text) => {
    const r = await api.post(`/videos/${video.id}/comments`, { text, parent_id: c.id });
    setReplies((rs) => [...(rs || []), r]);
    setShowReplies(true);
    onReplyAdded?.(c.parent_id || c.id);
  };
  const patch = async (body) => onUpdate?.(await api.patch(`/comments/${c.id}`, body));

  return (
    <div className="flex gap-4">
      <Link to={c.author.handle ? `/@${c.author.handle}` : '#'} className="shrink-0"><Avatar src={c.author.avatar} name={c.author.name} size={c.parent_id ? 24 : 40} /></Link>
      <div className="flex-1 min-w-0">
        {c.pinned && <div className="flex items-center gap-1 text-xs text-fg2 mb-1"><Icon name="pin" size={16} />Pinned by {video.channel.name}</div>}
        <div className="flex items-center gap-1 text-[13px]">
          <Link to={c.author.handle ? `/@${c.author.handle}` : '#'} className={`font-medium ${c.author.is_creator ? 'bg-chip-hover rounded-full px-2' : ''}`}>@{c.author.handle || c.author.name}</Link>
          <MemberBadge m={c.author.member} />
          <span className="text-fg2 text-xs ml-1">{timeAgo(c.created_at)}{c.edited ? ' (edited)' : ''}</span>
          {hidden && <span className="ml-1 rounded-full bg-red-500/15 text-red-600 dark:text-red-400 text-[10px] px-1.5" title="Only the author and moderators can see it">Hidden by a moderator</span>}
        </div>
        {editing ? (
          <div className="mt-2"><CommentBox initial={c.text} autoFocus submitLabel="Save" onCancel={() => setEditing(false)} onSubmit={(text) => patch({ text })} /></div>
        ) : (
          <>
            <p className={`text-sm whitespace-pre-wrap break-words mt-0.5 ${long && !expanded ? 'line-clamp-3' : ''}`}><RichText text={c.text} onSeek={onSeek} /></p>
            {long && <button type="button" className="text-sm font-medium text-fg2 mt-1" onClick={() => setExpanded((x) => !x)}>{expanded ? 'Show less' : 'Read more'}</button>}
          </>
        )}
        <div className="flex items-center -ml-2 mt-1">
          <IconButton icon="like" filled={liked} label="Like" size={32} iconSize={18} onClick={like} />
          <span className="text-xs text-fg2 mr-2 min-w-[1ch]">{likes > 0 ? compact(likes) : ''}</span>
          {c.hearted && <span className="relative mx-1" title={`♥ by ${video.channel.name}`}><Avatar src={video.channel.avatar} name={video.channel.name} size={18} /><Icon name="heart" size={12} className="absolute -right-1.5 -bottom-1 text-red-500" /></span>}
          <button type="button" onClick={requireLogin(() => setReplying(true))} className="h-8 px-3 rounded-full hover:bg-hover text-xs font-medium">Reply</button>
          <div className="flex-1" />
          {(c.mine || video.is_owner || video.me?.is_staff) && (
            <Menu width={200} trigger={({ toggle }) => <IconButton icon="more" label="Actions" size={32} iconSize={20} onClick={toggle} />}
              items={[
                video.is_owner && !c.parent_id && { label: c.pinned ? 'Unpin' : 'Pin', icon: 'pin', onClick: () => patch({ pinned: !c.pinned }) },
                video.is_owner && { label: c.hearted ? 'Remove heart' : 'Heart', icon: 'heart', onClick: () => patch({ hearted: !c.hearted }) },
                c.mine && { label: 'Edit', icon: 'edit', onClick: () => setEditing(true) },
                video.me?.is_staff && { label: hidden ? 'Show again' : 'Hide (moderator)', icon: hidden ? 'eye' : 'eyeOff', onClick: moderate },
                { label: 'Delete', icon: 'trash', onClick: async () => { await api.del(`/comments/${c.id}`); onDelete(c); } },
              ]} />
          )}
        </div>
        {replying && <div className="mt-2"><CommentBox small autoFocus placeholder="Add a reply…" submitLabel="Reply" onCancel={() => setReplying(false)} onSubmit={reply} /></div>}
        {!c.parent_id && (c.reply_count > 0 || replies?.length > 0) && (
          <button type="button" onClick={loadReplies} className="flex items-center gap-2 h-9 px-3 -ml-3 mt-1 rounded-full hover:bg-accent/10 text-accent text-sm font-medium">
            <Icon name={showReplies ? 'chevronDown' : 'chevronDown'} size={20} className={showReplies ? 'rotate-180' : ''} />
            {Math.max(c.reply_count, replies?.length || 0)} {Math.max(c.reply_count, replies?.length || 0) === 1 ? 'reply' : 'replies'}
          </button>
        )}
        {showReplies && replies && (
          <div className="flex flex-col gap-4 mt-2">
            {replies.map((r) => <Comment key={r.id} c={r} video={video} onSeek={onSeek}
              onDelete={(d) => setReplies((rs) => rs.filter((x) => x.id !== d.id))}
              onUpdate={(u) => setReplies((rs) => rs.map((x) => (x.id === u.id ? u : x)))}
              onReplyAdded={() => {}} />)}
          </div>
        )}
        {me.user === undefined && null}
      </div>
    </div>
  );
}

export function Comments({ video, onSeek, compactHeader }) {
  const [sort, setSort] = useState('top');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(video.comment_count);
  const [page, setPage] = useState(0);
  const [next, setNext] = useState(0);
  const sentinel = useRef(null);
  const loading = useRef(false);

  useEffect(() => { setItems([]); setPage(0); setNext(0); }, [video.id, sort]);
  // Live count from the watch page's stats stream.
  useEffect(() => { setTotal(video.comment_count); }, [video.comment_count]);
  useEffect(() => {
    if (next === null || page !== next) return;
    loading.current = true;
    api.get(`/videos/${video.id}/comments?sort=${sort}&page=${page}`).then((d) => {
      setItems((xs) => (page === 0 ? d.items : [...xs, ...d.items])); setNext(d.next); setTotal(d.total);
    }).finally(() => { loading.current = false; });
  }, [video.id, sort, page, next]);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !loading.current && next !== null && next > page) setPage(next); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [next, page]);

  const add = async (text) => {
    const c = await api.post(`/videos/${video.id}/comments`, { text });
    setItems((xs) => [c, ...xs]);
    setTotal((t) => t + 1);
  };

  return (
    <section className="mt-6">
      <div className="flex items-center gap-8 mb-6">
        <h2 className={`${compactHeader ? 'text-base' : 'text-xl'} font-bold`}>{total.toLocaleString()} {total === 1 ? 'Comment' : 'Comments'}</h2>
        <Menu align="left" width={180} trigger={({ toggle }) => <button type="button" onClick={toggle} className="flex items-center gap-2 text-sm font-medium"><Icon name="sort" />Sort by</button>}
          items={[{ label: 'Top comments', onClick: () => setSort('top'), checked: sort === 'top' }, { label: 'Newest first', onClick: () => setSort('new'), checked: sort === 'new' }]} />
      </div>
      <CommentBox onSubmit={add} />
      <div className="flex flex-col gap-6 mt-8">
        {items.map((c) => (
          <Comment key={c.id} c={c} video={video} onSeek={onSeek}
            onDelete={(d) => { setItems((xs) => xs.filter((x) => x.id !== d.id)); setTotal((t) => Math.max(0, t - 1 - d.reply_count)); }}
            onUpdate={(u) => setItems((xs) => (u.pinned ? [u, ...xs.filter((x) => x.id !== u.id).map((x) => ({ ...x, pinned: false }))] : xs.map((x) => (x.id === u.id ? u : x))))}
            onReplyAdded={() => setTotal((t) => t + 1)} />
        ))}
      </div>
      <div ref={sentinel} className="h-8" />
    </section>
  );
}

export function ShareDialog({ open, onClose, url, title, startAt }) {
  const { notify } = useApp();
  const [withTime, setWithTime] = useState(false);
  const link = withTime && startAt ? `${url}&t=${Math.floor(startAt)}` : url;
  return (
    <Modal open={open} onClose={onClose} title="Share" width={500}>
      <div className="flex gap-6 py-2 overflow-x-auto no-scrollbar">
        {[
          ['Email', `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(link)}`, '#888'],
          ['X', `https://x.com/intent/post?url=${encodeURIComponent(link)}&text=${encodeURIComponent(title)}`, '#000'],
          ['Reddit', `https://www.reddit.com/submit?url=${encodeURIComponent(link)}&title=${encodeURIComponent(title)}`, '#ff4500'],
          ['WhatsApp', `https://wa.me/?text=${encodeURIComponent(`${title} ${link}`)}`, '#25d366'],
        ].map(([n, href, color]) => (
          <a key={n} href={href} target="_blank" rel="noreferrer" className="flex flex-col items-center gap-2 text-xs shrink-0">
            <span className="w-14 h-14 rounded-full grid place-items-center text-white font-bold" style={{ background: color }}>{n[0]}</span>{n}
          </a>
        ))}
      </div>
      <div className="flex items-center gap-2 mt-4 rounded-xl border border-line bg-bg pl-3 pr-1.5 py-1.5">
        <input readOnly value={link} className="flex-1 bg-transparent outline-none text-sm" onFocus={(e) => e.target.select()} />
        <Button variant="accent" onClick={() => { navigator.clipboard?.writeText(link); notify('Link copied to clipboard'); }}>Copy</Button>
      </div>
      {startAt > 0 && (
        <label className="flex items-center gap-3 mt-4 text-sm"><input type="checkbox" checked={withTime} onChange={(e) => setWithTime(e.target.checked)} className="w-4 h-4" />
          Start at {new Date(startAt * 1000).toISOString().substr(startAt >= 3600 ? 11 : 14, startAt >= 3600 ? 8 : 5)}</label>
      )}
    </Modal>
  );
}
