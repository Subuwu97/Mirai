// Minimal RFC 5322 / MIME structure parser for IMAP: BODYSTRUCTURE, ENVELOPE and BODY[section] fetches.
// Works on raw bytes and keeps exact offsets, so section fetches return the original octets.
import addressparser from 'nodemailer/lib/addressparser/index.js';

function findHeaderEnd(buf, start, end) {
  for (let i = start; i < end; i++) {
    if (buf[i] === 0x0a) {
      if (buf[i + 1] === 0x0a) return { headerEnd: i + 2, bodyStart: i + 2 };
      if (buf[i + 1] === 0x0d && buf[i + 2] === 0x0a) return { headerEnd: i + 3, bodyStart: i + 3 };
    }
  }
  if (start === end) return { headerEnd: start, bodyStart: start };
  return { headerEnd: end, bodyStart: end };
}

export function parseHeaderBlock(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (!line) continue;
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1].raw += '\r\n' + line;
    else out.push({ raw: line });
  }
  return out.map((h) => {
    const i = h.raw.indexOf(':');
    return { key: (i > 0 ? h.raw.slice(0, i) : h.raw).trim().toLowerCase(), raw: h.raw, value: i > 0 ? h.raw.slice(i + 1).replace(/\r\n[ \t]/g, ' ').trim() : '' };
  });
}

/** Parses `type/subtype; a=b; c="d"` style values. */
export function parseStructured(value = '') {
  const parts = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' && value[i - 1] !== '\\') quoted = !quoted;
    if (c === ';' && !quoted) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const params = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    let k = p.slice(0, i).trim().toLowerCase();
    let v = p.slice(i + 1).trim().replace(/^"(.*)"$/s, '$1').replace(/\\(.)/g, '$1');
    // RFC 2231 continuations/encodings: keep it simple and readable
    if (k.endsWith('*')) { k = k.replace(/\*$/, ''); const m = v.match(/^([^']*)'[^']*'(.*)$/); if (m) { try { v = decodeURIComponent(m[2]); } catch { v = m[2]; } } }
    if (/\*\d+\*?$/.test(k)) { const base = k.replace(/\*\d+\*?$/, ''); params[base] = (params[base] || '') + v; continue; }
    params[k] = v;
  }
  return { value: parts[0].trim().toLowerCase(), params };
}

export function parseNode(buf, start = 0, end = buf.length, defaultType = 'text/plain') {
  const { headerEnd, bodyStart } = findHeaderEnd(buf, start, end);
  const headers = parseHeaderBlock(buf.toString('latin1', start, headerEnd));
  const get = (k) => headers.find((h) => h.key === k)?.value;
  const ct = parseStructured(get('content-type') || defaultType);
  let [type, subtype] = ct.value.split('/');
  if (!subtype) { type = 'text'; subtype = 'plain'; }
  const node = {
    start, headerEnd, bodyStart, end, headers,
    type, subtype, params: ct.params,
    encoding: (get('content-transfer-encoding') || '7bit').toLowerCase(),
    id: get('content-id') || null, description: get('content-description') || null,
    disposition: get('content-disposition') ? parseStructured(get('content-disposition')) : null,
    language: get('content-language') || null, location: get('content-location') || null, md5: get('content-md5') || null,
    children: [], message: null,
  };
  if (type === 'multipart' && ct.params.boundary) {
    const b = Buffer.from('--' + ct.params.boundary, 'latin1');
    const positions = [];
    let i = bodyStart;
    while (i < end) {
      const j = buf.indexOf(b, i);
      if (j < 0 || j >= end) break;
      if (j === bodyStart || buf[j - 1] === 0x0a) positions.push(j);
      i = j + b.length;
    }
    for (let k = 0; k < positions.length; k++) {
      const p = positions[k];
      if (buf[p + b.length] === 0x2d && buf[p + b.length + 1] === 0x2d) break; // closing delimiter
      let s = buf.indexOf(0x0a, p);
      if (s < 0) break;
      s += 1;
      let e = k + 1 < positions.length ? positions[k + 1] : end;
      if (buf[e - 1] === 0x0a) e -= 1;
      if (buf[e - 1] === 0x0d) e -= 1;
      if (e < s) e = s;
      node.children.push(parseNode(buf, s, e, subtype === 'digest' ? 'message/rfc822' : 'text/plain'));
    }
    node.lastChildEnd = node.children.length ? node.children[node.children.length - 1].end : bodyStart;
  } else if (type === 'message' && subtype === 'rfc822') {
    node.message = parseNode(buf, bodyStart, end);
  }
  return node;
}

// ---------------------------------------------------------------- IMAP encoding helpers

export function istring(v) {
  if (v === null || v === undefined) return 'NIL';
  const s = Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8');
  if (s.length < 256 && !/[\r\n"\\\x00\x80-\xff]/.test(s.toString('latin1'))) return `"${s.toString('latin1')}"`;
  return { literal: s };
}

/** Serializes a nested structure (arrays = parenthesized lists) into Buffers, literals included. */
export function serialize(v) {
  if (v && v.literal) return Buffer.concat([Buffer.from(`{${v.literal.length}}\r\n`), v.literal]);
  if (Buffer.isBuffer(v)) return v;
  if (Array.isArray(v)) {
    const parts = [Buffer.from('(')];
    v.forEach((x, i) => { if (i) parts.push(Buffer.from(' ')); parts.push(serialize(x)); });
    parts.push(Buffer.from(')'));
    return Buffer.concat(parts);
  }
  if (v === null || v === undefined) return Buffer.from('NIL');
  return Buffer.from(String(v));
}

const q = (v) => istring(v);
const paramList = (params) => {
  const entries = Object.entries(params || {});
  return entries.length ? entries.flatMap(([k, v]) => [q(k.toUpperCase()), q(v)]) : null;
};

function addressList(value) {
  if (!value) return null;
  const list = addressparser(value).flatMap((a) => (a.group ? a.group : [a])).filter((a) => a.address || a.name);
  if (!list.length) return null;
  return list.map((a) => {
    const [mailbox, host] = String(a.address || '').split('@');
    return [q(a.name || null), 'NIL', q(mailbox || null), q(host || null)];
  });
}

export function envelope(node) {
  const get = (k) => node.headers.find((h) => h.key === k)?.value ?? null;
  const from = addressList(get('from'));
  return [
    q(get('date')), q(get('subject')), from, addressList(get('sender')) || from, addressList(get('reply-to')) || from,
    addressList(get('to')), addressList(get('cc')), addressList(get('bcc')), q(get('in-reply-to')), q(get('message-id')),
  ];
}

function countLines(buf, s, e) {
  let n = 0;
  for (let i = s; i < e; i++) if (buf[i] === 0x0a) n++;
  return n;
}

/** BODYSTRUCTURE (extended=true) or BODY (extended=false) in IMAP wire format, as a Buffer. */
export function bodystructure(buf, node, extended = true) {
  const join = (items) => Buffer.concat(items.flatMap((x, i) => (i ? [Buffer.from(' '), serialize(x)] : [serialize(x)])));
  if (node.type === 'multipart' && node.children.length) {
    const kids = Buffer.concat(node.children.map((c) => bodystructure(buf, c, extended)));
    const rest = [q(node.subtype.toUpperCase())];
    if (extended) rest.push(paramList(node.params), node.disposition ? [q(node.disposition.value.toUpperCase()), paramList(node.disposition.params)] : null, q(node.language), q(node.location));
    return Buffer.concat([Buffer.from('('), kids, Buffer.from(' '), join(rest), Buffer.from(')')]);
  }
  const t = node.type === 'multipart' ? 'text' : node.type;
  const st = node.type === 'multipart' ? 'plain' : node.subtype;
  const size = node.end - node.bodyStart;
  const items = [q(t.toUpperCase()), q(st.toUpperCase()), node.type === 'multipart' ? null : paramList(node.params), q(node.id), q(node.description), q(node.encoding.toUpperCase()), size];
  if (t === 'message' && st === 'rfc822' && node.message) {
    items.push(envelope(node.message), bodystructure(buf, node.message, extended), countLines(buf, node.bodyStart, node.end));
  } else if (t === 'text') {
    items.push(countLines(buf, node.bodyStart, node.end));
  }
  if (extended) items.push(q(node.md5), node.disposition ? [q(node.disposition.value.toUpperCase()), paramList(node.disposition.params)] : null, q(node.language), q(node.location));
  return Buffer.concat([Buffer.from('('), join(items), Buffer.from(')')]);
}

// ---------------------------------------------------------------- BODY[section]

function resolvePart(root, nums) {
  let node = root;
  for (let i = 0; i < nums.length; i++) {
    const n = nums[i];
    if (node.type === 'message' && node.subtype === 'rfc822' && node.message) node = node.message;
    if (node.type === 'multipart') {
      node = node.children[n - 1];
      if (!node) return null;
    } else if (n !== 1) return null;
  }
  return node;
}

/** Returns the bytes for a BODY[section] spec like "", "HEADER", "1.2", "1.MIME", "2.HEADER.FIELDS (FROM TO)". */
export function sectionBytes(buf, root, section) {
  const m = String(section || '').match(/^((?:\d+\.)*\d+)?\.?(HEADER\.FIELDS\.NOT|HEADER\.FIELDS|HEADER|TEXT|MIME)?\s*(?:\((.*)\))?$/i);
  if (!m) return Buffer.alloc(0);
  const nums = m[1] ? m[1].split('.').map(Number) : [];
  const spec = (m[2] || '').toUpperCase();
  const fields = (m[3] || '').split(/\s+/).filter(Boolean).map((f) => f.replace(/"/g, '').toLowerCase());
  let node = nums.length ? resolvePart(root, nums) : root;
  if (!node) return Buffer.alloc(0);
  if (!spec) return nums.length ? buf.subarray(node.bodyStart, node.end) : buf.subarray(node.start, node.end);
  if (spec === 'MIME') return buf.subarray(node.start, node.headerEnd);
  if (nums.length && node.type === 'message' && node.subtype === 'rfc822' && node.message) node = node.message;
  if (spec === 'TEXT') return buf.subarray(node.bodyStart, node.end);
  if (spec === 'HEADER') return buf.subarray(node.start, node.headerEnd);
  const keep = node.headers.filter((h) => (spec === 'HEADER.FIELDS' ? fields.includes(h.key) : !fields.includes(h.key)));
  return Buffer.from(keep.map((h) => h.raw + '\r\n').join('') + '\r\n', 'latin1');
}

// ---------------------------------------------------------------- modified UTF-7 mailbox names (RFC 3501 5.1.3)

export function encodeMailboxName(s) {
  return s.replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (chunk) => {
    const b = Buffer.alloc(chunk.length * 2);
    for (let i = 0; i < chunk.length; i++) b.writeUInt16BE(chunk.charCodeAt(i), i * 2);
    return '&' + b.toString('base64').replace(/=+$/, '').replace(/\//g, ',') + '-';
  });
}

export function decodeMailboxName(s) {
  return s.replace(/&([^-]*)-/g, (all, b64) => {
    if (!b64) return '&';
    const b = Buffer.from(b64.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let i = 0; i + 1 < b.length; i += 2) out += String.fromCharCode(b.readUInt16BE(i));
    return out;
  });
}
