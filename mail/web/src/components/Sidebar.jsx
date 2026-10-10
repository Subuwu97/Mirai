import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import Icon from './Icons.jsx';
import { IconButton, Modal, Button, Menu } from './ui.jsx';
import { useApp } from '../lib/app.jsx';
import { api } from '../lib/api.js';

const MAIN = [
  ['inbox', 'Inbox', 'inbox'],
  ['starred', 'Starred', 'star'],
  ['snoozed', 'Snoozed', 'snooze'],
  ['important', 'Important', 'importantO'],
  ['sent', 'Sent', 'send'],
  ['drafts', 'Drafts', 'draft'],
];
const MORE = [
  ['all', 'All Mail', 'allmail'],
  ['spam', 'Spam', 'spam'],
  ['trash', 'Trash', 'trash'],
];
export const LABEL_COLORS = ['#a8c7fa', '#f28b82', '#fbbc04', '#fff475', '#ccff90', '#a7ffeb', '#cbf0f8', '#aecbfa', '#d7aefb', '#fdcfe8', '#e6c9a8', '#e8eaed'];

function Item({ to, icon, label, count, bold, collapsed, color, onDrop }) {
  const [over, setOver] = useState(false);
  return (
    <NavLink to={to} title={label}
      onDragOver={(e) => { if (onDrop) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); onDrop?.(e); }}
      className={({ isActive }) => `flex items-center h-8 rounded-full text-sm ${collapsed ? 'w-8 justify-center mx-auto' : 'pl-[26px] pr-3 gap-[18px] mr-2'}
        ${isActive ? 'bg-nav font-bold' : over ? 'bg-hover ring-2 ring-accent' : 'hover:bg-hover'} ${bold && !isActive ? 'font-bold' : ''}`}>
      {({ isActive }) => (
        <>
          <Icon name={icon} size={20} filled={isActive && icon === 'star'} style={color ? { color } : undefined} />
          {!collapsed && <span className="flex-1 truncate">{label}</span>}
          {!collapsed && count > 0 && <span className="text-xs font-bold">{count}</span>}
        </>
      )}
    </NavLink>
  );
}

export default function Sidebar({ mobile }) {
  const { counts, labels, refreshLabels, compose, sidebarOpen, setSidebarOpen, setSettingsOpen, act, notify } = useApp();
  const [more, setMore] = useState(false);
  const [editing, setEditing] = useState(null); // {id?, name, color}
  const nav = useNavigate();
  const collapsed = !mobile && !sidebarOpen;

  const saveLabel = async () => {
    try {
      if (editing.id) await api.patch(`/labels/${editing.id}`, { name: editing.name, color: editing.color });
      else await api.post('/labels', { name: editing.name, color: editing.color });
      setEditing(null); refreshLabels();
    } catch (e) { notify(e.message); }
  };
  const dropTo = (action, labelId) => (e) => {
    const ids = JSON.parse(e.dataTransfer.getData('application/x-threads') || '[]');
    const folder = e.dataTransfer.getData('application/x-folder');
    if (ids.length) act({ action, thread_ids: ids, folder, label_id: labelId, message: action === 'label' ? 'Label added.' : action === 'trash' ? 'Conversation moved to Trash.' : 'Conversation moved.' });
  };

  const body = (
    <nav className={`flex flex-col pb-6 ${collapsed ? 'w-[72px]' : 'w-[256px]'}`}>
      <div className={`pt-2 pb-4 ${collapsed ? 'px-2' : 'pl-2'}`}>
        <button type="button" onClick={() => { compose(); if (mobile) setSidebarOpen(false); }}
          className={`flex items-center h-14 rounded-2xl bg-compose brand-grad text-compose-fg font-medium hover:shadow-[0_1px_3px_rgba(0,0,0,.3),0_4px_8px_3px_rgba(0,0,0,.15)] transition-shadow ${collapsed ? 'w-14 justify-center' : 'gap-3 pl-4 pr-6'}`}>
          <Icon name="edit" size={24} />{!collapsed && 'Compose'}
        </button>
      </div>
      {MAIN.map(([k, l, i]) => (
        <Item key={k} to={`/mail/${k}`} icon={i} label={l} collapsed={collapsed}
          count={k === 'inbox' ? counts.inbox : k === 'drafts' ? counts.drafts : 0} bold={k === 'inbox' && counts.inbox > 0}
          onDrop={k === 'inbox' ? dropTo('inbox') : k === 'starred' ? dropTo('star') : undefined} />
      ))}
      {counts.outbox > 0 && <Item to="/mail/sent" icon="outbox" label={`Outbox (${counts.outbox} sending)`} collapsed={collapsed} />}
      {more && MORE.map(([k, l, i]) => (
        <Item key={k} to={`/mail/${k}`} icon={i} label={l} collapsed={collapsed} count={k === 'spam' ? counts.spam : 0} bold={k === 'spam' && counts.spam > 0}
          onDrop={k === 'trash' ? dropTo('trash') : k === 'spam' ? dropTo('spam') : undefined} />
      ))}
      <button type="button" onClick={() => setMore((m) => !m)} className={`flex items-center h-8 rounded-full text-sm hover:bg-hover ${collapsed ? 'w-8 justify-center mx-auto' : 'pl-[26px] gap-[18px] mr-2'}`}>
        <Icon name={more ? 'collapse' : 'expand'} />{!collapsed && (more ? 'Less' : 'More')}
      </button>
      {!collapsed && (
        <div className="flex items-center justify-between pl-4 pr-3 mt-4 h-10">
          <span className="text-base font-medium">Labels</span>
          <IconButton icon="add" label="Create new label" size={32} onClick={() => setEditing({ name: '', color: LABEL_COLORS[0] })} />
        </div>
      )}
      {labels.map((l) => (
        <div key={l.id} className="group relative">
          <Item to={`/label/${l.id}`} icon="labelF" color={l.color} label={l.name} collapsed={collapsed} count={counts.labels?.[l.id] || 0} onDrop={dropTo('label', l.id)} />
          {!collapsed && (
            <Menu align="right" width={200} className="absolute right-3 top-0 hidden group-hover:block" trigger={({ toggle }) => <IconButton icon="more" label="Label options" size={32} iconSize={18} onClick={toggle} />}
              items={[
                { label: 'Edit', icon: 'edit', onClick: () => setEditing({ ...l }) },
                { label: 'Remove label', icon: 'trash', onClick: async () => { if (confirm(`Delete the label "${l.name}"? Conversations keep their other labels.`)) { await api.del(`/labels/${l.id}`); refreshLabels(); nav('/mail/inbox'); } } },
              ]} />
          )}
        </div>
      ))}
      {mobile && (
        <div className="mt-4 border-t border-line pt-2">
          <button type="button" onClick={() => { setSidebarOpen(false); setSettingsOpen(true); }} className="flex items-center gap-[18px] h-8 pl-[26px] w-full text-sm hover:bg-hover rounded-r-full"><Icon name="settings" />Settings</button>
        </div>
      )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit label' : 'New label'} width={420}
        footer={<><Button variant="text" onClick={() => setEditing(null)}>Cancel</Button><Button variant="text" onClick={saveLabel} disabled={!editing?.name?.trim()}>{editing?.id ? 'Save' : 'Create'}</Button></>}>
        <label className="block text-sm text-fg2 mb-1">Please enter a new label name:</label>
        <input autoFocus value={editing?.name || ''} onChange={(e) => setEditing((x) => ({ ...x, name: e.target.value }))} onKeyDown={(e) => e.key === 'Enter' && saveLabel()} maxLength={60}
          className="w-full h-11 px-3 rounded border border-line bg-transparent outline-none focus:border-accent" />
        <div className="flex flex-wrap gap-2 mt-4">{LABEL_COLORS.map((c) => (
          <button key={c} type="button" onClick={() => setEditing((x) => ({ ...x, color: c }))} className={`w-7 h-7 rounded-full ${editing?.color === c ? 'ring-2 ring-offset-2 ring-accent ring-offset-surface' : ''}`} style={{ background: c }} aria-label={`Color ${c}`} />
        ))}</div>
      </Modal>
    </nav>
  );

  if (mobile) {
    if (!sidebarOpen) return null;
    return (
      <div className="fixed inset-0 z-[150] bg-black/40" onClick={() => setSidebarOpen(false)}>
        <aside className="absolute left-0 top-0 bottom-0 bg-bg overflow-y-auto scroll-thin pt-4" onClick={(e) => e.stopPropagation()}>{body}</aside>
      </div>
    );
  }
  return <aside className="shrink-0 overflow-y-auto scroll-thin no-print">{body}</aside>;
}
