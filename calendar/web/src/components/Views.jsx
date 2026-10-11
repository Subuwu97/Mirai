import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../lib/app.jsx';
import { api } from '../lib/api.js';
import { DAY, addDays, dayKey, eventSpan, isLong, isToday, sameDay, startOfDay, startOfWeek, time, weekdayShort, startOfMonth } from '../lib/dates.js';
import Icon from './Icons.jsx';

const HOUR = 48; // px per hour in the time grid
const SNAP = 15 * 60e3;

/** Event chip colours: solid for accepted, outlined for not-yet-answered, struck for declined. */
function chipStyle(e, color) {
  if (e.my_status === 'declined') return { background: 'transparent', color, textDecoration: 'line-through', border: `1px solid ${color}` };
  if (e.my_status === 'needs-action') return { background: 'var(--surface)', color, border: `1px dashed ${color}` };
  return { background: color, color: '#fff' };
}

/** Puts overlapping timed events side by side. */
function layoutDay(list) {
  const items = [...list].sort((a, b) => a.start - b.start || b.end - a.end);
  const out = []; let cluster = []; let clusterEnd = -1;
  const flush = () => {
    const cols = [];
    for (const e of cluster) {
      let c = cols.findIndex((end) => end <= e.start);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = Math.max(e.end, e.start + 20 * 60e3);
      out.push({ e, col: c });
    }
    for (const o of out.slice(-cluster.length)) o.cols = cols.length;
    cluster = []; clusterEnd = -1;
  };
  for (const e of items) {
    if (cluster.length && e.start >= clusterEnd) flush();
    cluster.push(e); clusterEnd = Math.max(clusterEnd, e.end);
  }
  if (cluster.length) flush();
  return out;
}

/** Lanes for multi-day bars across a row of `days`. */
function lanes(list, days) {
  const first = days[0]; const n = days.length;
  const bars = list.map((e) => {
    const [s, eDay] = eventSpan(e);
    const a = Math.max(0, Math.round((startOfDay(s) - first) / DAY));
    const b = Math.min(n, Math.round((startOfDay(eDay) - first) / DAY));
    return { e, a, b, contL: s < first, contR: eDay > addDays(first, n) };
  }).filter((x) => x.b > x.a).sort((x, y) => x.a - y.a || (y.b - y.a) - (x.b - x.a));
  const rows = [];
  for (const bar of bars) {
    let r = rows.findIndex((row) => row.every((o) => o.b <= bar.a || o.a >= bar.b));
    if (r < 0) { r = rows.length; rows.push([]); }
    rows[r].push(bar); bar.row = r;
  }
  return { bars, count: rows.length };
}

// ---------------------------------------------------------------- day / 4 days / week

export function TimeGrid({ days }) {
  const { events, colorOf, setPopover, refresh, notify, setDialog, setDate, setView } = useApp();
  const scroller = useRef(null);
  const [now, setNow] = useState(Date.now());
  const [drag, setDrag] = useState(null); // { kind: 'new'|'move'|'resize', ... }
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60e3); return () => clearInterval(t); }, []);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = Math.max(0, (new Date().getHours() - 1.5) * HOUR);
  }, []);

  const long = events.filter(isLong);
  const timed = events.filter((e) => !isLong(e));
  const { bars, count } = useMemo(() => lanes(long, days), [long, days]);
  const [allDayOpen, setAllDayOpen] = useState(false);
  const shownRows = allDayOpen ? count : Math.min(count, 3);

  const colRefs = useRef([]);
  const msAt = (dayIdx, clientY) => {
    const rect = colRefs.current[dayIdx].getBoundingClientRect();
    const y = Math.max(0, Math.min(24 * HOUR, clientY - rect.top));
    const ms = days[dayIdx].getTime() + (y / HOUR) * 3600e3;
    return Math.round(ms / SNAP) * SNAP;
  };
  const dayAt = (clientX) => colRefs.current.findIndex((c) => { const r = c?.getBoundingClientRect(); return r && clientX >= r.left && clientX < r.right; });

  const onDown = (e, dayIdx) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const t = msAt(dayIdx, e.clientY);
    const start = Math.floor(t / (30 * 60e3)) * 30 * 60e3;
    setDrag({ kind: 'new', start, end: start + 3600e3, anchor: start, day: dayIdx, moved: false });
  };
  const onEventDown = (ev, e, mode) => {
    if (e.button !== 0 || ev.readonly) return;
    e.stopPropagation();
    setDrag({ kind: mode, ev, start: ev.start, end: ev.end, grab: msAt(dayAt(e.clientX), e.clientY) - ev.start, moved: false, x: e.clientX, y: e.clientY });
  };
  useEffect(() => {
    if (!drag) return undefined;
    const move = (e) => {
      const di = dayAt(e.clientX);
      if (di < 0) return;
      const t = msAt(di, e.clientY);
      setDrag((d) => {
        if (!d) return d;
        const moved = d.moved || Math.abs(e.clientY - (d.y ?? e.clientY)) > 4 || Math.abs(e.clientX - (d.x ?? e.clientX)) > 4 || d.kind === 'new';
        if (d.kind === 'new') return { ...d, moved: true, start: Math.min(d.anchor, t), end: Math.max(d.anchor + SNAP, t + (t > d.anchor ? 0 : SNAP)) };
        if (d.kind === 'move') { const s = t - Math.round(d.grab / SNAP) * SNAP; return { ...d, moved, start: s, end: s + (d.ev.end - d.ev.start) }; }
        return { ...d, moved, end: Math.max(d.start + SNAP, t) };
      });
    };
    const up = (e) => {
      setDrag(null);
      const d = drag;
      if (d.kind === 'new') {
        const rect = { left: e.clientX, top: e.clientY, width: 0, height: 0 };
        setPopover({ draft: { start: d.start, end: d.end, all_day: false }, rect });
        return;
      }
      if (!d.moved) { setPopover({ event: d.ev, rect: e.target.getBoundingClientRect?.() || { left: e.clientX, top: e.clientY } }); return; }
      if (d.start === d.ev.start && d.end === d.ev.end) return;
      const save = (scope) => api.patch(`/events/${d.ev.id}`, { start: d.start, end: d.end, all_day: false, scope, recurrence_id: d.ev.recurrence_id, occurrence_start: d.ev.start })
        .then(() => { refresh(); notify('Event saved'); }).catch((err) => notify(err.message));
      if (d.ev.recurring) setDialog({ type: 'scope', title: 'Change recurring event', onPick: save });
      else save('all');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up, { once: true });
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [drag]); // eslint-disable-line react-hooks/exhaustive-deps

  const cols = `56px repeat(${days.length}, minmax(0, 1fr))`;
  return (
    <div className="h-full flex flex-col select-none">
      {/* day headers */}
      <div className="grid border-b border-line shrink-0 pr-[10px]" style={{ gridTemplateColumns: cols }}>
        <div className="text-[10px] text-muted self-end pb-1 pl-1">{Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').pop().replace('_', ' ')}</div>
        {days.map((d) => (
          <div key={d} className="flex flex-col items-center pt-2 pb-1">
            <span className={`text-[11px] font-medium ${isToday(d) ? 'text-accent' : 'text-fg2'}`}>{weekdayShort(d)}</span>
            <button type="button" onClick={() => { setDate(d); setView('day'); }} className={`w-11 h-11 rounded-full text-[24px] grid place-items-center ${isToday(d) ? 'bg-accent text-accent-fg' : 'hover:bg-hover'}`}>{d.getDate()}</button>
          </div>
        ))}
      </div>
      {/* all-day row */}
      {count > 0 && (
        <div className="grid border-b border-line shrink-0 pr-[10px] relative" style={{ gridTemplateColumns: cols, height: shownRows * 24 + 6 + (count > 3 && !allDayOpen ? 18 : 0) }}>
          <button type="button" className="text-[10px] text-muted text-left pl-1" onClick={() => setAllDayOpen((o) => !o)}>{count > 3 ? (allDayOpen ? 'less' : `+${count - 3}`) : ''}</button>
          <div className="relative" style={{ gridColumn: `2 / span ${days.length}` }}>
            {bars.filter((b) => b.row < shownRows).map(({ e, a, b, row, contL, contR }) => (
              <button type="button" key={`${e.id}${e.start}`} onClick={(ev) => setPopover({ event: e, rect: ev.currentTarget.getBoundingClientRect() })}
                className={`absolute h-[22px] px-2 text-left text-xs font-medium truncate ${contL ? 'rounded-l-none' : 'rounded-l'} ${contR ? 'rounded-r-none' : 'rounded-r'}`}
                style={{ left: `calc(${(a / days.length) * 100}% + 2px)`, width: `calc(${((b - a) / days.length) * 100}% - 4px)`, top: row * 24 + 3, ...chipStyle(e, colorOf(e)) }}>
                {!e.all_day && <span className="opacity-90 mr-1">{time(e.start)}</span>}{e.title || '(No title)'}
              </button>
            ))}
          </div>
        </div>
      )}
      {/* hours */}
      <div ref={scroller} className="flex-1 overflow-y-auto scroll-thin relative">
        <div className="grid relative" style={{ gridTemplateColumns: cols, height: 24 * HOUR }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => (
              <span key={h} className="absolute right-2 -translate-y-1/2 text-[10px] text-muted" style={{ top: (h + 1) * HOUR }}>
                {new Date(2000, 0, 1, h + 1).toLocaleTimeString([], { hour: 'numeric' })}
              </span>
            ))}
          </div>
          {days.map((d, di) => {
            const mine = layoutDay(timed.filter((e) => { const [s, x] = eventSpan(e); return s <= d && x > d; })
              .map((e) => ({ ...e, start: Math.max(e.start, d.getTime()), end: Math.min(e.end, d.getTime() + DAY), _orig: e })));
            return (
              <div key={d} ref={(el) => { colRefs.current[di] = el; }} className="relative border-l border-line"
                style={{ backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR - 1}px, var(--line) ${HOUR - 1}px, var(--line) ${HOUR}px)` }}
                onPointerDown={(e) => onDown(e, di)}>
                {mine.map(({ e, col, cols: n }) => {
                  const o = e._orig;
                  const dragging = drag && drag.ev && drag.ev.id === o.id && drag.ev.start === o.start && drag.moved;
                  const top = ((e.start - d.getTime()) / 3600e3) * HOUR;
                  const h = Math.max(18, ((e.end - e.start) / 3600e3) * HOUR - 2);
                  return (
                    <div key={`${o.id}${o.start}`} onPointerDown={(ev) => onEventDown(o, ev, 'move')}
                      className={`absolute rounded-md px-1.5 py-0.5 text-xs leading-tight overflow-hidden cursor-pointer border border-surface ${dragging ? 'opacity-40' : 'hover:shadow-md'}`}
                      style={{ top, height: h, left: `calc(${(col / n) * 100}% + 1px)`, width: `calc(${(1 / n) * 100}% - ${col === n - 1 ? 8 : 2}px)`, ...chipStyle(o, colorOf(o)) }}>
                      <div className="font-medium truncate">{o.title || '(No title)'}</div>
                      {h > 30 && <div className="opacity-90 truncate">{time(o.start)} – {time(o.end)}{o.location ? `, ${o.location}` : ''}</div>}
                      {!o.readonly && <div onPointerDown={(ev) => onEventDown(o, ev, 'resize')} className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize" />}
                    </div>
                  );
                })}
                {drag && drag.moved && (drag.kind === 'new' ? drag.day === di : true) && (() => {
                  const s = Math.max(drag.start, d.getTime()); const e = Math.min(drag.end, d.getTime() + DAY);
                  if (e <= s) return null;
                  const color = drag.ev ? colorOf(drag.ev) : 'var(--accent)';
                  return <div className="absolute left-0.5 right-2 rounded-md px-1.5 py-0.5 text-xs text-white shadow-lg pointer-events-none z-10" style={{ top: ((s - d.getTime()) / 3600e3) * HOUR, height: Math.max(18, ((e - s) / 3600e3) * HOUR - 2), background: color }}>
                    <div className="font-medium truncate">{drag.ev?.title || '(No title)'}</div><div>{time(drag.start)} – {time(drag.end)}</div></div>;
                })()}
                {isToday(d) && <div className="absolute left-0 right-0 border-t-2 border-[#ea4335] z-20 pointer-events-none" style={{ top: ((now - d.getTime()) / 3600e3) * HOUR }}><span className="absolute -left-1.5 -top-[7px] w-3 h-3 rounded-full bg-[#ea4335]" /></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- month

export function MonthView({ start }) {
  const { events, colorOf, setPopover, date, setDate, setView } = useApp();
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)));
  const month = startOfMonth(date).getMonth();
  const ref = useRef(null);
  const [cellH, setCellH] = useState(120);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const ro = new ResizeObserver(() => setCellH(el.clientHeight / 6)); ro.observe(el); return () => ro.disconnect();
  }, []);
  const maxRows = Math.max(1, Math.floor((cellH - 28) / 22));
  return (
    <div className="h-full flex flex-col">
      <div className="grid grid-cols-7 border-b border-line">{weeks[0].map((d) => <div key={d} className="text-center text-[11px] font-medium text-fg2 py-1.5">{weekdayShort(d)}</div>)}</div>
      <div ref={ref} className="flex-1 grid grid-rows-6 min-h-0">
        {weeks.map((days, wi) => {
          const { bars } = lanes(events, days);
          return (
            <div key={wi} className="grid grid-cols-7 relative border-b border-line min-h-0">
              {days.map((d, di) => {
                const n = bars.filter((b) => b.a <= di && b.b > di).length;
                const hiddenN = bars.filter((b) => b.a <= di && b.b > di && b.row >= maxRows - (n > maxRows ? 1 : 0)).length;
                return (
                  <div key={d} className={`border-l border-line first:border-l-0 relative ${d.getMonth() !== month ? 'bg-bg/40' : ''}`}>
                    <button type="button" onClick={() => { setDate(d); setView('day'); }} className={`mx-auto mt-1 block w-6 h-6 rounded-full text-xs font-medium ${isToday(d) ? 'bg-accent text-accent-fg' : d.getMonth() !== month ? 'text-muted hover:bg-hover' : 'hover:bg-hover'}`}>
                      {d.getDate() === 1 ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) : d.getDate()}
                    </button>
                    {hiddenN > 0 && <button type="button" onClick={() => { setDate(d); setView('day'); }} className="absolute left-1 right-1 text-left text-xs font-medium px-2 rounded hover:bg-hover" style={{ top: 28 + (maxRows - 1) * 22 }}>{hiddenN} more</button>}
                  </div>
                );
              })}
              {bars.filter((b) => b.row < maxRows - (bars.some((x) => x.row >= maxRows) ? 1 : 0)).map(({ e, a, b, row }) => {
                const long = isLong(e);
                const color = colorOf(e);
                return (
                  <button type="button" key={`${e.id}${e.start}`} onClick={(ev) => setPopover({ event: e, rect: ev.currentTarget.getBoundingClientRect() })}
                    className="absolute h-5 rounded px-1.5 text-left text-xs truncate flex items-center gap-1 hover:brightness-95"
                    style={{ top: 28 + row * 22, left: `calc(${(a / 7) * 100}% + 3px)`, width: `calc(${((b - a) / 7) * 100}% - 6px)`, ...(long ? chipStyle(e, color) : {}) }}>
                    {!long && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />}
                    {!long && <span className="text-fg2 shrink-0">{time(e.start)}</span>}
                    <span className={`truncate ${long ? 'font-medium' : ''}`}>{e.title || '(No title)'}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- schedule

export function ScheduleView({ start }) {
  const { events, colorOf, setPopover } = useApp();
  const byDay = useMemo(() => {
    const m = new Map();
    for (const e of events) {
      const [s, x] = eventSpan(e);
      for (let d = new Date(Math.max(s, start)); d < x && d < addDays(start, 60); d = addDays(d, 1)) {
        const k = dayKey(d); if (!m.has(k)) m.set(k, { d: new Date(d), list: [] }); m.get(k).list.push(e);
      }
    }
    return [...m.values()].sort((a, b) => a.d - b.d);
  }, [events, start]);
  if (!byDay.length) return <div className="h-full grid place-items-center text-fg2 text-center p-6"><div><Icon name="schedule" size={48} className="mx-auto mb-3 text-accent" />Nothing planned for the next 60 days.</div></div>;
  return (
    <div className="h-full overflow-y-auto scroll-thin px-2 sm:px-4 py-2">
      {byDay.map(({ d, list }) => (
        <div key={dayKey(d)} className="flex gap-2 sm:gap-6 py-2 border-b border-line">
          <div className="w-24 sm:w-32 shrink-0 flex items-start gap-2 pt-1">
            <span className={`w-8 h-8 rounded-full grid place-items-center text-lg ${isToday(d) ? 'bg-accent text-accent-fg' : ''}`}>{d.getDate()}</span>
            <span className="text-[11px] text-fg2 font-medium mt-2">{d.toLocaleDateString([], { month: 'short' }).toUpperCase()}, {weekdayShort(d)}</span>
          </div>
          <div className="flex-1 min-w-0">
            {list.sort((a, b) => (isLong(b) - isLong(a)) || a.start - b.start).map((e) => (
              <button type="button" key={`${e.id}${e.start}`} onClick={(ev) => setPopover({ event: e, rect: ev.currentTarget.getBoundingClientRect() })}
                className="w-full flex items-center gap-3 sm:gap-6 py-1.5 px-2 rounded-lg hover:bg-hover text-left text-sm">
                <span className="w-3 h-3 rounded-full shrink-0" style={{ background: colorOf(e) }} />
                <span className="w-28 sm:w-36 shrink-0 text-fg2">{isLong(e) ? 'All day' : `${time(e.start)} – ${time(e.end)}`}</span>
                <span className={`flex-1 truncate ${e.status === 'cancelled' ? 'line-through' : ''}`}>{e.title || '(No title)'}{e.location && <span className="text-fg2"> · {e.location}</span>}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function weekDays(view, date, weekStart) {
  if (view === 'day') return [startOfDay(date)];
  if (view === '4day') return Array.from({ length: 4 }, (_, i) => addDays(startOfDay(date), i));
  const s = startOfWeek(date, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}
export { sameDay };
