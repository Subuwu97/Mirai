import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icons.jsx';
import { useApp } from '../lib/app.jsx';

export function Avatar({ src, name = '', size = 36, className = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  if (!src || bad) {
    return (
      <span className={`grid place-items-center rounded-full bg-accent text-white font-medium shrink-0 ${className}`} style={{ width: size, height: size, fontSize: size * 0.45 }}>
        {(name || '?').trim()[0]?.toUpperCase()}
      </span>
    );
  }
  return <img src={src} alt="" onError={() => setBad(true)} className={`rounded-full object-cover shrink-0 bg-chip ${className}`} style={{ width: size, height: size }} />;
}

export function IconButton({ icon, label, onClick, className = '', size = 40, iconSize = 24, filled, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={`grid place-items-center rounded-full hover:bg-hover active:bg-chip-hover transition-colors ${className}`} style={{ width: size, height: size }} {...rest}>
      <Icon name={icon} size={iconSize} filled={filled} />
    </button>
  );
}

export function Pill({ children, onClick, active, className = '', icon, ...rest }) {
  return (
    <button type="button" onClick={onClick}
      className={`inline-flex items-center gap-1.5 h-9 px-4 rounded-full text-sm font-medium whitespace-nowrap transition-colors
        ${active ? 'bg-fg text-bg' : 'bg-chip hover:bg-chip-hover'} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={22} className="-ml-1.5" />}{children}
    </button>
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

/** Dropdown menu anchored to a trigger. items: [{label, icon, onClick, href, divider, checked}] */
export function Menu({ trigger, items, align = 'right', width = 220, className = '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useClickOutside(ref, () => setOpen(false), open);
  return (
    <div className={`relative ${className}`} ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div className={`absolute z-50 mt-1 py-2 rounded-xl bg-menu shadow-[0_4px_32px_rgba(0,0,0,.2)] ${align === 'right' ? 'right-0' : 'left-0'}`} style={{ width }}>
          {items.filter(Boolean).map((it, i) => it.divider
            ? <hr key={i} className="my-2 border-line" />
            : (
              <button key={i} type="button" onClick={() => { setOpen(false); it.onClick?.(); }}
                className={`w-full flex items-center gap-4 px-4 h-9 text-sm text-left hover:bg-hover ${it.danger ? 'text-red-500' : ''}`}>
                {it.icon && <Icon name={it.icon} />}<span className="flex-1 truncate">{it.label}</span>
                {it.checked && <Icon name="check" size={20} />}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function Modal({ open, onClose, title, children, width = 520, footer, className = '' }) {
  useEffect(() => {
    if (!open) return;
    const k = (e) => e.key === 'Escape' && onClose?.();
    document.addEventListener('keydown', k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', k); document.body.style.overflow = prev; };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div data-modal className="fixed inset-0 z-[100] grid place-items-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`bg-menu text-fg rounded-2xl shadow-2xl w-full max-h-[92vh] flex flex-col ${className}`} style={{ maxWidth: width }}>
        {title !== undefined && (
          <div className="flex items-center justify-between pl-6 pr-3 pt-4 pb-2">
            <h2 className="text-xl font-medium">{title}</h2>
            {onClose && <IconButton icon="close" label="Close" onClick={onClose} />}
          </div>
        )}
        <div className="overflow-y-auto scroll-thin px-6 pb-4 flex-1">{children}</div>
        {footer && <div className="flex justify-end gap-2 px-6 py-3 border-t border-line">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Button({ children, variant = 'primary', className = '', ...rest }) {
  const styles = {
    primary: 'bg-fg text-bg hover:opacity-85',
    accent: 'bg-accent text-white hover:brightness-110',
    tonal: 'bg-chip hover:bg-chip-hover',
    text: 'text-accent hover:bg-accent/10',
    outline: 'border border-line text-accent hover:bg-accent/10',
  };
  return (
    <button type="button" className={`inline-flex items-center justify-center gap-2 h-9 px-4 rounded-full text-sm font-medium transition disabled:opacity-40 disabled:pointer-events-none ${styles[variant]} ${className}`} {...rest}>
      {children}
    </button>
  );
}

export function Toast() {
  const { toast, setToast } = useApp();
  if (!toast) return null;
  return (
    <div key={toast.id} className="fixed left-4 bottom-4 z-[120] flex items-center gap-4 rounded-lg bg-[#0f0f0f] dark:bg-[#f1f1f1] text-white dark:text-[#0f0f0f] pl-4 pr-2 py-2.5 text-sm shadow-xl">
      <span>{toast.message}</span>
      {toast.action && <button className="font-medium text-[#3ea6ff] dark:text-[#065fd4] px-2 h-8 rounded-full hover:bg-white/10" onClick={() => { toast.action.onClick(); setToast(null); }}>{toast.action.label}</button>}
    </div>
  );
}

export function Field({ label, value, onChange, multiline, rows = 4, max, placeholder, className = '', ...rest }) {
  const Tag = multiline ? 'textarea' : 'input';
  return (
    <label className={`block rounded-lg border border-line focus-within:border-accent px-3 pt-2 pb-1.5 ${className}`}>
      <span className="block text-xs text-fg2">{label}</span>
      <Tag value={value} onChange={(e) => onChange(e.target.value)} rows={multiline ? rows : undefined} maxLength={max} placeholder={placeholder}
        className="w-full bg-transparent outline-none text-[15px] resize-y py-1" {...rest} />
      {max && <span className="block text-right text-[11px] text-fg2">{String(value || '').length}/{max}</span>}
    </label>
  );
}

export function Select({ label, value, onChange, options, className = '' }) {
  return (
    <label className={`block rounded-lg border border-line focus-within:border-accent px-3 pt-2 pb-1 ${className}`}>
      <span className="block text-xs text-fg2">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full bg-transparent outline-none text-[15px] py-1 [&>option]:bg-menu">
        {options.map((o) => (typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>))}
      </select>
    </label>
  );
}

export const Spinner = ({ size = 32 }) => (
  <svg width={size} height={size} viewBox="0 0 50 50" className="animate-spin text-fg2">
    <circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" strokeWidth="4" strokeDasharray="90 150" strokeLinecap="round" />
  </svg>
);

export function Empty({ icon = 'info', title, children }) {
  return (
    <div className="flex flex-col items-center text-center py-20 px-6 gap-3">
      <Icon name={icon} size={96} className="text-fg2 opacity-60" />
      <h2 className="text-2xl">{title}</h2>
      <div className="text-sm text-fg2 max-w-md">{children}</div>
    </div>
  );
}
