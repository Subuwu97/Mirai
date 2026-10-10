export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || body?.error || `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
}

async function request(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(`/api${url}`, opts);
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (r.status === 401 && url !== '/me' && !url.startsWith('/public/')) window.location.href = `/auth/login?return=${encodeURIComponent(location.pathname + location.search)}`;
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}

export const api = {
  get: (u) => request('GET', u),
  post: (u, b = {}) => request('POST', u, b),
  put: (u, b = {}) => request('PUT', u, b),
  patch: (u, b = {}) => request('PATCH', u, b),
  del: (u) => request('DELETE', u),
};

/** Streams one file to the server as the request body. Returns { promise, abort }. */
export function putFile(url, file, onProgress) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open('PUT', url);
    xhr.setRequestHeader('content-type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded, e.total);
    xhr.onload = () => {
      let d = null; try { d = JSON.parse(xhr.responseText); } catch { /* */ }
      xhr.status < 300 ? resolve(d) : reject(new ApiError(xhr.status, d));
    };
    xhr.onerror = () => reject(new ApiError(0, { message: 'Network error — the upload stopped.' }));
    xhr.onabort = () => reject(new ApiError(0, { message: 'Canceled', canceled: true }));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
