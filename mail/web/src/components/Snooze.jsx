import { useRef, useState } from 'react';
import Icon from './Icons.jsx';
import { IconButton, Modal, Button, useClickOutside } from './ui.jsx';

// Gmail's snooze presets: later today, tomorrow, later this week, this weekend, next week.
function presets() {
  const n = new Date();
  const at = (d, h) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x; };
  const addDays = (k) => { const x = new Date(n); x.setDate(x.getDate() + k); return x; };
  const out = [];
  if (n.getHours() < 17) out.push(['Later today', at(n, 18)]);
  out.push(['Tomorrow', at(addDays(1), 8)]);
  const dow = n.getDay();
  if (dow >= 1 && dow <= 3) out.push(['Later this week', at(addDays(2), 8)]);
  if (dow >= 1 && dow <= 5) out.push(['This weekend', at(addDays(6 - dow), 8)]);
  out.push(['Next week', at(addDays(((8 - dow) % 7) || 7), 8)]);
  return out;
}

const fmt = (d) => d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export default function SnoozeButton({ onSnooze, size = 40, align = 'left' }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState(() => {
    const d = new Date(Date.now() + 864e5); d.setHours(8, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  });
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  const pick = (d) => { setOpen(false); setCustom(false); onSnooze(d.getTime()); };
  return (
    <div className="relative" ref={ref}>
      <IconButton icon="snooze" label="Snooze" size={size} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} />
      {open && (
        <div className={`absolute z-50 mt-1 w-[300px] py-2 rounded-lg bg-menu shadow-[0_2px_6px_2px_rgba(0,0,0,.15),0_1px_2px_rgba(0,0,0,.3)] ${align === 'right' ? 'right-0' : 'left-0'}`} onClick={(e) => e.stopPropagation()}>
          <div className="px-4 py-2 text-sm text-fg2">Snooze until…</div>
          {presets().map(([label, d]) => (
            <button key={label} type="button" onClick={() => pick(d)} className="w-full flex justify-between px-4 h-9 text-sm hover:bg-hover">
              <span>{label}</span><span className="text-fg2">{fmt(d)}</span>
            </button>
          ))}
          <hr className="my-2 border-line" />
          <button type="button" onClick={() => { setOpen(false); setCustom(true); }} className="w-full flex items-center gap-3 px-4 h-9 text-sm hover:bg-hover">
            <Icon name="calendar" size={18} />Pick date &amp; time
          </button>
        </div>
      )}
      <Modal open={custom} onClose={() => setCustom(false)} title="Pick date & time" width={380}
        footer={<><Button variant="text" onClick={() => setCustom(false)}>Cancel</Button><Button variant="text" onClick={() => { const d = new Date(value); if (d.getTime() > Date.now() + 60e3) pick(d); }}>Save</Button></>}>
        <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} className="w-full h-11 px-3 rounded border border-line bg-transparent outline-none focus:border-accent" />
      </Modal>
    </div>
  );
}
