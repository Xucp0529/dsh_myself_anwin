import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * Protocol v2 byte primitives for the independent LAN-only host.
 *
 * This is a clean implementation written from the public contract and the
 * upstream test vectors. It knows nothing about HTTP, routes, clocks or replay.
 */

export const PROTO_VERSION = 2;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
export const KEY_BYTES = 32;
export const TICKET_BYTES = 32;

const BASE64URL_CHARS = /^[A-Za-z0-9_-]*$/;
const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/;
const AES_GCM = 'aes-256-gcm';
const UTF8 = 'utf8';

function toBuffer(value, name) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new TypeError(`${name} must be a Buffer or Uint8Array`);
}

export function base64Url(value) {
  return toBuffer(value, 'value').toString('base64url');
}

export function base64(value) {
  return toBuffer(value, 'value').toString('base64');
}

/** Canonical, unpadded base64url only. Re-encoding rejects non-zero trailing bits and padding. */
export function decodeBase64Url(text) {
  if (typeof text !== 'string' || !BASE64URL_CHARS.test(text)) throw new Error('bad base64url');
  const decoded = Buffer.from(text, 'base64url');
  if (decoded.toString('base64url') !== text) throw new Error('bad base64url');
  return decoded;
}

/** Canonical, padded standard base64 only. Re-encoding rejects malformed shapes. */
export function decodeBase64(text) {
  if (typeof text !== 'string' || !BASE64_CHARS.test(text)) throw new Error('bad base64');
  const decoded = Buffer.from(text, 'base64');
  if (decoded.toString('base64') !== text) throw new Error('bad base64');
  return decoded;
}

function hmacSha256(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

function hkdf32(ikm, salt, info) {
  return Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from(info, 'utf8'), KEY_BYTES));
}

export function derivePairKey(ticket, instanceId) {
  const rawTicket = toBuffer(ticket, 'ticket');
  if (rawTicket.length !== TICKET_BYTES) throw new Error(`ticket must be ${TICKET_BYTES} bytes`);
  return hkdf32(rawTicket, Buffer.from(String(instanceId), 'utf8'), 'dsh-pair-v2');
}

export function deriveSessionKeys(deviceKey) {
  const raw = toBuffer(deviceKey, 'deviceKey');
  if (raw.length !== KEY_BYTES) throw new Error(`deviceKey must be ${KEY_BYTES} bytes`);
  const salt = Buffer.alloc(0);
  return {
    up: hkdf32(raw, salt, 'dsh-v2|up'),
    down: hkdf32(raw, salt, 'dsh-v2|down'),
    sig: hkdf32(raw, salt, 'dsh-v2|sig'),
  };
}

export function pairAad(instanceId) {
  return `pair|v2|${instanceId}`;
}

export function upAad(method, path) {
  return `v2|up|${method}|${path}`;
}

export function downAad(method, path, ts, nonce) {
  return `v2|down|${method}|${path}|${ts}|${nonce}`;
}

export function sseAad(path, ts, nonce, seq) {
  return `v2|down|sse|${path}|${ts}|${nonce}|${seq}`;
}

export function fileAad(path, nonce, seq) {
  return `v2|down|file|${path}|${nonce}|${seq}`;
}

export function paramsAad(ts, nonce) {
  return `v2|params|${ts}|${nonce}`;
}

/** Output layout: nonce(12) || ciphertext || tag(16). The caller owns nonce uniqueness. */
export function sealWithNonce(key, nonce, plaintext, aad) {
  const rawKey = toBuffer(key, 'key');
  const rawNonce = toBuffer(nonce, 'nonce');
  const plain = toBuffer(plaintext, 'plaintext');
  if (rawKey.length !== KEY_BYTES) throw new Error(`key must be ${KEY_BYTES} bytes`);
  if (rawNonce.length !== NONCE_BYTES) throw new Error(`nonce must be ${NONCE_BYTES} bytes`);
  if (typeof aad !== 'string') throw new TypeError('aad must be a string');
  const cipher = createCipheriv(AES_GCM, rawKey, rawNonce, { authTagLength: TAG_BYTES });
  if (aad) cipher.setAAD(Buffer.from(aad, UTF8));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from(rawNonce), ciphertext, cipher.getAuthTag()]);
}

/** Seals with a fresh random 12-byte nonce. */
export function seal(key, plaintext, aad) {
  return sealWithNonce(key, randomBytes(NONCE_BYTES), plaintext, aad);
}

/** Opens nonce||ciphertext||tag. Authentication failures throw and never return partial plaintext. */
export function open(key, sealed, aad) {
  const rawKey = toBuffer(key, 'key');
  const input = toBuffer(sealed, 'sealed');
  if (rawKey.length !== KEY_BYTES) throw new Error(`key must be ${KEY_BYTES} bytes`);
  if (input.length < NONCE_BYTES + TAG_BYTES) throw new Error('ciphertext too short');
  const nonce = input.subarray(0, NONCE_BYTES);
  const ciphertext = input.subarray(NONCE_BYTES, input.length - TAG_BYTES);
  const tag = input.subarray(input.length - TAG_BYTES);
  const decipher = createDecipheriv(AES_GCM, rawKey, nonce, { authTagLength: TAG_BYTES });
  if (aad) decipher.setAAD(Buffer.from(aad, UTF8));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Canonical signature string. Inputs are used exactly as they go on the wire:
 * query keeps its leading '?' and its order; bodyBytes is the raw ciphertext envelope.
 */
export function canonicalString({ method, path, query, ts, nonce, bodyBytes }) {
  const verb = String(method || 'GET').toUpperCase();
  const digest = createHash('sha256').update(bodyBytes || Buffer.alloc(0)).digest('hex');
  return ['v2', verb, path, query || '', String(ts), nonce, digest].join('\n');
}

export function sign(keySig, canonical) {
  const key = toBuffer(keySig, 'keySig');
  if (key.length !== KEY_BYTES) throw new Error(`keySig must be ${KEY_BYTES} bytes`);
  return hmacSha256(key, Buffer.from(String(canonical), UTF8)).toString('base64url');
}

export function verifySignature(keySig, canonical, presented) {
  const key = toBuffer(keySig, 'keySig');
  if (key.length !== KEY_BYTES) throw new Error(`keySig must be ${KEY_BYTES} bytes`);
  if (typeof presented !== 'string') return false;
  let got;
  try {
    got = decodeBase64Url(presented);
  } catch {
    return false;
  }
  if (got.length !== KEY_BYTES) return false;
  const want = hmacSha256(key, Buffer.from(String(canonical), UTF8));
  return timingSafeEqual(want, got);
}
