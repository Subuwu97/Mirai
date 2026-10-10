import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icons.jsx';

const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
function dayLabel(ms) {
  const d = new Date(ms); const n = new Date();
  const y = new Date(n); y.setDate(n.getDate() - 1);
  if (d.toDateString() === n.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== n.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString([], opts);
}
export const duration = (s) => { s = Math.round(s || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** Packs photos into rows that fill the width exactly (Google Photos' justified layout). */
function justify(items, width, target, gap) {
  const rows = [];
  let row = []; let ratioSum = 0;
  for (const it of items) {
    const r = it.w && it.h ? Math.min(3, Math.max(0.4, it.w / it.h)) : 1;
    row.push({ it, r }); ratioSum += r;
    const h = (width - gap * (row.length - 1)) / ratioSum;
    if (h <= target) { rows.push({ cells: row, h }); row = []; ratioSum = 0; }
  }
  if (row.length) rows.push({ cells: row, h: Math.min(target, (width - gap * (row.length - 1)) / ratioSum), last: true });
  return rows;
}

/**
 * items: [{ id, taken_at, w, h, video, duration, favorite, thumb }]
 * group: 'day' | false
 */
export default function PhotoGrid({ items, group = 'day', selected, onSelect, onOpen, empty }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  const anchor = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const target = width < 640 ? 110 : width < 1100 ? 180 : 220;
  const gap = width < 640 ? 2 : 4;

  const groups = useMemo(() => {
    if (!group) return [{ key: 'all', label: null, items }];
    const out = [];
    for (const it of items) {
      const k = dayKey(it.taken_at);
      if (!out.length || out[out.length - 1].key !== k) out.push({ key: k, label: dayLabel(it.taken_at), items: [] });
      out[out.length - 1].items.push(it);
    }
    return out;
  }, [items, group]);

  const selecting = selected && selected.size > 0;
  const toggle = (e, it) => {
    e.stopPropagation();
    const idx = items.indexOf(it);
    if (e.shiftKey && anchor.current != null) {
      const [a, b] = [Math.min(anchor.current, idx), Math.max(anchor.current, idx)];
      onSelect(new Set([...selected, ...items.slice(a, b + 1).map((x) => x.id)]));
    } else {
      const n = new Set(selected);
      n.has(it.id) ? n.delete(it.id) : n.add(it.id);
      onSelect(n);
    }
    anchor.current = idx;
  };
  const toggleGroup = (g) => {
    const all = g.items.every((i) => selected.has(i.id));
    const n = new Set(selected);
    g.items.forEach((i) => (all ? n.delete(i.id) : n.add(i.id)));
    onSelect(n);
  };

  if (!items.length && empty) return <div ref={ref}>{empty}</div>;
  return (
    <div ref={ref} className="select-none">
      {width > 0 && groups.map((g) => (
        <section key={g.key} className="mb-6">
          {g.label && (
            <h2 className="group/h flex items-center gap-2 h-12 text-sm font-medium">
              {onSelect && (
                <button type="button" onClick={() => toggleGroup(g)} aria-label={`Select ${g.label}`}
                  className={`${selecting ? 'opacity-100' : 'opacity-0 group-hover/h:opacity-100'} transition-opacity`}>
                  <Icon name={g.items.every((i) => selected.has(i.id)) ? 'checkCircle' : 'checkCircleO'} size={22} className={g.items.every((i) => selected.has(i.id)) ? 'text-accent' : 'text-fg2'} />
                </button>
              )}
              {g.label}
            </h2>
          )}
          {justify(g.items, width, target, gap).map((row, ri) => (
            <div key={ri} className="flex overflow-hidden" style={{ gap, marginBottom: gap }}>
              {row.cells.map(({ it, r }) => {
                const sel = selected?.has(it.id);
                return (
                  <div key={it.id} className="group relative overflow-hidden bg-chip cursor-pointer shrink-0" style={{ width: row.h * r, height: row.h }}
                    onClick={(e) => (selecting || e.ctrlKey || e.metaKey || e.shiftKey ? onSelect && toggle(e, it) : onOpen(it))}>
                    <img src={it.thumb} alt="" loading="lazy" draggable={false}
                      className={`w-full h-full object-cover transition-transform duration-150 ${sel ? 'scale-[.86] rounded-md' : ''}`} />
                    {!it.ready && <div className="absolute inset-0 bg-black/20 grid place-items-center"><span className="w-5 h-5 border-2 border-white/80 border-t-transparent rounded-full animate-spin" /></div>}
                    <div className={`absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-black/45 to-transparent ${selecting || sel ? 'opacity-0' : 'opacity-0 group-hover:opacity-100'} transition-opacity pointer-events-none`} />
                    {onSelect && (
                      <button type="button" aria-label="Select" onClick={(e) => toggle(e, it)}
                        className={`absolute top-1.5 left-1.5 rounded-full ${sel ? 'opacity-100 bg-surface' : selecting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}>
                        <Icon name={sel ? 'checkCircle' : 'checkCircleO'} size={24} className={sel ? 'text-accent' : 'text-white drop-shadow'} />
                      </button>
                    )}
                    {it.video && <span className="absolute top-1.5 right-2 text-white text-xs font-medium drop-shadow flex items-center gap-1">{duration(it.duration)}<Icon name="play" size={16} /></span>}
                    {it.favorite && <Icon name="heart" filled size={16} className="absolute bottom-1.5 left-1.5 text-white drop-shadow" />}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** Calls onMore when the sentinel scrolls into view (infinite scrolling). */
export function MoreLoader({ onMore, active }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!active || !ref.current) return undefined;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && onMore(), { rootMargin: '1200px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [active, onMore]);
  return <div ref={ref} className="h-8" />;
}
