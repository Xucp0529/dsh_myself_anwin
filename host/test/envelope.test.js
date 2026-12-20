import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import * as P from '../lib/protocol.js';
import {
  TS_WINDOW_MS,
  headerOf,
  presentedCredential,
  authOutcome,
  authFailureBody,
  createReplayCache,
  openEnvelope,
  sealResponseEnvelope,
} from '../lib/envelope.js';
import { createPairThrottle } from '../lib/pair-throttle.js';

const INSTANCE = 'a1b2c3d4';
const KEY_ID = '0011223344556677';
const DEVICE_KEY_BUF = Buffer.alloc(32, 0x22);
const DEVICE_KEY = DEVICE_KEY_BUF.toString('base64url');
const KEYS = P.deriveSessionKeys(DEVICE_KEY_BUF);
const TOKEN = `${INSTANCE}.4102444800.${randomBytes(32).toString('base64url')}`;
const TS = 1_761_292_800_123;
const NONCE = 'RERERERERERERERE';
const PATH = '/api/mobile/v1/status';

function record(overrides = {}) {
  return { instanceId: INSTANCE, deviceId: 'phone-1', keyId: KEY_ID, deviceKey: DEVICE_KEY, tokenHash: 'h', expiresAt: TS + 1_000_000_000, revokedAt: null, ...overrides };
}

function devicesFor(rows = [record()]) {
  return {
    lookupToken(token, instanceId) {
      return token === TOKEN && instanceId === INSTANCE ? rows[0] : null;
    },
  };
}

function reqWith(headers = {}, method = 'GET') {
  return { method, headers };
}

function signedRequest({ method = 'GET', path = PATH, query = '', plain, ts = TS, nonce = NONCE, keyId = KEY_ID, rawBody, extraHeaders = {}, keys = KEYS } = {}) {
  let body = rawBody;
  if (body === undefined) {
    if (method === 'GET' || plain === undefined) {
      body = Buffer.alloc(0);
    } else {
      const plainBuf = Buffer.from(JSON.stringify(plain), 'utf8');
      const sealed = P.seal(keys.up, plainBuf, P.upAad(method, path));
      body = Buffer.from(JSON.stringify({ v: 2, c: P.base64(sealed) }), 'utf8');
    }
  }
  const canonical = P.canonicalString({ method, path, query, ts, nonce, bodyBytes: body });
  const headers = {
    'x-dsh-key-id': keyId,
    'x-dsh-ts': String(ts),
    'x-dsh-nonce': nonce,
    'x-dsh-sig': P.sign(keys.sig, canonical),
    ...extraHeaders,
  };
  return { method, path, query, headers, rawBody: body };
}

function open(req, { now = () => TS, recordRow = record(), replay = createReplayCache({ now: () => TS }) } = {}) {
  return openEnvelope({ ...req, record: recordRow, now, replay });
}

test('header lookup is case-insensitive and credential prefers the dedicated header', () => {
  assert.equal(headerOf({ headers: { 'X-Dsh-Ts': '12' } }, 'x-dsh-ts'), '12');
  assert.equal(headerOf({ headers: { 'x-dsh-ts': ['1', '2'] } }, 'x-dsh-ts'), '1');
  assert.equal(headerOf({ headers: {} }, 'x-dsh-ts'), '');
  assert.equal(presentedCredential(reqWith({ 'x-dsh-device-credential': ` ${TOKEN} `, authorization: 'Bearer other' })), TOKEN);
  assert.equal(presentedCredential(reqWith({ authorization: `Bearer ${TOKEN}` })), TOKEN);
  assert.equal(presentedCredential(reqWith({})), null);
  assert.equal(presentedCredential(reqWith({ authorization: 'Basic abc' })), null);
  assert.equal(presentedCredential({ method: 'GET' }), null);
});

test('authOutcome distinguishes missing, unknown, revoked and expired credentials', () => {
  const now = () => TS;
  assert.deepEqual(authOutcome(reqWith({}), { devices: devicesFor(), instanceId: INSTANCE, now }), { ok: false, reason: 'unauthorized' });
  assert.deepEqual(authOutcome(reqWith({ authorization: 'Bearer wrong' }), { devices: devicesFor(), instanceId: INSTANCE, now }), { ok: false, reason: 'credential-unknown' });
  assert.equal(authOutcome(reqWith({ 'x-dsh-device-credential': TOKEN }), { devices: devicesFor([record({ revokedAt: TS - 1 })]), instanceId: INSTANCE, now }).reason, 'revoked');
  assert.equal(authOutcome(reqWith({ 'x-dsh-device-credential': TOKEN }), { devices: devicesFor([record({ expiresAt: TS })]), instanceId: INSTANCE, now }).reason, 'expired');
  assert.equal(authOutcome(reqWith({ authorization: `Bearer ${TOKEN}` }), { devices: devicesFor(), instanceId: INSTANCE, now }).ok, true, 'live record via Bearer fallback is accepted');
  assert.equal(authOutcome(reqWith({ 'x-dsh-device-credential': TOKEN }), { devices: devicesFor([record({ expiresAt: TS })]), instanceId: INSTANCE, now }).reason, 'expired', 'expiry is exclusive at expiresAt');
});

test('authOutcome accepts a live record and authFailureBody maps codes', () => {
  const outcome = authOutcome(reqWith({ 'x-dsh-device-credential': TOKEN }), { devices: devicesFor(), instanceId: INSTANCE, now: () => TS });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.record.deviceId, 'phone-1');
  assert.equal(outcome.credential, TOKEN);
  assert.equal(authFailureBody('unauthorized').error.code, 'unauthorized');
  assert.equal(authFailureBody('credential-unknown').error.code, 'credential-unknown');
  assert.equal(authFailureBody('revoked').error.code, 'device-revoked');
  assert.equal(authFailureBody('expired').error.code, 'device-expired');
  for (const body of ['unauthorized', 'credential-unknown', 'revoked', 'expired'].map(authFailureBody)) {
    assert.equal(body.ok, false);
    assert.equal(typeof body.error.message, 'string');
  }
});

test('valid encrypted POST opens, returns plaintext body and is bound to ts/nonce', () => {
  const req = signedRequest({ method: 'POST', query: '?x=1', plain: { sessionId: 'abc', text: '你好，世界' } });
  const replay = createReplayCache({ now: () => TS });
  const out = open(req, { replay });
  assert.equal(out.ok, true);
  assert.deepEqual(out.body, { sessionId: 'abc', text: '你好，世界' });
  assert.deepEqual(out.request, { ts: TS, nonce: NONCE });
  assert.equal(out.keys.up.equals(KEYS.up), true);
  assert.equal(out.params, null);
  assert.equal(replay.has(KEY_ID, NONCE), true);

  const sealed = sealResponseEnvelope({ method: 'POST', path: PATH, request: out.request, keys: out.keys, payload: { ok: true, data: { received: 1 } } });
  assert.equal(sealed.v, 2);
  assert.deepEqual(Object.keys(sealed).sort(), ['c', 'n', 'v']);
  const nonce = P.decodeBase64Url(sealed.n);
  assert.equal(nonce.length, 12);
  const opened = P.open(out.keys.down, Buffer.concat([nonce, P.decodeBase64(sealed.c)]), P.downAad('POST', PATH, TS, NONCE));
  assert.deepEqual(JSON.parse(opened.toString('utf8')), { ok: true, data: { received: 1 } });
  assert.throws(() => P.open(out.keys.down, Buffer.concat([nonce, P.decodeBase64(sealed.c)]), P.downAad('POST', PATH, TS + 1, NONCE)));
});

test('GET with empty body opens and is not added to the replay cache', () => {
  const replay = createReplayCache({ now: () => TS });
  for (let i = 0; i < 2; i += 1) {
    const out = open(signedRequest({ method: 'GET' }), { replay });
    assert.equal(out.ok, true);
    assert.equal(out.body, undefined);
  }
  assert.equal(replay.size(), 0);
});

test('signature covers ciphertext bytes; missing fields and bad signatures are rejected', () => {
  const req = signedRequest({ method: 'POST', plain: { a: 1 } });
  assert.deepEqual(open({ ...req, headers: { ...req.headers, 'x-dsh-key-id': '' } }), { ok: false, status: 400, code: 'e2ee-bad-envelope', extra: { reason: 'missing x-dsh-key-id' } });
  assert.equal(open({ ...req, headers: { ...req.headers, 'x-dsh-key-id': 'ffffffffffffffff' } }).code, 'e2ee-unknown-device');
  assert.equal(open({ ...req, headers: { ...req.headers, 'x-dsh-sig': '' } }).code, 'e2ee-bad-envelope');
  assert.equal(open({ ...req, headers: { ...req.headers, 'x-dsh-nonce': '' } }).code, 'e2ee-bad-envelope');

  const tamperedBody = Buffer.from(req.rawBody);
  const pos = tamperedBody.indexOf(Buffer.from('"c":"')) + 5;
  tamperedBody[pos] = tamperedBody[pos] === 65 ? 66 : 65;
  assert.equal(open({ ...req, rawBody: tamperedBody }).code, 'e2ee-bad-signature', 'changing ciphertext bytes must break the signature');
  assert.equal(open({ ...req, query: '?other=1' }).code, 'e2ee-bad-signature', 'changing query must break the signature');
  assert.equal(open({ ...req, headers: { ...req.headers, 'x-dsh-key-id': '0011223344556678' } }).code, 'e2ee-unknown-device');
});

test('clock skew is rejected after signature verification and reports serverTime', () => {
  const old = signedRequest({ ts: TS - TS_WINDOW_MS - 1 });
  const out = open(old);
  assert.deepEqual(out, { ok: false, status: 400, code: 'e2ee-clock-skew', extra: { serverTime: TS } });
  const future = open(signedRequest({ ts: TS + TS_WINDOW_MS + 1 }));
  assert.equal(future.code, 'e2ee-clock-skew');
  assert.equal(open(signedRequest({ ts: TS - TS_WINDOW_MS })).ok, true, 'exact window boundary is accepted');
});

test('POST nonce replay is rejected; a new nonce succeeds', () => {
  const replay = createReplayCache({ now: () => TS });
  const req = signedRequest({ method: 'POST', plain: { a: 1 } });
  assert.equal(open(req, { replay }).ok, true);
  assert.deepEqual(open(req, { replay }), { ok: false, status: 409, code: 'e2ee-replay' });
  assert.equal(open(signedRequest({ method: 'POST', nonce: 'VVVVVVVVVVVVVVVV', plain: { a: 2 } }), { replay }).ok, true);
});

test('replay cache evicts only entries older than the window', () => {
  let clock = 1000;
  const replay = createReplayCache({ now: () => clock });
  replay.remember(KEY_ID, 'n1', 1000);
  assert.equal(replay.has(KEY_ID, 'n1'), true);
  assert.equal(replay.has('other-key', 'n1'), false);
  assert.equal(replay.remember(KEY_ID, 'n1', 1000), false);
  clock = 1000 + TS_WINDOW_MS;
  assert.equal(replay.has(KEY_ID, 'n1'), true);
  clock += 1;
  assert.equal(replay.has(KEY_ID, 'n1'), false);
  assert.equal(replay.size(), 0);
});

test('malformed or undecryptable envelopes fail closed', () => {
  const nonJson = signedRequest({ method: 'POST', rawBody: Buffer.from('not-json') });
  assert.deepEqual(open(nonJson), { ok: false, status: 400, code: 'e2ee-bad-envelope' });
  const wrongVersion = signedRequest({ method: 'POST', rawBody: Buffer.from(JSON.stringify({ v: 1, c: 'AAAA' })) });
  assert.equal(open(wrongVersion).code, 'e2ee-bad-envelope');
  const missingC = signedRequest({ method: 'POST', rawBody: Buffer.from(JSON.stringify({ v: 2 })) });
  assert.equal(open(missingC).code, 'e2ee-bad-envelope');

  const underWrongAad = P.seal(KEYS.up, Buffer.from('{"a":1}'), P.upAad('POST', '/api/mobile/v1/other'));
  const wrongAad = signedRequest({ method: 'POST', rawBody: Buffer.from(JSON.stringify({ v: 2, c: P.base64(underWrongAad) })) });
  assert.deepEqual(open(wrongAad), { ok: false, status: 400, code: 'e2ee-decrypt-failed' });

  const underDownKey = P.seal(KEYS.down, Buffer.from('{"a":1}'), P.upAad('POST', PATH));
  const wrongDirection = signedRequest({ method: 'POST', rawBody: Buffer.from(JSON.stringify({ v: 2, c: P.base64(underDownKey) })) });
  assert.equal(open(wrongDirection).code, 'e2ee-decrypt-failed');

  const notJsonPlain = P.seal(KEYS.up, Buffer.from('not json at all'), P.upAad('POST', PATH));
  const badPlain = signedRequest({ method: 'POST', rawBody: Buffer.from(JSON.stringify({ v: 2, c: P.base64(notJsonPlain) })) });
  assert.deepEqual(open(badPlain), { ok: false, status: 400, code: 'e2ee-bad-envelope' });
});

test('optional X-Dsh-Params decrypts with the request nonce and wrong params fail closed', () => {
  const params = { path: '/Users/x/project', query: '日志' };
  const sealed = P.seal(KEYS.up, Buffer.from(JSON.stringify(params)), P.paramsAad(TS, NONCE));
  const req = signedRequest({ method: 'GET', extraHeaders: { 'x-dsh-params': P.base64(sealed) } });
  const out = open(req);
  assert.equal(out.ok, true);
  assert.deepEqual(out.params, params);

  const bad = signedRequest({ method: 'GET', extraHeaders: { 'x-dsh-params': P.base64(Buffer.alloc(40, 1)) } });
  assert.deepEqual(open(bad), { ok: false, status: 400, code: 'e2ee-decrypt-failed' });

  const wrongNonceSeal = P.seal(KEYS.up, Buffer.from(JSON.stringify(params)), P.paramsAad(TS, 'OTHER'));
  const wrong = signedRequest({ method: 'GET', extraHeaders: { 'x-dsh-params': P.base64(wrongNonceSeal) } });
  assert.equal(open(wrong).code, 'e2ee-decrypt-failed');
});

test('pair throttle blocks a key after max failures until the window passes', () => {
  let clock = 10_000;
  const throttle = createPairThrottle({ now: () => clock, maxFailures: 2, windowMs: 1000 });
  assert.deepEqual(throttle.check('192.168.0.20'), { allowed: true });
  throttle.fail('192.168.0.20');
  assert.deepEqual(throttle.check('192.168.0.20'), { allowed: true });
  throttle.fail('192.168.0.20');
  assert.deepEqual(throttle.check('192.168.0.20'), { allowed: false, retryAfterSec: 1 });
  assert.deepEqual(throttle.check('192.168.0.21'), { allowed: true });
  clock = 11_000;
  assert.deepEqual(throttle.check('192.168.0.20'), { allowed: true });
  throttle.fail('192.168.0.20');
  throttle.clear('192.168.0.20');
  assert.deepEqual(throttle.check('192.168.0.20'), { allowed: true });
});
