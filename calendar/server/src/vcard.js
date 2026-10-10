// vCard (RFC 2426 / 6350) ⇄ JSON for Mirai Contacts. Cards are written as vCard 3.0, which every
// phone and desktop client reads; properties the web app doesn't edit are kept as they were.
import crypto from 'node:crypto';
import { ICAL } from './ical.js';

const lc = (v) => String(v || '').toLowerCase();
const typeOf = (p) => {
  const t = [].concat(p.getParameter('type') || []).flatMap((x) => String(x).split(',')).map(lc).filter((x) => !['internet', 'pref', 'voice'].includes(x));
  return t[0] || 'other';
};

export function parseCard(text) {
  const c = new ICAL.Component(ICAL.parse(String(text)));
  if (c.name !== 'vcard') throw new Error('Not a vCard');
  return c;
}

const str = (v) => (Array.isArray(v) ? v.join(' ') : String(v ?? ''));

export function cardJson(c, obj) {
  const n = c.getFirstProperty('n')?.getFirstValue() || [];
  const [family, given, middle, prefix, suffix] = (Array.isArray(n) ? n : String(n).split(';')).map(str);
  const bday = c.getFirstPropertyValue('bday');
  const photo = c.getFirstProperty('photo');
  let photoUrl = null;
  if (photo) {
    const v = String(photo.getFirstValue() || '');
    if (v.startsWith('data:') || /^https?:/.test(v)) photoUrl = v;
    else if (v) photoUrl = `data:image/${lc(photo.getParameter('type') || 'jpeg').replace('jpg', 'jpeg')};base64,${v}`;
  }
  const adr = c.getAllProperties('adr').map((p) => {
    const v = p.getFirstValue() || [];
    const a = (Array.isArray(v) ? v : String(v).split(';')).map(str);
    return { type: typeOf(p), street: a[2] || '', city: a[3] || '', region: a[4] || '', postcode: a[5] || '', country: a[6] || '' };
  });
  const orgV = c.getFirstPropertyValue('org');
  const cats = c.getAllProperties('categories').flatMap((p) => p.getValues()).map(String).filter(Boolean);
  return {
    id: obj?.id, uid: String(c.getFirstPropertyValue('uid') || obj?.uid || ''), book_id: obj?.coll_id,
    name: String(c.getFirstPropertyValue('fn') || [given, family].filter(Boolean).join(' ') || ''),
    given, family, middle, prefix, suffix,
    nickname: str(c.getFirstPropertyValue('nickname')),
    org: Array.isArray(orgV) ? orgV[0] || '' : str(orgV).split(';')[0], title: str(c.getFirstPropertyValue('title')),
    emails: c.getAllProperties('email').map((p) => ({ type: typeOf(p), value: str(p.getFirstValue()) })),
    phones: c.getAllProperties('tel').map((p) => ({ type: typeOf(p), value: str(p.getFirstValue()).replace(/^tel:/, '') })),
    addresses: adr,
    urls: c.getAllProperties('url').map((p) => str(p.getFirstValue())),
    birthday: bday ? String(bday).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3').slice(0, 10) : '',
    notes: str(c.getFirstPropertyValue('note')),
    labels: cats.filter((x) => x !== 'starred'), starred: cats.includes('starred'),
    photo: photoUrl,
    updated_at: obj?.updated_at,
  };
}

/** Applies web-app fields to a vCard component (new or existing). */
export function applyCard(c, b) {
  const set = (name, v) => { c.removeAllProperties(name); if (v != null && v !== '') c.addPropertyWithValue(name, v); };
  if (!c.hasProperty('version')) c.addPropertyWithValue('version', '3.0');
  if (!c.hasProperty('uid')) c.addPropertyWithValue('uid', crypto.randomUUID());
  const given = String(b.given ?? '').trim(); const family = String(b.family ?? '').trim();
  c.removeAllProperties('n');
  c.addPropertyWithValue('n', [family, given, String(b.middle || ''), String(b.prefix || ''), String(b.suffix || '')]);
  const fn = [b.prefix, given, b.middle, family, b.suffix].map((x) => String(x || '').trim()).filter(Boolean).join(' ')
    || String(b.org || '').trim() || (b.emails || [])[0]?.value || (b.phones || [])[0]?.value || 'Unnamed';
  set('fn', fn.slice(0, 300));
  set('nickname', String(b.nickname || '').slice(0, 200));
  c.removeAllProperties('org'); if (b.org) c.addPropertyWithValue('org', [String(b.org).slice(0, 200)]);
  set('title', String(b.title || '').slice(0, 200));
  set('note', String(b.notes || '').slice(0, 10000));
  c.removeAllProperties('email');
  for (const e of [].concat(b.emails || []).filter((x) => x?.value)) {
    const p = c.addPropertyWithValue('email', String(e.value).trim().slice(0, 200));
    p.setParameter('type', ['INTERNET', String(e.type || 'other').toUpperCase()]);
  }
  c.removeAllProperties('tel');
  for (const t of [].concat(b.phones || []).filter((x) => x?.value)) {
    const p = c.addPropertyWithValue('tel', String(t.value).trim().slice(0, 60));
    p.setParameter('type', String(t.type || 'cell').toUpperCase());
  }
  c.removeAllProperties('adr');
  for (const a of [].concat(b.addresses || []).filter((x) => x && (x.street || x.city || x.country))) {
    const p = c.addPropertyWithValue('adr', ['', '', a.street || '', a.city || '', a.region || '', a.postcode || '', a.country || ''].map((x) => String(x).slice(0, 200)));
    p.setParameter('type', String(a.type || 'home').toUpperCase());
  }
  c.removeAllProperties('url');
  for (const u of [].concat(b.urls || []).filter(Boolean)) c.addPropertyWithValue('url', String(u).slice(0, 500));
  const bd = String(b.birthday || '');
  c.removeAllProperties('bday');
  if (/^\d{4}-\d\d-\d\d$/.test(bd)) c.addPropertyWithValue('bday', ICAL.Time.fromDateString(bd));
  if (b.photo !== undefined) {
    c.removeAllProperties('photo');
    const m = String(b.photo || '').match(/^data:image\/(jpeg|png|webp|gif);base64,(.+)$/);
    if (m && m[2].length < 400_000) {
      const p = c.addPropertyWithValue('photo', m[2]);
      p.setParameter('encoding', 'b');
      p.setParameter('type', m[1].toUpperCase());
    }
  }
  const labels = [...new Set([].concat(b.labels || []).map((x) => String(x).trim()).filter(Boolean)), ...(b.starred ? ['starred'] : [])];
  c.removeAllProperties('categories');
  if (labels.length) { const p = new ICAL.Property('categories', c); p.setValues(labels); c.addProperty(p); }
  set('rev', ICAL.Time.fromJSDate(new Date(), true));
  return c;
}

export function newCard() { return new ICAL.Component(['vcard', [['version', {}, 'text', '3.0']], []]); }
export const serializeCard = (c) => c.toString().replace(/\r?\n/g, '\r\n') + '\r\n';

export function cardIndex(c) {
  const j = cardJson(c);
  return {
    uid: j.uid, component: 'VCARD', summary: j.name,
    search: [j.name, j.nickname, j.org, ...j.emails.map((e) => e.value), ...j.phones.map((p) => p.value.replace(/\D/g, '')), ...j.labels].join(' ').toLowerCase().slice(0, 4000),
  };
}
