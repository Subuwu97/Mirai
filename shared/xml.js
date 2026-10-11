// Minimal namespace-aware XML reader and writer for WebDAV / CalDAV / CardDAV request bodies.
// Node built-ins only (shared by Minami Cloud and Mirai Calendar).

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
  : ENT[e] ?? m));
export const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

/**
 * Parses XML into { ns, name, attrs, children, text }. Element names are resolved to their namespace URI,
 * so <D:prop xmlns:D="DAV:"> and <prop xmlns="DAV:"> both become { ns: 'DAV:', name: 'prop' }.
 * Returns null for an empty or unparseable body.
 */
export function parseXml(src) {
  const s = String(src || '').replace(/^﻿/, '');
  if (!s.trim()) return null;
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const root = { children: [], nsMap: { xml: 'http://www.w3.org/XML/1998/namespace' } };
  const stack = [root];
  let m;
  try {
    while ((m = re.exec(s))) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) { top.text = (top.text || '') + m[1]; continue; }
      if (m[6] !== undefined) { if (stack.length > 1) top.text = (top.text || '') + unescape(m[6]); continue; }
      if (!m[3]) continue;
      if (m[2]) { // closing tag
        if (stack.length > 1) stack.pop();
        continue;
      }
      const attrs = {};
      const nsMap = { ...top.nsMap };
      for (const a of (m[4] || '').matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const v = unescape(a[2] ?? a[3] ?? '');
        if (a[1] === 'xmlns') nsMap[''] = v;
        else if (a[1].startsWith('xmlns:')) nsMap[a[1].slice(6)] = v;
        else attrs[a[1]] = v;
      }
      const [prefix, local] = m[3].includes(':') ? m[3].split(':', 2) : ['', m[3]];
      const el = { ns: nsMap[prefix] ?? '', name: local, attrs, children: [], text: '', nsMap };
      top.children.push(el);
      if (!m[5]) stack.push(el);
    }
  } catch { return null; }
  const strip = (e) => { delete e.nsMap; e.children.forEach(strip); e.text = (e.text || '').trim(); return e; };
  const doc = root.children[0];
  return doc ? strip(doc) : null;
}

export const find = (el, name, ns) => el?.children.find((c) => c.name === name && (!ns || c.ns === ns)) || null;
export const findAll = (el, name, ns) => (el?.children || []).filter((c) => c.name === name && (!ns || c.ns === ns));
/** Depth-first search for the first descendant named `name`. */
export function deep(el, name, ns) {
  if (!el) return null;
  for (const c of el.children) {
    if (c.name === name && (!ns || c.ns === ns)) return c;
    const d = deep(c, name, ns);
    if (d) return d;
  }
  return null;
}

/** Standard prefixes used in responses. */
export const NS = {
  'DAV:': 'd',
  'urn:ietf:params:xml:ns:caldav': 'cal',
  'urn:ietf:params:xml:ns:carddav': 'card',
  'http://calendarserver.org/ns/': 'cs',
  'http://apple.com/ns/ical/': 'ical',
  'http://sabredav.org/ns': 's',
  'urn:schemas-microsoft-com:': 'z',
  'http://owncloud.org/ns': 'oc',
};
const prefixOf = (ns, extra) => NS[ns] || extra.get(ns) || (extra.set(ns, `x${extra.size}`), extra.get(ns));

/**
 * Builds a 207 Multi-Status body.
 * responses: [{ href, props: [{ ns, name, value }] (found), missing: [{ ns, name }], status }]
 * `value` is either a string (escaped), { xml: '...' } (raw, may use the standard prefixes) or null (empty element).
 */
export function multistatus(responses, extraTop = '') {
  const extra = new Map();
  const tag = (p) => `${prefixOf(p.ns, extra)}:${p.name}`;
  const body = responses.map((r) => {
    let inner = `<d:href>${esc(r.href)}</d:href>`;
    if (r.status) inner += `<d:status>HTTP/1.1 ${r.status}</d:status>`;
    if (r.props?.length) {
      inner += `<d:propstat><d:prop>${r.props.map((p) => {
        const t = tag(p);
        if (p.value == null || p.value === '') return `<${t}/>`;
        return `<${t}>${typeof p.value === 'object' ? p.value.xml : esc(p.value)}</${t}>`;
      }).join('')}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>`;
    }
    if (r.missing?.length) {
      inner += `<d:propstat><d:prop>${r.missing.map((p) => `<${tag(p)}/>`).join('')}</d:prop><d:status>HTTP/1.1 ${r.missingStatus || '404 Not Found'}</d:status></d:propstat>`;
    }
    return `<d:response>${inner}</d:response>`;
  }).join('');
  const decl = [...Object.entries(NS), ...extra.entries()].map(([ns, p]) => `xmlns:${p}="${esc(ns)}"`).join(' ');
  return `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus ${decl}>${body}${extraTop}</d:multistatus>`;
}

/** Requested property names from a PROPFIND body; null means allprop. */
export function requestedProps(doc) {
  if (!doc) return null;
  if (deep(doc, 'allprop', 'DAV:')) return null;
  if (deep(doc, 'propname', 'DAV:')) return 'names';
  const prop = deep(doc, 'prop', 'DAV:');
  return prop ? prop.children.map((c) => ({ ns: c.ns, name: c.name })) : null;
}

export const httpDate = (ms) => new Date(ms).toUTCString();
