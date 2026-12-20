import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as P from '../lib/protocol.js';
import { createLanHost } from '../lib/host.js';

const BASE = '/api/mobile/v1';
const silent = { info() {}, warn() {}, error() {} };

function makeHost(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-host-it-'));
  const host = createLanHost({
    dataDir: dir,
    allowLoopbackForTests: true,
    bindAddressOverride: '127.0.0.1',
    portOverride: 0,
    retryDelays: [5, 5],
    logger: silent,
    ...options,
  });
  t.after(async () => {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

function httpRequest(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(body));
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { /* non-JSON response */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function newIdentity() {
  return { deviceKey: randomBytes(32).toString('base64url'), keyId: randomBytes(8).toString('hex') };
}

function buildPair(host, identity, device = { name: 'Xiaomi 15', platform: 'android' }, ticketOverride) {
  const pair = host.pairing();
  const ticket = ticketOverride ?? pair.ticket;
  const pairKey = P.derivePairKey(Buffer.from(ticket, 'base64url'), pair.instanceId);
  const plain = Buffer.from(JSON.stringify({ deviceKey: identity.deviceKey, keyId: identity.keyId, device }), 'utf8');
  return { instanceId: pair.instanceId, pairKey, body: { instanceId: pair.instanceId, sealed: P.base64(P.seal(pairKey, plain, P.pairAad(pair.instanceId))) } };
}

async function sendPair(port, body) {
  return httpRequest(port, { method: 'POST', path: `${BASE}/pair`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

async function pair(host, identity = newIdentity(), device = { name: 'Xiaomi 15', platform: 'android' }) {
  const built = buildPair(host, identity, device);
  const res = await sendPair(host.status().port, built.body);
  assert.equal(res.status, 200, `pairing failed: ${res.raw.toString()}`);
  const payload = JSON.parse(P.open(built.pairKey, P.decodeBase64(res.json.sealed), P.pairAad(built.instanceId)).toString('utf8'));
  return {
    res,
    payload,
    session: {
      token: payload.token,
      keyId: identity.keyId,
      deviceKey: identity.deviceKey,
      keys: P.deriveSessionKeys(Buffer.from(identity.deviceKey, 'base64url')),
    },
  };
}

function buildGuarded(session, { method = 'GET', path = `${BASE}/status`, query = '', plain, ts = Date.now(), nonce = randomBytes(12).toString('base64url') } = {}) {
  let body = Buffer.alloc(0);
  if (plain !== undefined) {
    const sealed = P.seal(session.keys.up, Buffer.from(JSON.stringify(plain), 'utf8'), P.upAad(method, path));
    body = Buffer.from(JSON.stringify({ v: 2, c: P.base64(sealed) }), 'utf8');
  }
  const headers = {
    'x-dsh-proto': '2',
    'x-dsh-key-id': session.keyId,
    'x-dsh-device-credential': session.token,
    'x-dsh-ts': String(ts),
    'x-dsh-nonce': nonce,
    'x-dsh-sig': P.sign(session.keys.sig, P.canonicalString({ method, path, query, ts, nonce, bodyBytes: body })),
  };
  if (body.length) headers['content-type'] = 'application/json';
  return { ...session, method, path, query, headers, body, ts, nonce };
}

async function send(port, built, overrides = {}) {
  const request = { ...built, ...overrides };
  const res = await httpRequest(port, {
    method: request.method,
    path: request.path + request.query,
    headers: request.headers,
    body: request.body?.length ? request.body : undefined,
  });
  let opened = null;
  if (res.status === 200 && res.json?.v === 2) {
    const sealed = Buffer.concat([P.decodeBase64Url(res.json.n), P.decodeBase64(res.json.c)]);
    const plain = P.open(request.keys.down, sealed, P.downAad(request.method, request.path, request.ts, request.nonce));
    opened = JSON.parse(plain.toString('utf8'));
  }
  return { res, opened };
}

test('health is public plaintext; relay and public-line paths do not exist', async (t) => {
  const host = makeHost(t);
  const state = await host.start();
  assert.equal(state.state, 'listening');
  assert.equal(state.address, '127.0.0.1');
  assert.ok(state.port > 0);
  assert.equal(state.url, `http://127.0.0.1:${state.port}`);

  const health = await httpRequest(state.port, { path: `${BASE}/health` });
  assert.equal(health.status, 200);
  assert.match(health.headers['content-type'], /application\/json/);
  assert.equal(health.headers['cache-control'], 'no-store');
  assert.deepEqual(health.json, {
    ok: true,
    service: 'dsh-mobile-plugin',
    implementation: 'dsh-lan-host',
    instanceId: state.instanceId,
    apiVersion: '1',
  });

  for (const path of ['/api/relay/status', `${BASE}/relay/config`, `${BASE}/p2p/rendezvous`, `${BASE}/connection-info`, '/setup-network']) {
    const res = await httpRequest(state.port, { path });
    assert.equal(res.status, 404, path);
    assert.deepEqual(res.json, { ok: false, error: { code: 'not-found' } });
  }
});

test('sealed pairing succeeds, returns the expected payload, and rotates the one-time ticket', async (t) => {
  const host = makeHost(t);
  const state = await host.start();
  const before = host.pairing();
  assert.match(before.ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(before.urls, [state.url]);
  assert.equal(before.type, 'dsh-lan-host');

  const identity = newIdentity();
  const built = buildPair(host, identity, { deviceId: 'xiaomi-15', name: 'Xiaomi 15', platform: 'android', model: '24129PN74C' });
  const res = await sendPair(state.port, built.body);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), ['ok', 'proto', 'sealed']);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.proto, 2);

  const payload = JSON.parse(P.open(built.pairKey, P.decodeBase64(res.json.sealed), P.pairAad(built.instanceId)).toString('utf8'));
  assert.equal(res.raw.toString('utf8').includes(payload.token), false, 'the response body must not contain the credential in plaintext');
  assert.equal(payload.ok, true);
  assert.equal(payload.proto, 2);
  assert.equal(payload.instanceId, state.instanceId);
  assert.ok(payload.token.startsWith(`${state.instanceId}.`));
  assert.match(payload.token, /^[0-9a-f]{8}\.\d+\.[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.cookie, `dsh_lan=${payload.token}`);
  assert.equal(payload.deviceCredential, payload.token);
  assert.equal(payload.deviceId, 'xiaomi-15');
  assert.equal(payload.serverTime > 0, true);
  assert.equal(payload.credentialExpiresAt > payload.serverTime, true);
  assert.equal(payload.hostPlatform, process.platform);
  assert.deepEqual(payload.lanUrls, [state.url]);
  assert.equal(payload.relayUrl, undefined);
  assert.equal(payload.ipv6Candidates, undefined);

  const after = host.pairing();
  assert.notEqual(after.ticket, before.ticket);
  const oldTicketAgain = await sendPair(state.port, built.body);
  assert.equal(oldTicketAgain.status, 401);
  assert.deepEqual(oldTicketAgain.json, { ok: false, error: '配对码错误' });

  const second = await pair(host);
  assert.equal(second.payload.deviceId.length > 0, true);
  assert.notEqual(second.payload.token, payload.token);
  assert.deepEqual(second.payload.lanUrls, [state.url]);
});

test('legacy pairing shapes, claimed instance mismatch, malformed sealed, bad JSON and oversized body are rejected', async (t) => {
  const host = makeHost(t);
  const state = await host.start();

  const legacy = await sendPair(state.port, { proto: 2, code: '123456' });
  assert.equal(legacy.status, 400);
  assert.equal(legacy.json.code, 'legacy-pairing-retired');
  assert.equal(legacy.json.ok, false);
  const oldCode = await sendPair(state.port, { code: '123456' });
  assert.equal(oldCode.status, 400);
  assert.equal(oldCode.json.code, 'pairing-code-retired');

  const badJson = await httpRequest(state.port, { method: 'POST', path: `${BASE}/pair`, headers: { 'content-type': 'application/json' }, body: 'not-json' });
  assert.equal(badJson.status, 400);
  assert.deepEqual(badJson.json, { ok: false, error: '请求体不是合法 JSON' });
  const arrayBody = await sendPair(state.port, []);
  assert.equal(arrayBody.status, 400);
  assert.equal(arrayBody.json.error, '请求体不是合法 JSON');

  const garbage = await sendPair(state.port, { sealed: 'AAAA' });
  assert.equal(garbage.status, 401);
  assert.deepEqual(garbage.json, { ok: false, error: '配对码错误' });
  const wrongKey = newIdentity();
  const wrongTicketBuilt = buildPair(host, wrongKey, {}, randomBytes(32).toString('base64url'));
  const wrongTicket = await sendPair(state.port, wrongTicketBuilt.body);
  assert.equal(wrongTicket.status, 401);
  assert.equal(wrongTicket.json.error, '配对码错误');

  const claimed = buildPair(host, newIdentity(), {});
  claimed.body.instanceId = 'ffffffff';
  const mismatch = await sendPair(state.port, claimed.body);
  assert.equal(mismatch.status, 401);
  assert.equal(mismatch.json.error, '配对码错误');

  const invalidKeyShape = buildPairWithDevicePlain(host, { deviceKey: 'short', keyId: '0011223344556677' });
  const badShape = await sendPair(state.port, invalidKeyShape);
  assert.equal(badShape.status, 401);
  assert.equal(badShape.json.error, '配对码错误');

  const oversized = await httpRequest(state.port, {
    method: 'POST', path: `${BASE}/pair`, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sealed: 'x'.repeat(30_000) }),
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.json.ok, false);

  assert.match(host.pairing().ticket, /^[A-Za-z0-9_-]{43}$/, 'failed attempts never rotate or consume the ticket');
});

function buildPairWithDevicePlain(host, plain) {
  const pair = host.pairing();
  const pairKey = P.derivePairKey(Buffer.from(pair.ticket, 'base64url'), pair.instanceId);
  return { instanceId: pair.instanceId, sealed: P.base64(P.seal(pairKey, Buffer.from(JSON.stringify(plain), 'utf8'), P.pairAad(pair.instanceId))) };
}

test('authenticated status requires a live credential and v2 envelope; success is encrypted', async (t) => {
  const host = makeHost(t);
  const state = await host.start();
  const { session } = await pair(host);
  const port = state.port;

  const noCredential = await httpRequest(port, { path: `${BASE}/status` });
  assert.equal(noCredential.status, 401);
  assert.equal(noCredential.json.error.code, 'unauthorized');
  const unknown = await httpRequest(port, { path: `${BASE}/status`, headers: { 'x-dsh-device-credential': 'wrong-token' } });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.json.error.code, 'credential-unknown');

  const plaintextAttempt = await httpRequest(port, { path: `${BASE}/status`, headers: { 'x-dsh-device-credential': session.token } });
  assert.equal(plaintextAttempt.status, 400);
  assert.equal(plaintextAttempt.json.error.code, 'e2ee-required');

  const valid = buildGuarded(session);
  const badSig = await send(port, valid, { headers: { ...valid.headers, 'x-dsh-sig': 'A'.repeat(43) } });
  assert.equal(badSig.res.status, 400);
  assert.equal(badSig.res.json.error.code, 'e2ee-bad-signature');

  const skewed = await send(port, buildGuarded(session, { ts: Date.now() - 6 * 60 * 1000 }));
  assert.equal(skewed.res.status, 400);
  assert.equal(skewed.res.json.error.code, 'e2ee-clock-skew');
  assert.equal(typeof skewed.res.json.error.serverTime, 'number');

  const ok = await send(port, valid);
  assert.equal(ok.res.status, 200);
  assert.deepEqual(Object.keys(ok.res.json).sort(), ['c', 'n', 'v']);
  assert.equal(ok.res.json.v, 2);
  assert.equal(ok.res.json.ok, undefined, 'success payload is encrypted, not top-level ok');
  assert.equal(ok.opened.ok, true);
  assert.equal(ok.opened.apiVersion, '1');
  assert.equal(ok.opened.implementation, 'dsh-lan-host');
  assert.equal(ok.opened.instanceId, state.instanceId);
  assert.equal(ok.opened.name, state.name);
  assert.equal(ok.opened.mode, 'lan-only');
  assert.deepEqual(ok.opened.lan, { enabled: true, address: '127.0.0.1', port: state.port, url: state.url });
  assert.equal(ok.opened.relayUrl, undefined);
  assert.equal(ok.opened.p2p, undefined);
  assert.equal(ok.opened.cloudflare, undefined);

  const again = await send(port, valid);
  assert.equal(again.res.status, 200, 'GET is not recorded by the replay table');
  assert.equal(again.opened.ok, true);
  assert.notEqual(again.res.json.n, ok.res.json.n, 'each response gets a fresh nonce');
});

test('authenticated POST ping opens plaintext body; replay is 409; revoke immediately invalidates the token', async (t) => {
  const host = makeHost(t);
  const state = await host.start();
  const { session } = await pair(host);
  const port = state.port;

  const ping = buildGuarded(session, { method: 'POST', path: `${BASE}/ping`, plain: { clientTime: 123, text: '你好，世界' } });
  const first = await send(port, ping);
  assert.equal(first.res.status, 200);
  assert.deepEqual(first.opened, { ok: true, pong: true, echo: { clientTime: 123, text: '你好，世界' } });

  const replay = await httpRequest(port, { method: 'POST', path: ping.path, headers: ping.headers, body: ping.body });
  assert.equal(replay.status, 409);
  assert.deepEqual(replay.json, { ok: false, error: { code: 'e2ee-replay' } });

  const secondPing = await send(port, buildGuarded(session, { method: 'POST', path: `${BASE}/ping`, plain: { n: 2 } }));
  assert.equal(secondPing.res.status, 200);
  assert.deepEqual(secondPing.opened.echo, { n: 2 });

  const tampered = await send(port, buildGuarded(session, { method: 'POST', path: `${BASE}/ping`, plain: { n: 3 } }), {
    body: Buffer.from(JSON.stringify({ v: 2, c: P.base64(P.seal(session.keys.down, Buffer.from('{"n":4}'), P.upAad('POST', `${BASE}/ping`))) })),
  });
  assert.equal(tampered.res.status, 400);
  assert.equal(tampered.res.json.error.code, 'e2ee-bad-signature');

  const revoke = await send(port, buildGuarded(session, { method: 'POST', path: `${BASE}/device-credential/revoke`, plain: {} }));
  assert.equal(revoke.res.status, 200);
  assert.deepEqual(revoke.opened, { ok: true, revoked: true });

  const after = await send(port, buildGuarded(session, { method: 'GET', path: `${BASE}/status` }));
  assert.equal(after.res.status, 401);
  assert.deepEqual(after.res.json.error.code, 'device-revoked');
  assert.equal(after.res.headers['content-type'].includes('application/json'), true);
});

test('options method remains unsupported and does not leak a success envelope', async (t) => {
  const host = makeHost(t);
  const state = await host.start();
  const res = await httpRequest(state.port, { method: 'OPTIONS', path: `${BASE}/status` });
  assert.equal(res.status, 404);
  assert.equal(res.json.ok, false);
});
