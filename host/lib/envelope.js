import { randomBytes } from 'node:crypto';
import {
  base64,
  base64Url,
  canonicalString,
  decodeBase64,
  deriveSessionKeys,
  downAad,
  open,
  paramsAad,
  sealWithNonce,
  upAad,
  verifySignature,
} from './protocol.js';

export const TS_WINDOW_MS = 5 * 60 * 1000;

/** Reads a header case-insensitively (Node normally lowercases, but tests and proxies may not). */
export function headerOf(req, name) {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [key, raw] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === 'string' ? value : '';
  }
  return '';
}

/** X-Dsh-Device-Credential first; Authorization: Bearer is the compatibility fallback. */
export function presentedCredential(req) {
  const raw = req?.headers?.['x-dsh-device-credential'];
  const dedicated = Array.isArray(raw) ? raw[0] : raw;
  if (typeof dedicated === 'string' && dedicated.trim()) return dedicated.trim();
  const match = /^Bearer\s+([^\s]+)$/.exec(String(req?.headers?.authorization || ''));
  return match ? match[1] : null;
}

export function authFailureBody(reason) {
  const table = {
    unauthorized: ['unauthorized', '缺少或无效的移动 token'],
    'credential-unknown': ['credential-unknown', '电脑上没有这台设备的凭据记录，请重新扫码配对'],
    revoked: ['device-revoked', '这台设备已被解除绑定，请重新扫码'],
    expired: ['device-expired', '这台设备的授权已过期，请重新扫码'],
  };
  const [code, message] = table[reason] || table.unauthorized;
  return { ok: false, error: { code, message } };
}

/** Token lookup against this host's own device store. Only per-device credentials are accepted. */
export function authOutcome(req, { devices, instanceId, now = Date.now }) {
  const credential = presentedCredential(req);
  if (!credential) return { ok: false, reason: 'unauthorized' };
  const record = devices.lookupToken(credential, instanceId);
  if (!record) return { ok: false, reason: 'credential-unknown' };
  if (record.revokedAt) return { ok: false, reason: 'revoked' };
  if (record.expiresAt && record.expiresAt <= now()) return { ok: false, reason: 'expired' };
  return { ok: true, record, credential };
}

/**
 * Replay cache for non-GET requests. Entries are evicted only by age, never by
 * count, so a live nonce inside the window cannot be forgotten.
 */
export function createReplayCache({ now = Date.now, windowMs = TS_WINDOW_MS } = {}) {
  const seen = new Map();
  const keyOf = (keyId, nonce) => `${keyId}\u0000${nonce}`;
  const evict = () => {
    const cutoff = now() - windowMs;
    for (const [key, stamp] of seen) if (stamp < cutoff) seen.delete(key);
  };
  return {
    has(keyId, nonce) {
      evict();
      return seen.has(keyOf(keyId, nonce));
    },
    remember(keyId, nonce, ts = now()) {
      evict();
      const key = keyOf(keyId, nonce);
      if (seen.has(key)) return false;
      seen.set(key, ts);
      return true;
    },
    size() {
      evict();
      return seen.size;
    },
  };
}

function failure(status, code, extra) {
  return extra ? { ok: false, status, code, extra } : { ok: false, status, code };
}

/**
 * Verifies and opens a protocol v2 request in the fixed order:
 * key id -> signature over ciphertext -> clock -> replay (non-GET) -> decrypt -> params.
 * Never falls back to plaintext for a guarded request.
 */
export function openEnvelope({ method, path, query = '', headers, rawBody, record, now = Date.now, replay }) {
  const verb = String(method || 'GET').toUpperCase();
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || '');
  const reqLike = { headers };
  const keyId = headerOf(reqLike, 'x-dsh-key-id').trim();
  if (!keyId) return failure(400, 'e2ee-bad-envelope', { reason: 'missing x-dsh-key-id' });
  if (!record || record.keyId !== keyId || !record.deviceKey) return failure(401, 'e2ee-unknown-device');

  let keys;
  try {
    keys = deriveSessionKeys(decodeBase64UrlCompat(record.deviceKey));
  } catch {
    return failure(401, 'e2ee-unknown-device');
  }

  const tsRaw = headerOf(reqLike, 'x-dsh-ts').trim();
  const ts = Number(tsRaw);
  const nonce = headerOf(reqLike, 'x-dsh-nonce').trim();
  const sig = headerOf(reqLike, 'x-dsh-sig').trim();
  if (!tsRaw || !Number.isFinite(ts) || !nonce || !sig) {
    return failure(400, 'e2ee-bad-envelope', { reason: 'missing signature parts' });
  }

  const canonical = canonicalString({ method: verb, path, query: query || '', ts, nonce, bodyBytes: body });
  if (!verifySignature(keys.sig, canonical, sig)) return failure(400, 'e2ee-bad-signature');

  const nowMs = typeof now === 'function' ? now() : Number(now);
  if (Math.abs(nowMs - ts) > TS_WINDOW_MS) {
    return failure(400, 'e2ee-clock-skew', { serverTime: nowMs });
  }

  if (verb !== 'GET') {
    if (replay.has(keyId, nonce)) return failure(409, 'e2ee-replay');
    replay.remember(keyId, nonce, ts);
  }

  let parsedBody;
  if (body.length > 0) {
    let envelope;
    try { envelope = JSON.parse(body.toString('utf8')); } catch { return failure(400, 'e2ee-bad-envelope'); }
    if (!envelope || Number(envelope.v) !== 2 || typeof envelope.c !== 'string') return failure(400, 'e2ee-bad-envelope');
    let plain;
    try {
      plain = open(keys.up, decodeBase64(envelope.c), upAad(verb, path));
    } catch {
      return failure(400, 'e2ee-decrypt-failed');
    }
    try { parsedBody = JSON.parse(plain.toString('utf8')); } catch { return failure(400, 'e2ee-bad-envelope'); }
  }

  let params = null;
  const paramsHeader = headerOf(reqLike, 'x-dsh-params').trim();
  if (paramsHeader) {
    try {
      const plain = open(keys.up, decodeBase64(paramsHeader), paramsAad(ts, nonce));
      const decoded = JSON.parse(plain.toString('utf8'));
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('params must be an object');
      params = decoded;
    } catch {
      return failure(400, 'e2ee-decrypt-failed');
    }
  }

  return { ok: true, keys, request: { ts, nonce }, body: parsedBody, params };
}

// deviceKey is canonical unpadded base64url. Kept local so the failure is a clean
// e2ee-unknown-device instead of an exception escaping the guard.
function decodeBase64UrlCompat(text) {
  const raw = Buffer.from(text, 'base64url');
  if (raw.toString('base64url') !== text || raw.length !== 32) throw new Error('bad deviceKey');
  return raw;
}

/** Builds the success response envelope {v:2,n,c}; c excludes the nonce prefix. */
export function sealResponseEnvelope({ method, path, request, keys, payload, nonce = randomBytes(12) }) {
  const verb = String(method || 'GET').toUpperCase();
  const sealed = sealWithNonce(
    keys.down,
    nonce,
    Buffer.from(JSON.stringify(payload), 'utf8'),
    downAad(verb, path, request.ts, request.nonce),
  );
  return { v: 2, n: base64Url(nonce), c: base64(sealed.subarray(12)) };
}
