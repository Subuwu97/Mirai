import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icons.jsx';
import { useApp } from '../lib/app.jsx';
import { avatarColor } from '../lib/format.js';

export function IconButton({ icon, label, onClick, size = 40, iconSize = 20, className = '', filled, active, style, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} style={{ width: size, height: size, ...style }}
      className={`grid place-items-center rounded-full text-fg2 hover:bg-hover active:bg-hover transition-colors disabled:opacity-40 ${active ? 'bg-hover' : ''} ${className}`} {...rest}>
      <Icon name={icon} size={iconSize} filled={filled} />
    </button>
  );
}

export function Avatar({ src, name = '', address = '', size = 32, className = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (src && !bad) return <img src={src} alt="" onError={() => setBad(true)} className={`rounded-full object-cover shrink-0 ${className}`} style={{ width: size, height: size }} />;
  const letter = (name || address || '?').trim()[0]?.toUpperCase() || '?';
  return (
    <span className={`grid place-items-center rounded-full text-white font-medium shrink-0 ${className}`} style={{ width: size, height: size, fontSize: size * 0.45, background: avatarColor(address || name) }}>{letter}</span>
  );
}

export function useClickOutside(ref, onOut, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onOut(); };
    const k = (e) => e.key === 'Escape' && onOut();
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [ref, onOut, active]);
}

/** items: [{label, icon, onClick, divider, checked, disabled, header}] */
export function Menu({ trigger, items, align = 'left', width = 240, up = false, className = '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  return (
    <div className={`relative ${className}`} ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div className={`absolute z-50 py-2 rounded-lg bg-menu shadow-[0_2px_6px_2px_rgba(0,0,0,.15),0_1px_2px_rgba(0,0,0,.3)] ${align === 'right' ? 'right-0' : 'left-0'} ${up ? 'bottom-full mb-1' : 'mt-1'} max-h-[70vh] overflow-y-auto scroll-thin`} style={{ width }}>
          {items.filter(Boolean).map((it, i) => it.divider ? <hr key={i} className="my-2 border-line" />
            : it.header ? <div key={i} className="px-4 py-1 text-xs text-muted">{it.header}</div>
              : (
                <button key={i} type="button" disabled={it.disabled} onClick={() => { setOpen(false); it.onClick?.(); }}
                  className="w-full flex items-center gap-3 px-4 h-9 text-sm text-left hover:bg-hover disabled:opacity-40">
                  {it.icon !== undefined && <span className="w-5">{it.icon && <Icon name={it.icon} size={18} style={it.iconColor ? { color: it.iconColor } : undefined} />}</span>}
                  <span className="flex-1 truncate">{it.label}</span>
                  {it.checked && <Icon name="check" size={18} />}
                  {it.hint && <span className="text-xs text-muted">{it.hint}</span>}
                </button>
              ))}
        </div>
      )}
    </div>
  );
}

export function Modal({ open, onClose, title, children, width = 560, footer }) {
  useEffect(() => {
    if (!open) return;
    const k = (e) => e.key === 'Escape' && onClose?.();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[200] grid place-items-center bg-black/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="bg-surface text-fg rounded-[28px] shadow-2xl w-full max-h-[90vh] flex flex-col" style={{ maxWidth: width }}>
        {title && <h2 className="text-2xl px-6 pt-6 pb-4">{title}</h2>}
        <div className="overflow-y-auto scroll-thin px-6 pb-2 flex-1">{children}</div>
        {footer && <div className="flex justify-end gap-2 px-6 py-5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Button({ children, variant = 'filled', className = '', ...rest }) {
  const v = {
    filled: 'bg-accent text-accent-fg hover:shadow-md hover:brightness-110',
    tonal: 'bg-nav text-fg hover:shadow',
    text: 'text-accent hover:bg-accent/10',
    outline: 'border border-line text-accent hover:bg-accent/10',
    danger: 'bg-danger text-white hover:brightness-110',
  }[variant];
  return <button type="button" className={`inline-flex items-center justify-center gap-2 h-10 px-6 rounded-full text-sm font-medium transition disabled:opacity-40 disabled:pointer-events-none ${v} ${className}`} {...rest}>{children}</button>;
}

export function Checkbox({ checked, indeterminate, onChange, label = 'Select' }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate; }, [indeterminate]);
  return (
    <label className="grid place-items-center w-10 h-10 rounded-full hover:bg-hover cursor-pointer shrink-0" title={label} onClick={(e) => e.stopPropagation()}>
      <input ref={ref} type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} className="w-[18px] h-[18px] accent-[var(--accent)] cursor-pointer" aria-label={label} />
    </label>
  );
}

export function Toast() {
  const { toast, setToast } = useApp();
  if (!toast) return null;
  return (
    <div key={toast.id} className="fixed left-6 bottom-6 z-[300] flex items-center gap-3 rounded bg-[#303030] text-[#f2f2f2] dark:bg-[#e3e3e3] dark:text-[#1f1f1f] pl-6 pr-2 min-h-12 text-sm shadow-lg max-w-[90vw]">
      <span className="py-3">{toast.message}</span>
      {toast.action && <button type="button" className="font-medium text-[#8fd6ff] dark:text-[#4b55c9] px-3 h-9 rounded hover:bg-white/10" onClick={() => { setToast(null); toast.action.onClick(); }}>{toast.action.label}</button>}
      {toast.action2 && <button type="button" className="font-medium text-[#8fd6ff] dark:text-[#4b55c9] px-3 h-9 rounded hover:bg-white/10" onClick={() => { setToast(null); toast.action2.onClick(); }}>{toast.action2.label}</button>}
      <IconButton icon="close" label="Close" size={36} iconSize={18} className="!text-current" onClick={() => setToast(null)} />
    </div>
  );
}

export const Spinner = ({ size = 28 }) => (
  <svg width={size} height={size} viewBox="0 0 50 50" className="animate-spin text-accent"><circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" strokeWidth="5" strokeDasharray="90 150" strokeLinecap="round" /></svg>
);

/** Menu opened at a point (right-click). items as in <Menu>. */
export function ContextMenu({ at, items, onClose }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useClickOutside(ref, onClose, !!at);
  useEffect(() => {
    setPos(null);
    if (!at || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(at.x, window.innerWidth - r.width - 8), y: Math.min(at.y, window.innerHeight - r.height - 8) });
  }, [at]);
  if (!at) return null;
  const p = pos || at;
  return createPortal(
    <div ref={ref} className="fixed z-[250] py-2 rounded-lg bg-menu shadow-[0_2px_6px_2px_rgba(0,0,0,.15),0_1px_2px_rgba(0,0,0,.3)] w-64 max-h-[80vh] overflow-y-auto scroll-thin" style={{ left: Math.max(8, p.x), top: Math.max(8, p.y) }}
      onContextMenu={(e) => e.preventDefault()}>
      {items.filter(Boolean).map((it, i) => it.divider ? <hr key={i} className="my-2 border-line" />
        : (
          <button key={i} type="button" disabled={it.disabled} onClick={() => { onClose(); it.onClick?.(); }}
            className="w-full flex items-center gap-3 px-4 h-9 text-sm text-left hover:bg-hover disabled:opacity-40">
            <span className="w-5">{it.icon && <Icon name={it.icon} size={18} />}</span>
            <span className="flex-1 truncate">{it.label}</span>
            {it.hint && <span className="text-xs text-muted">{it.hint}</span>}
          </button>
        ))}
    </div>,
    document.body,
  );
}

export function TextField({ label, value, onChange, autoFocus, type = 'text', onEnter, placeholder, className = '', selectBase }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!autoFocus || !ref.current) return;
    ref.current.focus();
    // Select the name without its extension, like Drive's rename box.
    const v = ref.current.value;
    const dot = selectBase ? v.lastIndexOf('.') : -1;
    ref.current.setSelectionRange(0, dot > 0 ? dot : v.length);
  }, [autoFocus, selectBase]);
  return (
    <label className={`block ${className}`}>
      {label && <span className="block text-xs text-fg2 mb-1">{label}</span>}
      <input ref={ref} type={type} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onEnter?.()}
        className="w-full h-12 px-4 rounded-lg border border-line bg-transparent outline-none focus:border-accent focus:ring-1 focus:ring-accent text-[15px]" />
    </label>
  );
}

export function Confirm({ open, title, body, confirm = 'OK', danger, onConfirm, onClose }) {
  return (
    <Modal open={open} onClose={onClose} title={title} width={460}
      footer={<><Button variant="text" onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'filled'} onClick={() => { onClose(); onConfirm(); }}>{confirm}</Button></>}>
      <p className="text-sm text-fg2">{body}</p>
    </Modal>
  );
}
