import { useEffect, useState } from 'react';
import { Avatar, Button, Modal, Spinner } from './ui.jsx';
import Icon from './Icons.jsx';
import { api } from '../lib/api.js';
import { useApp } from '../lib/app.jsx';

export const Verified = ({ size = 14, className = '' }) => (
  <span title="Verified" className={`inline-grid place-items-center text-fg2 align-middle ${className}`}><Icon name="verified" size={size} /></span>
);

/** "Member · 5 months" chip shown next to names in comments and live chat. */
export function MemberBadge({ m, small }) {
  if (!m) return null;
  const months = m.months < 1 ? 'New member' : `${m.months} month${m.months === 1 ? '' : 's'}`;
  return (
    <span title={`${m.tier} · ${months}`} className={`inline-flex items-center gap-0.5 rounded-full text-white font-medium shrink-0 ${small ? 'text-[10px] px-1.5 h-4' : 'text-[11px] px-2 h-[18px]'}`} style={{ background: m.color }}>
      <Icon name="star" size={small ? 10 : 12} />{small ? '' : m.tier}
    </span>
  );
}

/** Join button + dialog with the channel's levels (YouTube-style memberships, no payment step). */
export function JoinButton({ channel, onChange, className = '' }) {
  const { me, requireLogin, notify } = useApp();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) api.get(`/channels/${channel.id}/memberships`).then(setData).catch(() => setData({ tiers: [] })); }, [open, channel.id]);
  if (!channel.memberships || me.channels?.some((c) => c.id === channel.id)) return null;
  const level = channel.member_level || 0;
  const join = async (tier) => {
    setBusy(true);
    try {
      const r = await api.post(`/channels/${channel.id}/join`, { tier_id: tier.id });
      notify(`Welcome to ${channel.name}'s ${tier.name} membership`);
      onChange?.({ member_level: r.member_level, subscribed: true });
      setOpen(false);
    } catch (e) { notify(e.message); } finally { setBusy(false); }
  };
  const leave = async () => {
    if (!confirm(`End your membership of ${channel.name}? You'll lose members-only perks.`)) return;
    setBusy(true);
    try { await api.del(`/channels/${channel.id}/join`); onChange?.({ member_level: 0 }); notify('Membership ended'); setOpen(false); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" onClick={requireLogin(() => setOpen(true))}
        className={`h-9 px-4 rounded-full text-sm font-medium border border-line hover:bg-hover inline-flex items-center gap-1.5 ${className}`}>
        {level ? <><Icon name="star" size={18} className="text-accent" />Member</> : 'Join'}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={level ? 'Your membership' : `Join ${channel.name}`} width={560}>
        {!data ? <div className="grid place-items-center py-10"><Spinner /></div> : (
          <div className="space-y-3 pb-2">
            <div className="flex items-center gap-3 mb-2">
              <Avatar src={channel.avatar} name={channel.name} size={48} />
              <p className="text-sm text-fg2">Members get a badge next to their name in comments and live chat, members-only videos and any perks listed below.</p>
            </div>
            {data.tiers.map((t) => {
              const mine = data.membership?.tier_id === t.id;
              return (
                <div key={t.id} className={`rounded-xl border p-4 ${mine ? 'border-accent' : 'border-line'}`}>
                  <div className="flex items-center gap-3">
                    <span className="w-8 h-8 rounded-full grid place-items-center text-white" style={{ background: t.color }}><Icon name="star" size={18} /></span>
                    <div className="flex-1 min-w-0">
                      <div className="font-medium">{t.name}</div>
                      {t.price && <div className="text-xs text-fg2">{t.price}</div>}
                    </div>
                    {mine ? <span className="text-sm text-accent font-medium">Your level</span>
                      : <Button variant="accent" disabled={busy} onClick={() => join(t)}>{data.membership ? 'Switch' : 'Join'}</Button>}
                  </div>
                  {t.perks && <p className="text-sm whitespace-pre-wrap mt-3 text-fg2">{t.perks}</p>}
                  {t.position > 1 && <p className="text-xs text-fg2 mt-2">Includes the perks of the levels above.</p>}
                </div>
              );
            })}
            {!data.tiers.length && <p className="text-fg2 text-sm">This channel isn't offering memberships right now.</p>}
            {data.membership && <div className="flex justify-between items-center pt-2"><span className="text-xs text-fg2">Member since {new Date(data.membership.joined_at).toLocaleDateString()}</span><Button variant="text" disabled={busy} onClick={leave}>End membership</Button></div>}
            {data.tiers.some((t) => t.price) && <p className="text-[11px] text-fg2">Prices are set by the creator. This server doesn't take payments, so joining doesn't charge you.</p>}
          </div>
        )}
      </Modal>
    </>
  );
}

/** Report a video to the server admins. */
export function ReportDialog({ open, onClose, videoId }) {
  const { notify } = useApp();
  const [reasons, setReasons] = useState([]);
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  useEffect(() => { if (open && !reasons.length) api.get('/report-reasons').then(setReasons).catch(() => {}); }, [open, reasons.length]);
  const send = async () => {
    try { await api.post(`/videos/${videoId}/report`, { reason, details }); notify('Thanks for reporting. An admin will review it.'); onClose(); setReason(''); setDetails(''); } catch (e) { notify(e.message); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Report video" width={460}
      footer={<><Button variant="tonal" onClick={onClose}>Cancel</Button><Button variant="accent" disabled={!reason} onClick={send}>Report</Button></>}>
      <div className="space-y-1">
        {reasons.map((r) => (
          <label key={r} className="flex items-center gap-3 h-9 text-sm cursor-pointer"><input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} className="w-4 h-4 accent-accent" />{r}</label>
        ))}
      </div>
      <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} rows={3} placeholder="Anything else the admins should know (optional)"
        className="w-full mt-3 rounded-lg border border-line bg-transparent p-3 text-sm outline-none focus:border-accent" />
    </Modal>
  );
}
