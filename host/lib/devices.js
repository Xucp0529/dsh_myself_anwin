import { createHash, randomBytes as cryptoRandomBytes, randomUUID as cryptoRandomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writeJsonAtomic } from './fs-util.js';
import { decodeBase64Url } from './protocol.js';

export const DEVICE_STORE_VERSION = 1;
export const DEFAULT_TTL_MS = 365 * 24 * 60 * 60 * 1000;

const DEVICE_ID_RE = /^[0-9a-f]{16}$/;
const INSTANCE_RE = /^[0-9a-f]{8}$/;
const META_KEYS = ['name', 'platform', 'model', 'osVersion', 'appVersion'];

function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function cleanString(value, max = 128) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : '';
}

function metadataOf(device) {
  const out = {};
  if (!device || typeof device !== 'object') return out;
  for (const key of META_KEYS) {
    const value = cleanString(device[key]);
    if (value) out[key] = value;
  }
  return out;
}

function assertDeviceKey(deviceKey) {
  if (typeof deviceKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(deviceKey)) throw new Error('deviceKey must be 43 base64url characters');
  let raw;
  try { raw = decodeBase64Url(deviceKey); } catch { throw new Error('deviceKey is not canonical base64url'); }
  if (raw.length !== 32) throw new Error('deviceKey must decode to 32 bytes');
}

/**
 * Device credential store. Tokens are only persisted as SHA-256; deviceKey is
 * kept because it is needed for per-request signature verification.
 */
export function openDeviceStore(file, { now = Date.now, randomBytes = cryptoRandomBytes, randomUUID = cryptoRandomUUID, ttlMs = DEFAULT_TTL_MS } = {}) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let state = { version: DEVICE_STORE_VERSION, devices: [] };
  if (existsSync(file)) {
    let parsed;
    try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch (error) { throw new Error(`invalid device store: ${error.message}`); }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== DEVICE_STORE_VERSION || !Array.isArray(parsed.devices)) {
      throw new Error('invalid device store: unsupported shape or version');
    }
    state = parsed;
  }

  const persist = () => writeJsonAtomic(file, { version: DEVICE_STORE_VERSION, devices: state.devices });

  function issue({ instanceId, device = {}, deviceKey, keyId, ttlMs: ttlOverride } = {}) {
    if (typeof instanceId !== 'string' || !INSTANCE_RE.test(instanceId)) throw new Error('invalid instanceId');
    assertDeviceKey(deviceKey);
    if (typeof keyId !== 'string' || !DEVICE_ID_RE.test(keyId)) throw new Error('keyId must be 16 lowercase hex characters');
    if (state.devices.some((row) => row.instanceId === instanceId && row.keyId === keyId)) {
      const error = new Error('keyId is already in use');
      error.code = 'KEY_ID_IN_USE';
      throw error;
    }
    const lifetime = ttlOverride ?? ttlMs;
    if (!Number.isFinite(lifetime) || lifetime <= 0) throw new Error('ttlMs must be a positive finite number');
    const createdAt = now();
    const expiresAt = createdAt + lifetime;
    const secret = randomBytes(32).toString('base64url');
    const credential = `${instanceId}.${Math.floor(expiresAt / 1000)}.${secret}`;
    const deviceId = cleanString(device?.deviceId ?? device?.id, 128) || randomUUID();
    const record = {
      instanceId,
      deviceId,
      tokenHash: hashToken(credential),
      keyId,
      deviceKey,
      createdAt,
      expiresAt,
      revokedAt: null,
      lastSeenAt: null,
      ...metadataOf(device),
    };
    state.devices.push(record);
    persist();
    return { credential, deviceId, expiresAt, keyId };
  }

  function lookupToken(token, instanceId) {
    if (typeof token !== 'string' || !token || typeof instanceId !== 'string' || !instanceId) return null;
    const hash = hashToken(token);
    return state.devices.find((row) => row.instanceId === instanceId && row.tokenHash === hash) || null;
  }

  function findByKeyId(keyId, instanceId) {
    if (typeof keyId !== 'string' || typeof instanceId !== 'string') return null;
    return state.devices.find((row) => row.instanceId === instanceId && row.keyId === keyId) || null;
  }

  function isLive(record, nowMs = now()) {
    return Boolean(record) && !record.revokedAt && (!record.expiresAt || record.expiresAt > nowMs);
  }

  function revoke(record) {
    const target = record && state.devices.find((row) => row.tokenHash === record.tokenHash);
    if (!target || target.revokedAt) return false;
    target.revokedAt = now();
    if (target !== record) record.revokedAt = target.revokedAt;
    persist();
    return true;
  }

  function list(instanceId) {
    return state.devices
      .filter((row) => row.instanceId === instanceId)
      .map((row) => ({
        deviceId: row.deviceId,
        keyId: row.keyId,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        lastSeenAt: row.lastSeenAt,
        revokedAt: row.revokedAt,
        revoked: Boolean(row.revokedAt),
        ...(row.name ? { name: row.name } : {}),
        ...(row.platform ? { platform: row.platform } : {}),
      }));
  }

  return { file, issue, lookupToken, findByKeyId, isLive, revoke, list };
}
