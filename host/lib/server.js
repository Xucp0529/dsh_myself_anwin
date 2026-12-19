import http from 'node:http';
import {
  base64,
  decodeBase64,
  decodeBase64Url,
  derivePairKey,
  open,
  pairAad,
  seal,
} from './protocol.js';
import {
  authFailureBody,
  authOutcome,
  headerOf,
  openEnvelope,
  sealResponseEnvelope,
} from './envelope.js';

export const API_VERSION = '1';
const PAIR_MAX_BODY = 24 * 1024;
const GUARDED_MAX_BODY = 256 * 1024;
const PORT_UNAVAILABLE = new Set(['EADDRINUSE', 'EACCES', 'EPERM']);
const DEVICE_KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.headersSent) return false;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
  return true;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onData = (chunk) => {
      total += chunk.length;
      if (total > limit) {
        const error = new Error('request body too large');
        error.code = 'BODY_TOO_LARGE';
        settled = true;
        cleanup();
        try { req.resume(); } catch { /* drain best effort */ }
        reject(error);
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (error) => fail(error);
    const onAborted = () => fail(new Error('request aborted'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function clientIp(req) {
  const raw = String(req.socket?.remoteAddress || 'unknown');
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function openPairRequest({ ticket, instanceId, sealed, claimedInstanceId }) {
  if (typeof ticket !== 'string' || !ticket || !instanceId) return { ok: false };
  if (claimedInstanceId && claimedInstanceId !== instanceId) return { ok: false };
  let pairKey;
  let parsed;
  try {
    pairKey = derivePairKey(Buffer.from(ticket, 'base64url'), instanceId);
    const plain = open(pairKey, decodeBase64(sealed), pairAad(instanceId));
    parsed = JSON.parse(plain.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    if (typeof parsed.deviceKey !== 'string' || !DEVICE_KEY_RE.test(parsed.deviceKey)) return { ok: false };
    if (decodeBase64Url(parsed.deviceKey).length !== 32) return { ok: false };
    if (typeof parsed.keyId !== 'string' || !KEY_ID_RE.test(parsed.keyId)) return { ok: false };
  } catch {
    return { ok: false };
  }
  return {
    ok: true,
    pairKey,
    deviceKey: parsed.deviceKey,
    keyId: parsed.keyId,
    device: parsed.device && typeof parsed.device === 'object' && !Array.isArray(parsed.device) ? parsed.device : {},
  };
}

/**
 * The LAN HTTP face. It has exactly these routes:
 *   GET  /api/mobile/v1/health                  public plaintext
 *   POST /api/mobile/v1/pair (+ /__lan_pair)    sealed protocol v2 pairing
 *   GET  /api/mobile/v1/status                  guarded
 *   POST /api/mobile/v1/ping                    guarded (LAN diagnostic, echoes body)
 *   POST /api/mobile/v1/device-credential/revoke guarded (revokes current device)
 * Everything else is a plaintext 404. There is no relay, tunnel or remote-computer surface.
 */
export function createLanHttpServer({
  instanceId,
  name,
  version = '0.1.0',
  getPairing,
  consumeTicket,
  onPaired = () => {},
  devices,
  replay,
  throttle,
  now = Date.now,
  bindAddress,
  port: requestedPort = 51887,
  fixed = false,
  retryDelays = [250, 750],
  onPortChanged = () => {},
  logger = console,
} = {}) {
  if (!instanceId || !name) throw new TypeError('instanceId and name are required');
  if (typeof bindAddress !== 'string' || !bindAddress) throw new TypeError('bindAddress is required');
  if (typeof getPairing !== 'function' || typeof consumeTicket !== 'function' || !devices || !replay || !throttle) {
    throw new TypeError('pairing/consumeTicket/devices/replay/throttle are required');
  }
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw new TypeError('port must be an integer in 0..65535');

  let server = null;
  let boundPort = 0;
  let starting = null;
  const url = () => (boundPort && server ? `http://${bindAddress}:${boundPort}` : null);

  async function handlePair(req, res) {
    const ip = clientIp(req);
    const gate = throttle.check(ip);
    if (!gate.allowed) {
      sendJson(res, 429, { ok: false, error: '尝试过于频繁，请稍后再试' }, { 'retry-after': String(gate.retryAfterSec) });
      return;
    }
    let raw;
    try {
      raw = await readBody(req, PAIR_MAX_BODY);
    } catch (error) {
      if (error.code === 'BODY_TOO_LARGE') {
        sendJson(res, 413, { ok: false, error: { code: 'pair-body-too-large', message: '配对请求体过大' } });
        return;
      }
      throw error;
    }
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
      return;
    }

    const sealed = typeof body.sealed === 'string' ? body.sealed.trim() : '';
    if (!sealed) {
      if (body.proto !== undefined) {
        sendJson(res, 400, {
          ok: false,
          code: 'legacy-pairing-retired',
          error: '这张二维码已过期，请重新扫一下电脑面板上当前的二维码',
        });
        return;
      }
      sendJson(res, 400, {
        ok: false,
        code: 'pairing-code-retired',
        error: '六位配对码已停用，请用电脑面板上当前的二维码重新扫码',
      });
      return;
    }

    const denyPair = () => {
      throttle.fail(ip);
      sendJson(res, 401, { ok: false, error: '配对码错误' });
    };

    const pair = getPairing() || {};
    const claimed = typeof body.instanceId === 'string' ? body.instanceId.trim() : '';
    if (claimed && claimed !== pair.instanceId) {
      denyPair();
      return;
    }
    const opened = openPairRequest({
      ticket: pair.ticket,
      instanceId: pair.instanceId,
      sealed,
      claimedInstanceId: claimed,
    });
    if (!opened.ok) {
      denyPair();
      return;
    }

    // Consume the one-time ticket (persist the new one) BEFORE issuing a
    // credential or writing a success response. If rotation cannot be saved,
    // fail closed: no credential is issued and the client sees a 500.
    try {
      consumeTicket();
    } catch (error) {
      logger.error?.(`dsh-lan-host: could not consume pairing ticket: ${error?.message || error}`);
      sendJson(res, 500, { ok: false, error: 'internal error' });
      return;
    }

    let issued;
    try {
      issued = devices.issue({
        instanceId: pair.instanceId,
        device: { ...opened.device, ip },
        deviceKey: opened.deviceKey,
        keyId: opened.keyId,
      });
    } catch (error) {
      logger.warn?.(`dsh-lan-host: pairing could not issue a credential: ${error?.message || error}`);
      sendJson(res, 500, { ok: false, error: 'internal error' });
      return;
    }

    const directUrl = url();
    const payload = {
      ok: true,
      proto: 2,
      instanceId: pair.instanceId,
      token: issued.credential,
      cookie: `dsh_lan=${issued.credential}`,
      deviceId: issued.deviceId,
      deviceCredential: issued.credential,
      credentialExpiresAt: issued.expiresAt,
      serverTime: now(),
      hostPlatform: process.platform,
      ...(directUrl ? { lanUrls: [directUrl] } : {}),
    };

    let response;
    try {
      const sealedResponse = seal(opened.pairKey, Buffer.from(JSON.stringify(payload), 'utf8'), pairAad(pair.instanceId));
      response = { ok: true, proto: 2, sealed: base64(sealedResponse) };
    } catch (error) {
      logger.error?.(`dsh-lan-host: pairing response seal failed: ${error?.message || error}`);
      sendJson(res, 500, { ok: false, error: 'internal error' });
      return;
    }

    throttle.clear(ip);
    const sent = sendJson(res, 200, response);
    if (sent) {
      try { onPaired({ deviceId: issued.deviceId }); } catch (error) {
        logger.warn?.(`dsh-lan-host: post-pairing hook failed: ${error?.message || error}`);
      }
    }
  }

  const routes = new Map([
    ['GET /api/mobile/v1/status', async ({ record }) => ({
      status: 200,
      payload: {
        ok: true,
        apiVersion: API_VERSION,
        implementation: 'dsh-lan-host',
        version,
        proto: 2,
        instanceId,
        name,
        mode: 'lan-only',
        serverTime: now(),
        credentialExpiresAt: record.expiresAt,
        lan: { enabled: true, address: bindAddress, port: boundPort, url: url() },
      },
    })],
    ['POST /api/mobile/v1/ping', async ({ body }) => ({ status: 200, payload: { ok: true, pong: true, echo: body ?? null } })],
    ['POST /api/mobile/v1/device-credential/revoke', async ({ record }) => ({
      status: 200,
      payload: { ok: true, revoked: Boolean(devices.revoke(record)) },
    })],
  ]);

  async function handleGuarded(req, res, method, path, query, handler) {
    const auth = authOutcome(req, { devices, instanceId, now });
    if (!auth.ok) {
      sendJson(res, 401, authFailureBody(auth.reason));
      return;
    }
    if (headerOf(req, 'x-dsh-proto').trim() !== '2') {
      sendJson(res, 400, { ok: false, error: { code: 'e2ee-required', message: '这条会话是加密的，请用信封重发' } });
      return;
    }
    let raw;
    try {
      raw = await readBody(req, GUARDED_MAX_BODY);
    } catch (error) {
      if (error.code === 'BODY_TOO_LARGE') {
        sendJson(res, 413, { ok: false, error: { code: 'e2ee-bad-envelope', message: '请求体过大' } });
        return;
      }
      throw error;
    }
    const opened = openEnvelope({
      method,
      path,
      query,
      headers: req.headers,
      rawBody: raw,
      record: auth.record,
      now,
      replay,
    });
    if (!opened.ok) {
      sendJson(res, opened.status, { ok: false, error: { code: opened.code, ...(opened.extra || {}) } });
      return;
    }
    let result;
    try {
      result = await handler({ body: opened.body, params: opened.params, record: auth.record, credential: auth.credential });
    } catch (error) {
      logger.error?.(`dsh-lan-host: route error ${method} ${path}: ${error?.message || error}`);
      sendJson(res, 500, { ok: false, error: { code: 'internal' } });
      return;
    }
    const status = Number(result?.status) || 200;
    const payload = result?.payload ?? result;
    if (status === 401 || status === 403 || status === 503) {
      sendJson(res, status, payload);
      return;
    }
    const envelope = sealResponseEnvelope({ method, path, request: opened.request, keys: opened.keys, payload });
    sendJson(res, status, envelope);
  }

  async function handleRequest(req, res) {
    const rawUrl = String(req.url || '/');
    const at = rawUrl.indexOf('?');
    const path = at >= 0 ? rawUrl.slice(0, at) : rawUrl;
    const query = at >= 0 ? rawUrl.slice(at) : '';
    const method = String(req.method || 'GET').toUpperCase();

    if (method === 'GET' && path === '/api/mobile/v1/health') {
      sendJson(res, 200, { ok: true, service: 'dsh-mobile-plugin', implementation: 'dsh-lan-host', instanceId, apiVersion: API_VERSION });
      return;
    }
    if (method === 'POST' && (path === '/api/mobile/v1/pair' || path === '/__lan_pair')) {
      await handlePair(req, res);
      return;
    }
    const handler = routes.get(`${method} ${path}`);
    if (!handler) {
      sendJson(res, 404, { ok: false, error: { code: 'not-found' } });
      return;
    }
    await handleGuarded(req, res, method, path, query, handler);
  }

  function createHttpServer() {
    const instance = http.createServer((req, res) => {
      void handleRequest(req, res).catch((error) => {
        logger.error?.(`dsh-lan-host: request failed: ${error?.stack || error}`);
        try {
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'internal' } });
          else res.destroy();
        } catch { /* socket already gone */ }
      });
    });
    return instance;
  }

  function listenOn(port) {
    return new Promise((resolve, reject) => {
      const candidate = createHttpServer();
      const onError = (error) => {
        candidate.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        candidate.off('error', onError);
        candidate.on('error', (error) => logger.error?.(`dsh-lan-host: server error: ${error?.message || error}`));
        resolve(candidate);
      };
      candidate.once('error', onError);
      candidate.once('listening', onListening);
      candidate.listen(port, bindAddress);
    });
  }

  async function start() {
    if (server) return { port: boundPort, address: bindAddress, url: url() };
    if (starting) return starting;
    starting = (async () => {
      let attempt = 0;
      for (;;) {
        try {
          server = await listenOn(requestedPort);
          break;
        } catch (error) {
          if (!PORT_UNAVAILABLE.has(error?.code)) throw error;
          if (attempt < retryDelays.length) {
            await delay(retryDelays[attempt]);
            attempt += 1;
            continue;
          }
          if (fixed) {
            throw new Error(`端口 ${requestedPort} 已被占用；已开启固定端口，未自动换端口。请释放占用后重试。`);
          }
          server = await listenOn(0);
          break;
        }
      }
      const address = server.address();
      boundPort = typeof address === 'object' && address ? address.port : 0;
      try { onPortChanged(boundPort); } catch (error) { logger.warn?.(`dsh-lan-host: onPortChanged failed: ${error?.message || error}`); }
      return { port: boundPort, address: bindAddress, url: url() };
    })().finally(() => { starting = null; });
    return starting;
  }

  async function stop() {
    const current = server;
    server = null;
    boundPort = 0;
    if (!current) return;
    await new Promise((resolve) => {
      current.close(() => resolve());
      current.closeAllConnections?.();
    });
  }

  return {
    start,
    stop,
    port: () => boundPort,
    address: () => bindAddress,
    url,
  };
}
