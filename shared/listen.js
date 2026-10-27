// Starts an app on its port with plain http and, when the suite's network certificate exists, https on the SAME port:
// the first byte of each connection says which (22 is the start of a TLS handshake). Browsers increasingly try
// https:// first for addresses typed without a scheme or reached from a secure page (Firefox's HTTPS-First), and on an
// http-only port that fails with SSL_ERROR_RX_RECORD_TOO_LONG instead of falling back. Answering both makes either work.
// Node built-ins only, so any server can import it by relative path.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The certificate setup makes for the network (accounts/data/lan-tls), unless LAN_TLS_CERT / LAN_TLS_KEY say otherwise.
const here = path.dirname(fileURLToPath(import.meta.url));
const certFile = () => process.env.LAN_TLS_CERT || path.join(here, '..', 'accounts', 'data', 'lan-tls', 'lan.crt');
const keyFile = () => process.env.LAN_TLS_KEY || path.join(here, '..', 'accounts', 'data', 'lan-tls', 'lan.key');

/** Like app.listen(port, host, cb): returns the http server (its 'upgrade' events also receive https upgrades). */
export function listen(app, port, host, cb) {
  const plain = http.createServer(app);
  let tls = null;
  try {
    if (process.env.LAN_TLS !== 'off' && fs.existsSync(certFile()) && fs.existsSync(keyFile())) {
      tls = https.createServer({ cert: fs.readFileSync(certFile()), key: fs.readFileSync(keyFile()) }, app);
      tls.on('upgrade', (...a) => plain.emit('upgrade', ...a));
      tls.on('tlsClientError', (e, sock) => sock.destroy());
    }
  } catch (e) { console.warn(`[listen] https on port ${port} is off: ${e.message}`); tls = null; }
  if (!tls) return plain.listen(port, host, cb);

  const front = net.createServer((sock) => {
    sock.once('error', () => sock.destroy());
    sock.once('readable', () => {
      const first = sock.read(1);
      if (!first) return sock.destroy();
      sock.unshift(first);
      (first[0] === 22 ? tls : plain).emit('connection', sock);
    });
  });
  front.listen(port, host, cb);
  // Callers treat the result like an http.Server (close, address, upgrade handlers).
  plain.close = (fn) => { front.close(fn); tls.close(); return plain; };
  plain.address = () => front.address();
  return plain;
}
