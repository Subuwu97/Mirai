// Pieces of the video player that live outside its main control bar: seek-bar preview frames, the end screen and
// "Up next" countdown, Stats for nerds, the right-click menu, the keyboard shortcuts dialog and caption styles.
import { useEffect, useState } from 'react';
import { Modal } from './ui.jsx';
import Icon from './Icons.jsx';
import { duration as fmt } from '../lib/format.js';

/** One frame of the storyboard sprite sheets (made while processing: frame i is at i × interval seconds). */
export function StoryboardFrame({ sb, t, className = '' }) {
  if (!sb) return null;
  const i = Math.max(0, Math.min(sb.count - 1, Math.floor(t / sb.interval)));
  const per = sb.cols * sb.rows;
  const sheet = String(Math.floor(i / per) + 1).padStart(3, '0');
  const k = i % per;
  return (
    <div className={`bg-black bg-no-repeat ${className}`} data-storyboard-frame={i}
      style={{ width: sb.w, height: sb.h, backgroundImage: `url(${sb.base}sb_${sheet}.jpg?v=${sb.v || 0})`, backgroundPosition: `-${(k % sb.cols) * sb.w}px -${Math.floor(k / sb.cols) * sb.h}px` }} />
  );
}

// ---------------------------------------------------------------- captions
// Captions are drawn by the player (not the browser), so viewers can style them like on YouTube.
export const CC_DEFAULT = { font: 'sans', size: 1, color: '#ffffff', opacity: 1, bg: '#000000', bgOpacity: 0.75, edge: 'none' };
const COLORS = [['#ffffff', 'White'], ['#ffff00', 'Yellow'], ['#00ff00', 'Green'], ['#00ffff', 'Cyan'], ['#0000ff', 'Blue'], ['#ff00ff', 'Magenta'], ['#ff0000', 'Red'], ['#000000', 'Black']];
const OPAC = [[0, '0%'], [0.25, '25%'], [0.5, '50%'], [0.75, '75%'], [1, '100%']];
export const CC_SIZES = [0.5, 0.75, 1, 1.5, 2, 3, 4];
export const CC_OPTIONS = [
  ['font', 'Font family', [['sans', 'Proportional sans-serif'], ['mono', 'Monospaced sans-serif'], ['serif', 'Proportional serif'], ['casual', 'Casual'], ['cursive', 'Cursive'], ['smallcaps', 'Small capitals']]],
  ['size', 'Font size', CC_SIZES.map((x) => [x, `${x * 100}%`])],
  ['color', 'Font color', COLORS],
  ['opacity', 'Font opacity', OPAC.slice(1)],
  ['bg', 'Background color', COLORS],
  ['bgOpacity', 'Background opacity', OPAC],
  ['edge', 'Character edge style', [['none', 'None'], ['shadow', 'Drop shadow'], ['raised', 'Raised'], ['depressed', 'Depressed'], ['outline', 'Outline']]],
];
const FONTS = { sans: 'Roboto, Arial, sans-serif', mono: '"Courier New", Courier, monospace', serif: 'Georgia, "Times New Roman", serif',
  casual: '"Comic Sans MS", "Comic Neue", cursive', cursive: '"Brush Script MT", "Segoe Script", cursive', smallcaps: 'Arial, sans-serif' };
const EDGES = { none: 'none', shadow: '2px 2px 3px rgba(0,0,0,.9)', raised: '1px 1px 0 #222, 2px 2px 0 #222', depressed: '-1px -1px 0 #222, -2px -2px 0 #444',
  outline: '-1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000, 1px 1px 0 #000' };
const rgba = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${a})`;
/** CSS variables for .tsu-cue (index.css). The size follows the player's height, like YouTube's. */
export const cueVars = (s, playerHeight) => ({
  '--cc-font': FONTS[s.font] || FONTS.sans, '--cc-variant': s.font === 'smallcaps' ? 'small-caps' : 'normal',
  '--cc-size': `${Math.max(11, (playerHeight || 360) * 0.042 * s.size).toFixed(1)}px`,
  '--cc-color': rgba(s.color, s.opacity), '--cc-bg': rgba(s.bg, s.bgOpacity), '--cc-edge': EDGES[s.edge] || 'none',
});
export const ccOptionLabel = (key, value) => CC_OPTIONS.find((o) => o[0] === key)?.[2].find((x) => x[0] === value)?.[1] || String(value);

// ---------------------------------------------------------------- end of the video

/** "Up next in 8": the related video that plays next, with Cancel and Play now. */
export function Countdown({ next, seconds, total, onCancel, onPlay }) {
  return (
    <div className="absolute inset-x-0 top-0 bottom-16 grid place-items-center bg-black/75 text-white z-20 p-4" data-countdown>
      <div className="w-full max-w-sm">
        <div className="text-sm text-white/70 mb-2">Up next in <b className="text-white" data-countdown-seconds>{seconds}</b></div>
        <div className="flex gap-3">
          <div className="relative w-40 aspect-video rounded-lg overflow-hidden bg-white/10 shrink-0">
            {next.thumb && <img src={next.thumb} alt="" className="w-full h-full object-cover" />}
            {next.duration > 0 && <span className="absolute right-1 bottom-1 bg-black/80 text-[11px] px-1 rounded">{fmt(next.duration)}</span>}
          </div>
          <div className="min-w-0"><div className="font-medium line-clamp-2">{next.title}</div><div className="text-xs text-white/70 mt-1 truncate">{next.channel?.name}</div></div>
        </div>
        <div className="h-1 rounded bg-white/20 mt-3 overflow-hidden"><div className="h-full bg-white transition-[width] duration-1000 ease-linear" style={{ width: `${((total - seconds) / total) * 100}%` }} /></div>
        <div className="flex gap-2 mt-4">
          <button type="button" onClick={onCancel} className="flex-1 h-9 rounded-full bg-white/15 hover:bg-white/25 text-sm font-medium">Cancel</button>
          <button type="button" onClick={onPlay} className="flex-1 h-9 rounded-full bg-white text-black hover:bg-white/85 text-sm font-medium">Play now</button>
        </div>
      </div>
    </div>
  );
}

/** End screen: up to 4 suggestions and Replay. */
export function EndScreen({ suggestions, onPick, onReplay }) {
  return (
    <div className="absolute inset-x-0 top-0 bottom-16 bg-black/80 text-white z-20 p-3 sm:p-6 flex flex-col" data-end-screen>
      {/* The grid fills the height left above Replay; tiles crop to their cell instead of forcing 16:9. */}
      <div className={`grid grid-cols-2 ${suggestions.length > 2 ? 'grid-rows-2' : 'grid-rows-1'} gap-2 sm:gap-3 flex-1 min-h-0 max-w-3xl w-full mx-auto`}>
        {suggestions.slice(0, 4).map((s) => (
          <button key={s.id} type="button" onClick={() => onPick(s)} className="group relative min-h-0 rounded-lg overflow-hidden bg-white/10 text-left">
            {s.thumb && <img src={s.thumb} alt="" className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform" />}
            <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />
            <span className="absolute left-2 right-2 bottom-1.5"><span className="block text-xs sm:text-sm font-medium line-clamp-2">{s.title}</span><span className="block text-[11px] text-white/70 truncate">{s.channel?.name}</span></span>
            {s.duration > 0 && <span className="absolute right-1.5 top-1.5 bg-black/80 text-[11px] px-1 rounded">{fmt(s.duration)}</span>}
          </button>
        ))}
      </div>
      <button type="button" onClick={onReplay} className="self-center mt-3 flex items-center gap-2 h-9 px-4 rounded-full bg-white/15 hover:bg-white/25 text-sm"><Icon name="refresh" size={18} />Replay</button>
    </div>
  );
}

// ---------------------------------------------------------------- menus and panels

/** The player's right-click menu. A second right-click while it's open gives the browser's own menu. */
export function ContextMenu({ x, y, items, onClose }) {
  useEffect(() => {
    const off = (e) => { if (!e.target.closest?.('[data-player-menu]')) onClose(); };
    const esc = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('pointerdown', off);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc); };
  }, [onClose]);
  return (
    <div data-player-menu className="absolute z-30 w-64 rounded-xl bg-[#1c1c1c]/95 py-2 text-sm text-white shadow-xl" style={{ left: x, top: y }} role="menu">
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" onClick={() => { it.onClick(); onClose(); }} className="w-full flex items-center gap-3 px-4 h-10 hover:bg-white/10 text-left">
          <Icon name={it.icon} size={20} /><span className="flex-1">{it.label}</span>{it.checked !== undefined && <span className="w-5">{it.checked && <Icon name="check" size={18} />}</span>}
        </button>
      ))}
    </div>
  );
}

/** Stats for nerds: get() returns [[label, value], …]; refreshed twice a second. */
export function StatsPanel({ get, onClose }) {
  const [rows, setRows] = useState(get);
  useEffect(() => { const t = setInterval(() => setRows(get()), 500); return () => clearInterval(t); }, [get]);
  return (
    <div className="absolute left-3 top-3 z-30 max-w-[calc(100%-24px)] rounded bg-black/75 text-white text-[11px] leading-[17px] font-mono p-2.5 pr-8" data-stats>
      <button type="button" onClick={onClose} className="absolute right-1 top-1 w-6 h-6 grid place-items-center hover:bg-white/15 rounded" aria-label="Close stats"><Icon name="close" size={14} /></button>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><td className="pr-3 text-right font-bold whitespace-nowrap align-top">{k}</td><td className="break-all">{v}</td></tr>)}</tbody></table>
    </div>
  );
}

const SHORTCUTS = [
  ['Playback', [['k or Space', 'Play / pause'], ['j / l', 'Back / forward 10 seconds'], ['← / →', 'Back / forward 5 seconds'], [', / .', 'Previous / next frame (while paused)'],
    ['0–9', 'Jump to 0%–90% of the video'], ['Home / End', 'Start / end of the video'], ['< / >', 'Slower / faster'], ['Shift+N / Shift+P', 'Next / previous video']]],
  ['Sound', [['↑ / ↓', 'Volume up / down (when the player is selected)'], ['m', 'Mute / unmute']]],
  ['View', [['f', 'Full screen'], ['t', 'Theater mode'], ['i', 'Miniplayer'], ['Esc', 'Leave full screen or close a menu']]],
  ['Captions', [['c', 'Captions on / off'], ['+ / −', 'Bigger / smaller captions']]],
  ['General', [['?', 'Show these shortcuts']]],
];
export function ShortcutsDialog({ open, onClose }) {
  return (
    <Modal open={open} onClose={onClose} title="Keyboard shortcuts" width={560}>
      <div className="space-y-5 pb-2" data-shortcuts>
        {SHORTCUTS.map(([group, list]) => (
          <section key={group}>
            <h3 className="text-sm font-medium text-fg2 mb-1">{group}</h3>
            {list.map(([k, what]) => <div key={k} className="flex justify-between gap-4 py-1.5 border-b border-line text-sm"><span>{what}</span><kbd className="font-mono text-xs bg-chip rounded px-1.5 py-0.5 whitespace-nowrap">{k}</kbd></div>)}
          </section>
        ))}
        <p className="text-xs text-fg2">On phones: double-tap the left or right side to skip 10 seconds (tap again to keep going), tap to show the controls, press and hold for 2× speed, and swipe down to leave full screen.</p>
      </div>
    </Modal>
  );
}
