import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { defaultDataDir, openConfigStore } from './config.js';
import { openDeviceStore } from './devices.js';
import { createReplayCache } from './envelope.js';
import { assertBindablePrivateIpv4, listLanCandidates } from './lan-network.js';
import { createPairThrottle } from './pair-throttle.js';
import { createLanHttpServer } from './server.js';

function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

/**
 * Assembles the independent LAN-only host: persistent identity/devices, replay
 * cache, pairing throttle and the HTTP listener bound to one explicit address.
 * No relay/tunnel/updater modules exist in this package.
 */
export function createLanHost({
  dataDir = defaultDataDir(),
  now = Date.now,
  hostname = os.hostname(),
  randomBytes = nodeRandomBytes,
  networkInterfaces = os.networkInterfaces,
  allowLoopbackForTests = false,
  bindAddressOverride = undefined,
  portOverride = undefined,
  retryDelays = [250, 750],
  pairMaxFailures = 8,
  pairWindowMs = 60_000,
  logger = console,
} = {}) {
  const config = openConfigStore(join(dataDir, 'config.json'), { now, hostname, randomBytes });
  const devices = openDeviceStore(join(dataDir, 'devices.json'), { now, randomBytes });
  const replay = createReplayCache({ now });
  const throttle = createPairThrottle({ now, maxFailures: pairMaxFailures, windowMs: pairWindowMs });
  const version = packageVersion();
  const interfaces = () => (typeof networkInterfaces === 'function' ? networkInterfaces() : networkInterfaces);

  let server = null;
  let state = 'stopped';
  let error = null;
  let boundAddress = null;
  let boundPort = null;
  let lifecycle = 0;
  let startPromise = null;

  function status() {
    const cfg = config.get();
    return {
      state,
      address: boundAddress,
      port: boundPort,
      url: boundAddress && boundPort ? `http://${boundAddress}:${boundPort}` : null,
      instanceId: cfg.instanceId,
      name: cfg.name,
      error,
    };
  }

  function pairing() {
    const cfg = config.get();
    const s = status();
    return {
      v: 1,
      type: 'dsh-lan-host',
      name: cfg.name,
      instanceId: cfg.instanceId,
      ticket: cfg.pairingTicket,
      urls: s.url ? [s.url] : [],
      address: s.address,
      port: s.port,
    };
  }

  function candidates() {
    return listLanCandidates(interfaces());
  }

  async function runStart(ticket) {
    const cfg = config.get();
    const candidate = bindAddressOverride ?? cfg.lanBindAddress;
    if (!candidate) {
      state = 'needs-address';
      error = null;
      boundAddress = null;
      boundPort = null;
      return status();
    }

    let address;
    try {
      address = assertBindablePrivateIpv4(candidate, { interfaces: interfaces(), allowLoopback: Boolean(allowLoopbackForTests) });
    } catch (validationError) {
      state = 'error';
      error = validationError.message;
      boundAddress = null;
      boundPort = null;
      return status();
    }

    const requestedPort = portOverride ?? cfg.lanPort;
    let created = null;
    try {
      created = createLanHttpServer({
        instanceId: cfg.instanceId,
        name: cfg.name,
        version,
        getPairing: () => {
          const current = config.get();
          return { instanceId: current.instanceId, ticket: current.pairingTicket };
        },
        // Consume the one-time ticket (in memory AND on disk) before the
        // credential is issued. A failed persist throws and fails the pairing.
        consumeTicket: () => { config.rotateTicket(now()); },
        devices,
        replay,
        throttle,
        now,
        bindAddress: address,
        port: requestedPort,
        fixed: cfg.lanPortFixed,
        retryDelays,
        onPortChanged: (actualPort) => {
          if (portOverride != null) return;
          if (config.get().lanPort === actualPort) return;
          try {
            config.update({ lanPort: actualPort });
          } catch (saveError) {
            logger.warn?.(`dsh-lan-host: could not persist actual LAN port: ${saveError?.message || saveError}`);
          }
        },
        logger,
      });
      const info = await created.start();
      if (ticket !== lifecycle) {
        // stop() was requested while listening was in progress: this start is stale.
        try { await created.stop(); } catch { /* already gone */ }
        state = 'stopped';
        error = null;
        boundAddress = null;
        boundPort = null;
        return status();
      }
      server = created;
      boundAddress = address;
      boundPort = info.port;
      state = 'listening';
      error = null;
      return status();
    } catch (startError) {
      try { await created?.stop?.(); } catch { /* already closed */ }
      if (ticket !== lifecycle) {
        state = 'stopped';
        error = null;
        boundAddress = null;
        boundPort = null;
        return status();
      }
      state = 'error';
      error = startError?.message || String(startError);
      boundAddress = null;
      boundPort = null;
      return status();
    }
  }

  function start() {
    if (server) return Promise.resolve(status());
    if (startPromise) return startPromise;
    const ticket = ++lifecycle;
    const promise = runStart(ticket)
      .catch((unexpected) => {
        state = 'error';
        error = unexpected?.message || String(unexpected);
        boundAddress = null;
        boundPort = null;
        return status();
      })
      .finally(() => {
        if (startPromise === promise) startPromise = null;
      });
    startPromise = promise;
    return promise;
  }

  async function stop() {
    // Invalidate any start still waiting on bind/retry; await it so its
    // listener is closed before stop() reports success.
    lifecycle += 1;
    const pending = startPromise;
    if (pending) {
      try { await pending; } catch { /* runStart records its own errors */ }
    }
    const current = server;
    server = null;
    if (current) {
      try { await current.stop(); } catch (stopError) {
        logger.warn?.(`dsh-lan-host: stop failed: ${stopError?.message || stopError}`);
      }
    }
    state = 'stopped';
    error = null;
    boundAddress = null;
    boundPort = null;
    return status();
  }

  return { start, stop, status, pairing, candidates, config, devices };
}
