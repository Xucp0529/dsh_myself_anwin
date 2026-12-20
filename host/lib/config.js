import { randomBytes as cryptoRandomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeJsonAtomic } from './fs-util.js';
import { isPrivateIpv4 } from './lan-network.js';

export const CONFIG_VERSION = 1;
export const DEFAULT_LAN_PORT = 51887;

const KNOWN_KEYS = new Set([
  'version', 'instanceId', 'name', 'lanBindAddress', 'lanPort', 'lanPortFixed',
  'pairingTicket', 'createdAt', 'lastPairedAt', 'lastTicketIssuedAt',
]);

export function defaultDataDir({ env = process.env, homedir = os.homedir() } = {}) {
  const override = typeof env.DSH_LAN_HOST_HOME === 'string' ? env.DSH_LAN_HOST_HOME.trim() : '';
  if (override) return resolve(override);
  const dshHome = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  const base = dshHome ? resolve(dshHome) : join(homedir, '.dsh');
  return join(base, 'lan-host');
}

function configError(message) {
  return new Error(`invalid lan-host config: ${message}`);
}

export function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw configError('not an object');
  for (const key of Object.keys(config)) if (!KNOWN_KEYS.has(key)) throw configError(`unknown key ${key}`);
  if (config.version !== CONFIG_VERSION) throw configError('unsupported version');
  if (typeof config.instanceId !== 'string' || !/^[0-9a-f]{8}$/.test(config.instanceId)) throw configError('instanceId must be 8 lowercase hex characters');
  if (typeof config.name !== 'string' || config.name.trim().length < 1 || config.name.length > 80) throw configError('name must be 1..80 characters');
  if (typeof config.lanBindAddress !== 'string' || (config.lanBindAddress !== '' && !isPrivateIpv4(config.lanBindAddress))) {
    throw configError('lanBindAddress must be empty or a private IPv4 address');
  }
  if (!Number.isInteger(config.lanPort) || config.lanPort < 1024 || config.lanPort > 65535) throw configError('lanPort must be 1024..65535');
  if (typeof config.lanPortFixed !== 'boolean') throw configError('lanPortFixed must be boolean');
  if (typeof config.pairingTicket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(config.pairingTicket)) throw configError('pairingTicket must be 43 base64url characters');
  if (Buffer.from(config.pairingTicket, 'base64url').length !== 32) throw configError('pairingTicket must encode 32 bytes');
  if (!Number.isFinite(config.createdAt) || config.createdAt <= 0) throw configError('createdAt is invalid');
  if (config.lastPairedAt !== null && (!Number.isFinite(config.lastPairedAt) || config.lastPairedAt <= 0)) throw configError('lastPairedAt is invalid');
  if (config.lastTicketIssuedAt !== null && (!Number.isFinite(config.lastTicketIssuedAt) || config.lastTicketIssuedAt <= 0)) throw configError('lastTicketIssuedAt is invalid');
  return config;
}

function makeDefaultConfig({ now, hostname, random }) {
  const createdAt = now();
  return {
    version: CONFIG_VERSION,
    instanceId: random(4).toString('hex'),
    name: (typeof hostname === 'string' && hostname.trim().slice(0, 80)) || 'DSH LAN Host',
    lanBindAddress: '',
    lanPort: DEFAULT_LAN_PORT,
    lanPortFixed: false,
    pairingTicket: random(32).toString('base64url'),
    createdAt,
    lastPairedAt: null,
    lastTicketIssuedAt: null,
  };
}

/**
 * Durable identity/config store. A missing file creates a fresh identity; an
 * existing malformed file is rejected and never silently reset.
 */
export function openConfigStore(file, { now = Date.now, hostname = os.hostname(), randomBytes = cryptoRandomBytes } = {}) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  let config;
  if (existsSync(file)) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      throw configError(`file is not valid JSON: ${error.message}`);
    }
    config = validateConfig(parsed);
  } else {
    config = validateConfig(makeDefaultConfig({ now, hostname, random: randomBytes }));
    writeJsonAtomic(file, config);
  }

  const get = () => ({ ...config });

  function update(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw configError('patch must be an object');
    for (const key of Object.keys(patch)) {
      if (!KNOWN_KEYS.has(key)) throw configError(`unknown key ${key}`);
      if (key === 'instanceId') throw configError('instanceId is immutable');
    }
    const next = validateConfig({ ...config, ...patch });
    writeJsonAtomic(file, next);
    config = next;
    return get();
  }

  function rotateTicket(pairedAt = null) {
    const at = now();
    const next = {
      ...config,
      pairingTicket: randomBytes(32).toString('base64url'),
      lastTicketIssuedAt: at,
      ...(typeof pairedAt === 'number' ? { lastPairedAt: pairedAt } : {}),
    };
    writeJsonAtomic(file, validateConfig(next));
    config = next;
    return get();
  }

  return { file, get, update, rotateTicket };
}
