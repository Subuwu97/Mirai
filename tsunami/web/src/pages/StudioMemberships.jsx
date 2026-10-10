import { useState } from 'react';
import { Avatar, Button, Field, IconButton, Modal, Spinner } from '../components/ui.jsx';
import Icon from '../components/Icons.jsx';
import { api } from '../lib/api.js';
import { useApp, useFetch } from '../lib/app.jsx';
import { fullDate } from '../lib/format.js';

const COLORS = ['#2ba640', '#4b55c9', '#5468ff', '#b49cff', '#ff7eb6', '#e67e22', '#d4a017', '#e62117'];

function TierDialog({ tier, onClose, onSaved }) {
  const { notify } = useApp();
  const [f, setF] = useState(() => ({ name: tier?.name || '', perks: tier?.perks || '', price: tier?.price || '', color: tier?.color || COLORS[0] }));
  const set = (k) => (x) => setF((s) => ({ ...s, [k]: x }));
  const save = async () => {
    try { onSaved(tier ? await api.patch(`/studio/memberships/tiers/${tier.id}`, f) : await api.post('/studio/memberships/tiers', f)); onClose(); } catch (e) { notify(e.message); }
  };
  return (
    <Modal open onClose={onClose} title={tier ? 'Edit level' : 'New membership level'} width={520}
      footer={<><Button variant="tonal" onClick={onClose}>Cancel</Button><Button variant="accent" disabled={!f.name.trim()} onClick={save}>Save</Button></>}>
      <div className="space-y-4 pt-1">
        <Field label="Level name" value={f.name} onChange={set('name')} max={40} placeholder="e.g. Supporter" />
        <Field label="Perks" multiline rows={4} value={f.perks} onChange={set('perks')} max={1000} placeholder={'Members-only videos\nLoyalty badge in comments and chat'} />
        <Field label="Price shown to viewers (optional)" value={f.price} onChange={set('price')} max={30} placeholder="e.g. $4.99/month" />
        <div>
          <div className="text-xs text-fg2 mb-2">Badge colour</div>
          <div className="flex gap-2">
            {COLORS.map((c) => (
              <button key={c} type="button" onClick={() => set('color')(c)} aria-label={c} className={`w-8 h-8 rounded-full grid place-items-center text-white ${f.color === c ? 'ring-2 ring-offset-2 ring-offset-menu ring-fg' : ''}`} style={{ background: c }}>
                {f.color === c && <Icon name="star" size={16} />}
              </button>
            ))}
          </div>
        </div>
        <p className="text-xs text-fg2">This server doesn't take payments: anyone can join any level for free. The price is only shown as information.</p>
      </div>
    </Modal>
  );
}

/** Studio → Memberships: levels, members, members-only chat. */
export default function Memberships() {
  const { notify, me } = useApp();
  const { data, setData, reload } = useFetch('/studio/memberships');
  const [editing, setEditing] = useState(null); // null | 'new' | tier
  if (!data) return <Spinner />;
  const tierById = Object.fromEntries(data.tiers.map((t) => [t.id, t]));
  const remove = async (t) => {
    if (!confirm(t.members ? `"${t.name}" has members. It will be retired: hidden from new members, but current members keep it.` : `Delete "${t.name}"?`)) return;
    const r = await api.del(`/studio/memberships/tiers/${t.id}`);
    notify(r.retired ? 'Level retired' : 'Level deleted');
    reload();
  };
  const toggleChat = async () => {
    const r = await api.patch('/studio/memberships', { members_chat: !data.members_chat });
    setData((d) => ({ ...d, members_chat: r.members_chat }));
  };
  const active = data.tiers.filter((t) => t.active);
  return (
    <div className="max-w-4xl space-y-8">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-medium">Memberships</h1>
          <p className="text-sm text-fg2 mt-1">Let viewers join {me.channel.name}. Members get a badge in comments and chat, members-only videos and live chat, and the perks you list.</p>
        </div>
        <Button variant="accent" className="shrink-0 whitespace-nowrap" onClick={() => setEditing('new')} disabled={data.tiers.length >= 6}><Icon name="add" size={20} />Add level</Button>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="rounded-xl border border-line p-5"><div className="text-sm text-fg2">Members</div><div className="text-3xl font-medium mt-1">{data.members.length}</div></div>
        <div className="rounded-xl border border-line p-5"><div className="text-sm text-fg2">Active levels</div><div className="text-3xl font-medium mt-1">{active.length}</div></div>
        <div className="rounded-xl border border-line p-5"><div className="text-sm text-fg2">Members-only videos</div><div className="text-3xl font-medium mt-1">{data.members_videos}</div></div>
      </div>

      <section>
        <h2 className="font-medium mb-3">Levels</h2>
        {!data.tiers.length && (
          <div className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-fg2">
            <Icon name="star" size={48} className="mx-auto mb-3 opacity-60" />
            Add a level to turn on the Join button on your channel and videos.
          </div>
        )}
        <div className="space-y-2">
          {data.tiers.map((t) => (
            <div key={t.id} className={`flex items-start gap-4 rounded-xl border border-line p-4 ${t.active ? '' : 'opacity-60'}`}>
              <span className="w-10 h-10 rounded-full grid place-items-center text-white shrink-0" style={{ background: t.color }}><Icon name="star" size={20} /></span>
              <div className="flex-1 min-w-0">
                <div className="font-medium">Level {t.position}: {t.name} {!t.active && <span className="text-xs text-fg2 font-normal">(retired)</span>}</div>
                <div className="text-xs text-fg2">{t.members} member{t.members === 1 ? '' : 's'}{t.price ? ` · ${t.price}` : ''}</div>
                {t.perks && <p className="text-sm text-fg2 whitespace-pre-wrap mt-2">{t.perks}</p>}
              </div>
              {!t.active && <Button variant="text" onClick={async () => { await api.patch(`/studio/memberships/tiers/${t.id}`, { active: true }); reload(); }}>Restore</Button>}
              <IconButton icon="edit" label="Edit" size={36} iconSize={20} onClick={() => setEditing(t)} />
              {t.active && <IconButton icon="trash" label="Delete" size={36} iconSize={20} onClick={() => remove(t)} />}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-line p-5 flex items-center gap-4">
        <Icon name="comment" />
        <div className="flex-1"><div className="font-medium">Members-only live chat</div><div className="text-sm text-fg2">Only members (and you) can send messages in your live streams' chat.</div></div>
        <button type="button" role="switch" aria-checked={data.members_chat} aria-label="Members-only live chat" onClick={toggleChat} className={`w-11 h-6 rounded-full relative transition-colors ${data.members_chat ? 'bg-accent' : 'bg-chip-hover'}`}>
          <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-all ${data.members_chat ? 'left-[22px]' : 'left-0.5'}`} />
        </button>
      </section>

      <section>
        <h2 className="font-medium mb-3">Members</h2>
        {data.members.length ? (
          <div className="rounded-xl border border-line divide-y divide-line">
            {data.members.map((m, i) => (
              <div key={i} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <Avatar src={m.avatar} name={m.name} size={32} />
                <span className="flex-1 min-w-0 truncate">{m.name}{m.handle && <span className="text-fg2"> @{m.handle}</span>}</span>
                <span className="inline-flex items-center gap-1 rounded-full text-white text-xs px-2 h-5" style={{ background: tierById[m.tier_id]?.color }}><Icon name="star" size={12} />{tierById[m.tier_id]?.name}</span>
                <span className="text-xs text-fg2 w-28 text-right">since {fullDate(m.joined_at)}</span>
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-fg2">No members yet.</p>}
      </section>

      {editing && <TierDialog tier={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => reload()} />}
    </div>
  );
}
