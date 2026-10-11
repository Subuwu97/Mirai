import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateKeyPair, exportJWK, importJWK, SignJWT, jwtVerify, createLocalJWKSet } from 'jose';
import { config } from './config.js';

const file = path.join(config.dataDir, 'signing-key.json');
let state;

// RS256 signing key, created on first run and kept in data/. Apps verify tokens via /jwks.json.
export async function keys() {
  if (state) return state;
  let privateJwk, publicJwk;
  if (fs.existsSync(file)) {
    ({ privateJwk, publicJwk } = JSON.parse(fs.readFileSync(file, 'utf8')));
  } else {
    const kp = await generateKeyPair('RS256', { extractable: true });
    privateJwk = await exportJWK(kp.privateKey);
    publicJwk = await exportJWK(kp.publicKey);
    const kid = crypto.randomBytes(8).toString('hex');
    privateJwk.kid = publicJwk.kid = kid;
    publicJwk.alg = 'RS256';
    publicJwk.use = 'sig';
    fs.writeFileSync(file, JSON.stringify({ privateJwk, publicJwk }, null, 2), { mode: 0o600 });
  }
  state = {
    privateKey: await importJWK(privateJwk, 'RS256'),
    publicJwk,
    jwks: createLocalJWKSet({ keys: [publicJwk] }),
  };
  return state;
}

export async function signJwt(payload, { audience, subject, expiresIn }) {
  const k = await keys();
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: k.publicJwk.kid, typ: 'JWT' })
    .setIssuer(config.issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(k.privateKey);
}

export async function verifyJwt(token) {
  const k = await keys();
  const { payload } = await jwtVerify(token, k.jwks, { issuer: config.issuer });
  return payload;
}
