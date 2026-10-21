import { Link, useNavigate } from 'react-router-dom';
import { Avatar, Menu, IconButton } from './ui.jsx';
import { views, timeAgo, duration, compact } from '../lib/format.js';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';
import Icon from './Icons.jsx';
import { useState } from 'react';
import SaveDialog from './SaveDialog.jsx';
import { localResume } from '../lib/prefs.js';

export function Thumb({ v, resumeAt, className = '', rounded = 'rounded-xl' }) {
  const { me } = useApp();
  // How far you got: from the server when signed in (cards carry resume_at), from this browser otherwise.
  const at = resumeAt ?? (!me.user && v.viewers === undefined ? localResume(v.id) : 0);
  const pct = at && v.duration ? Math.min(100, (at / v.duration) * 100) : 0;
  return (
    <div className={`relative aspect-video overflow-hidden bg-chip ${rounded} ${className}`}>
      {v.thumb
        ? <img src={v.thumb} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
        : <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-accent-2/40 to-accent/60"><Icon name={v.status === 'live' ? 'live' : 'play'} size={48} className="text-white/80" /></div>}
      {v.status === 'live' || v.viewers !== undefined
        ? <span className="absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded bg-live text-white text-xs font-medium px-1.5 py-0.5"><Icon name="live" size={14} />LIVE</span>
        : v.duration > 0 && <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 text-white text-xs font-medium px-1 py-px">{duration(v.duration)}</span>}
      {v.members_only && <span className="absolute left-1.5 bottom-1.5 flex items-center gap-1 rounded bg-[#2ba640] text-white text-[11px] font-medium px-1.5 py-0.5"><Icon name="star" size={12} />Members only</span>}
      {v.status === 'processing' && <span className="absolute inset-0 grid place-items-center bg-black/60 text-white text-sm">Processing…</span>}
      {pct > 0 && <span className="absolute left-0 bottom-0 h-1 bg-white/40 w-full" data-watched={Math.round(pct)}><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>}
    </div>
  );
}

function CardMenu({ v, onRemove, removeLabel }) {
  const { requireLogin, notify } = useApp();
  const [saveOpen, setSaveOpen] = useState(false);
  const share = () => { navigator.clipboard?.writeText(`${location.origin}/watch?v=${v.id}`); notify('Link copied to clipboard'); };
  return (
    <>
      <Menu width={240} trigger={({ toggle }) => <IconButton icon="more" label="Action menu" size={36} onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggle(); }} className="opacity-0 group-hover:opacity-100 focus:opacity-100 -mr-2 shrink-0" />}
        items={[
          { label: 'Save to Watch later', icon: 'clock', onClick: requireLogin(() => api.put(`/playlists/WL/items/${v.id}`).then(() => notify('Saved to Watch later'))) },
          { label: 'Save to playlist', icon: 'save', onClick: requireLogin(() => setSaveOpen(true)) },
          { label: 'Share', icon: 'share', onClick: share },
          onRemove && { divider: true },
          onRemove && { label: removeLabel || 'Remove', icon: 'trash', onClick: onRemove },
        ]} />
      <SaveDialog open={saveOpen} onClose={() => setSaveOpen(false)} videoId={v.id} />
    </>
  );
}

/** Grid card used on Home, Subscriptions, Channel. */
export default function VideoCard({ v, showChannel = true, onRemove, removeLabel }) {
  const nav = useNavigate();
  const live = v.viewers !== undefined;
  const href = live ? `/live/${v.id}` : `/watch?v=${v.id}`;
  return (
    <div className="group flex flex-col gap-3 min-w-0">
      <Link to={href} className="block"><Thumb v={v} resumeAt={v.resume_at} /></Link>
      <div className="flex gap-3 pr-1">
        {showChannel && (
          <Link to={`/@${v.channel.handle}`} className="shrink-0 mt-0.5"><Avatar src={v.channel.avatar} name={v.channel.name} size={36} /></Link>
        )}
        <div className="flex-1 min-w-0">
          <Link to={href} className="block font-medium text-[16px] leading-[22px] line-clamp-2" title={v.title}>{v.title}</Link>
          {showChannel && <button type="button" onClick={() => nav(`/@${v.channel.handle}`)} className="block text-sm text-fg2 hover:text-fg mt-1 truncate max-w-full text-left">{v.channel.name}</button>}
          <div className="text-sm text-fg2 truncate">
            {live ? <span className="text-live font-medium inline-flex items-center gap-1"><span className="live-dot w-2 h-2 rounded-full bg-live" />{compact(v.viewers)} watching</span>
              : <>{views(v.views)} · {v.was_live ? 'Streamed ' : ''}{timeAgo(v.published_at)}</>}
          </div>
        </div>
        {!live && <CardMenu v={v} onRemove={onRemove} removeLabel={removeLabel} />}
      </div>
    </div>
  );
}

/** Horizontal row card used in Up next, search results, history. */
export function VideoRow({ v, large, active, index, onRemove, removeLabel, playlistId }) {
  const live = v.viewers !== undefined;
  const href = live ? `/live/${v.id}` : `/watch?v=${v.id}${playlistId ? `&list=${playlistId}` : ''}`;
  return (
    <div className={`group flex gap-2 sm:gap-4 min-w-0 ${active ? 'bg-chip rounded-lg' : ''}`}>
      {index !== undefined && <span className="w-6 shrink-0 self-center text-center text-xs text-fg2">{active ? '▶' : index + 1}</span>}
      <Link to={href} className={`shrink-0 ${large ? 'w-[45%] max-w-[360px] min-w-[160px]' : 'w-[168px]'}`}>
        <Thumb v={v} resumeAt={v.resume_at} rounded={large ? 'rounded-xl' : 'rounded-lg'} />
      </Link>
      <div className="flex-1 min-w-0 py-0.5">
        <Link to={href} className={`block font-medium line-clamp-2 ${large ? 'text-lg leading-[26px]' : 'text-sm leading-5'}`} title={v.title}>{v.title}</Link>
        {large ? (
          <>
            <div className="text-xs text-fg2 mt-1">{live ? `${compact(v.viewers)} watching` : `${views(v.views)} · ${timeAgo(v.published_at)}`}</div>
            <Link to={`/@${v.channel.handle}`} className="flex items-center gap-2 my-3 text-xs text-fg2 hover:text-fg"><Avatar src={v.channel.avatar} name={v.channel.name} size={24} />{v.channel.name}</Link>
            {v.description && <p className="text-xs text-fg2 line-clamp-2">{v.description}</p>}
          </>
        ) : (
          <>
            <Link to={`/@${v.channel.handle}`} className="block text-xs text-fg2 hover:text-fg mt-1 truncate">{v.channel.name}</Link>
            <div className="text-xs text-fg2 truncate">{live ? `${compact(v.viewers)} watching` : `${views(v.views)} · ${timeAgo(v.published_at)}`}</div>
          </>
        )}
      </div>
      {!live && <CardMenu v={v} onRemove={onRemove} removeLabel={removeLabel} />}
    </div>
  );
}

export function ShortCard({ v }) {
  return (
    <Link to={`/shorts/${v.id}`} className="group flex flex-col gap-2 min-w-0">
      <div className="relative aspect-[9/16] rounded-xl overflow-hidden bg-chip">
        {v.thumb && <img src={v.thumb} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover group-hover:scale-[1.02] transition-transform" />}
      </div>
      <div className="pr-4">
        <div className="font-medium text-[15px] leading-5 line-clamp-2">{v.title}</div>
        <div className="text-sm text-fg2">{views(v.views)}</div>
      </div>
    </Link>
  );
}

export function CardSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      <div className="aspect-video rounded-xl shimmer" />
      <div className="flex gap-3"><div className="w-9 h-9 rounded-full shimmer" /><div className="flex-1 space-y-2"><div className="h-4 rounded shimmer w-11/12" /><div className="h-4 rounded shimmer w-7/12" /></div></div>
    </div>
  );
}

export const Grid = ({ children, className = '' }) => (
  <div className={`grid gap-x-4 gap-y-10 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 min-[2200px]:grid-cols-5 ${className}`}>{children}</div>
);
