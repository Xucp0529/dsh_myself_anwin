import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as P from '../lib/protocol.js';

const vectorFile = new URL('../../dsh-mobile-plugin-app-v0.5.201/test/e2ee-vectors.json', import.meta.url);
const vectors = JSON.parse(readFileSync(vectorFile, 'utf8'));
const { inputs, expect } = vectors;
const hex = (name) => Buffer.from(expect[name], 'hex');
const utf8 = (text) => Buffer.from(text, 'utf8');
const ticket = Buffer.from(inputs.ticket, 'hex');
const deviceKey = Buffer.from(inputs.deviceKey, 'hex');
const keys = { up: hex('keyUp'), down: hex('keyDown'), sig: hex('keySig') };
const requestNonce = P.base64Url(Buffer.from(inputs.bodyNonce, 'hex'));

function assertThrows(fn, pattern) {
  assert.throws(fn, pattern ? { message: pattern } : undefined);
}

test('vector fixture is the untouched protocol v2 vector', () => {
  assert.equal(vectors.proto, 2);
  assert.equal(inputs.instanceId, 'a1b2c3d4');
  assert.equal(expect.keyUp.length, 64);
});

test('pair and session key derivation match the vector byte for byte', () => {
  const pairKey = P.derivePairKey(ticket, inputs.instanceId);
  assert.equal(pairKey.toString('hex'), expect.pairKey);

  const derived = P.deriveSessionKeys(deviceKey);
  assert.equal(derived.up.toString('hex'), expect.keyUp);
  assert.equal(derived.down.toString('hex'), expect.keyDown);
  assert.equal(derived.sig.toString('hex'), expect.keySig);
  assert.notDeepEqual(derived.up, derived.down);
});

test('strict encodings round trip and reject non-canonical forms', () => {
  const nonce = Buffer.alloc(12, 0x44);
  assert.equal(P.base64Url(nonce), 'RERERERERERERERE');
  assert.deepEqual(P.decodeBase64Url('RERERERERERERERE'), nonce);
  assert.equal(P.base64(nonce), 'RERERERERERERERE');
  assert.equal(P.base64(Buffer.from([0x66])), 'Zg==');
  assert.deepEqual(P.decodeBase64('Zg=='), Buffer.from([0x66]));

  for (const bad of ['!!', 'AB', 'Zg==', 'RERERERERERERERE=', 'A', 'a b']) {
    assertThrows(() => P.decodeBase64Url(bad));
  }
  for (const bad of ['AA*A', 'Zg', 'Zg=', 'Zg===', 'A']) {
    assertThrows(() => P.decodeBase64(bad));
  }
  assert.throws(() => P.derivePairKey(Buffer.alloc(31), inputs.instanceId));
  assert.throws(() => P.deriveSessionKeys(Buffer.alloc(31)));
  assert.throws(() => P.deriveSessionKeys(Buffer.alloc(33)));
});

test('AAD strings match the host byte layout', () => {
  assert.equal(P.pairAad('a1b2c3d4'), 'pair|v2|a1b2c3d4');
  assert.equal(P.upAad('POST', '/api/mobile/v1/session/send'), 'v2|up|POST|/api/mobile/v1/session/send');
  assert.equal(
    P.downAad('POST', '/api/mobile/v1/session/send', 1761292800123, 'RERERERERERERERE'),
    'v2|down|POST|/api/mobile/v1/session/send|1761292800123|RERERERERERERERE',
  );
  assert.equal(
    P.sseAad('/api/mobile/v1/session/stream', 1761292800123, 'abc', 7),
    'v2|down|sse|/api/mobile/v1/session/stream|1761292800123|abc|7',
  );
  assert.equal(P.fileAad('session/attachment', 'nonce', 2), 'v2|down|file|session/attachment|nonce|2');
  assert.equal(P.paramsAad(1761292800123, 'RERERERERERERERE'), 'v2|params|1761292800123|RERERERERERERERE');
});

test('all four AEAD vectors match byte for byte and open back to the plaintext', () => {
  const pairKey = P.derivePairKey(ticket, inputs.instanceId);

  const pairSealed = P.sealWithNonce(
    pairKey,
    Buffer.from(inputs.pairNonce, 'hex'),
    utf8(inputs.pairPlain),
    P.pairAad(inputs.instanceId),
  );
  assert.equal(pairSealed.toString('hex'), expect.pairSealed);
  assert.equal(P.open(pairKey, pairSealed, P.pairAad(inputs.instanceId)).toString('utf8'), inputs.pairPlain);

  const upAad = P.upAad(inputs.requestMethod, inputs.requestPath);
  const upSealed = P.sealWithNonce(keys.up, Buffer.from(inputs.bodyNonce, 'hex'), utf8(inputs.bodyPlain), upAad);
  assert.equal(upSealed.toString('hex'), expect.upSealed);
  assert.deepEqual(P.open(keys.up, upSealed, upAad), utf8(inputs.bodyPlain));

  const downAad = P.downAad(inputs.requestMethod, inputs.requestPath, inputs.requestTs, requestNonce);
  const downSealed = P.sealWithNonce(keys.down, Buffer.from(inputs.downNonce, 'hex'), utf8(inputs.responsePlain), downAad);
  assert.equal(downSealed.toString('hex'), expect.downSealed);
  assert.equal(P.open(keys.down, downSealed, downAad).toString('utf8'), inputs.responsePlain);

  const paramsAad = P.paramsAad(inputs.requestTs, requestNonce);
  const paramsSealed = P.sealWithNonce(keys.up, Buffer.from(inputs.paramsNonce, 'hex'), utf8(inputs.paramsPlain), paramsAad);
  assert.equal(paramsSealed.toString('hex'), expect.paramsSealed);
  assert.equal(P.open(keys.up, paramsSealed, paramsAad).toString('utf8'), inputs.paramsPlain);
});

test('AEAD rejects tampered, misdirected, mis-authenticated or truncated input', () => {
  const upAad = P.upAad(inputs.requestMethod, inputs.requestPath);
  const sealed = hex('upSealed');
  const flippedTag = Buffer.from(sealed);
  flippedTag[flippedTag.length - 1] ^= 1;
  assert.throws(() => P.open(keys.up, flippedTag, upAad));
  const flippedBody = Buffer.from(sealed);
  flippedBody[13] ^= 1;
  assert.throws(() => P.open(keys.up, flippedBody, upAad));
  assert.throws(() => P.open(keys.up, sealed, P.upAad('GET', inputs.requestPath)));
  assert.throws(() => P.open(keys.down, sealed, upAad));
  assert.throws(() => P.open(keys.up, sealed, ''));
  assert.throws(() => P.open(keys.up, sealed.subarray(0, 27), upAad));
  assert.throws(() => P.open(Buffer.alloc(31), sealed, upAad));
  assert.throws(() => P.sealWithNonce(Buffer.alloc(31), Buffer.alloc(12), Buffer.alloc(0), ''));
  assert.throws(() => P.sealWithNonce(keys.up, Buffer.alloc(11), Buffer.alloc(0), ''));
  assert.throws(() => P.sealWithNonce(keys.up, Buffer.alloc(13), Buffer.alloc(0), ''));
});

test('random-nonce seal embeds a fresh nonce and handles empty plaintext', () => {
  const aad = P.upAad('GET', '/api/mobile/v1/status');
  const empty = P.seal(keys.up, Buffer.alloc(0), aad);
  assert.equal(empty.length, 12 + 16);
  assert.deepEqual(P.open(keys.up, empty, aad), Buffer.alloc(0));

  const a = P.seal(keys.up, Buffer.from('hello'), aad);
  const b = P.seal(keys.up, Buffer.from('hello'), aad);
  assert.equal(a.length, 12 + 5 + 16);
  assert.notDeepEqual(a.subarray(0, 12), b.subarray(0, 12));
  assert.equal(P.open(keys.up, a, aad).toString(), 'hello');
});

test('canonical string, signature and verification match the vector', () => {
  const bodyBytes = utf8(`{"v":2,"c":"${P.base64(hex('upSealed'))}"}`);
  const canonical = P.canonicalString({
    method: inputs.requestMethod,
    path: inputs.requestPath,
    query: inputs.requestQuery,
    ts: inputs.requestTs,
    nonce: requestNonce,
    bodyBytes,
  });
  assert.equal(canonical, expect.canonical);
  assert.equal(P.sign(keys.sig, canonical), expect.signature);
  assert.equal(P.verifySignature(keys.sig, canonical, expect.signature), true);

  assert.equal(
    P.canonicalString({
      method: 'post',
      path: inputs.requestPath,
      query: inputs.requestQuery,
      ts: inputs.requestTs,
      nonce: requestNonce,
      bodyBytes,
    }),
    expect.canonical,
  );
  assert.equal(
    P.canonicalString({ method: 'GET', path: '/api/mobile/v1/health', query: '', ts: 0, nonce: 'n', bodyBytes: Buffer.alloc(0) }),
    'v2\nGET\n/api/mobile/v1/health\n\n0\nn\n' +
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  const q1 = P.canonicalString({ method: 'GET', path: '/api/mobile/v1/sessions', query: '?b=2&a=1', ts: 1, nonce: 'n', bodyBytes: Buffer.alloc(0) });
  const q2 = P.canonicalString({ method: 'GET', path: '/api/mobile/v1/sessions', query: '?a=1&b=2', ts: 1, nonce: 'n', bodyBytes: Buffer.alloc(0) });
  assert.ok(q1.includes('\n?b=2&a=1\n'));
  assert.notEqual(q1, q2);
});

test('verification rejects tampering, wrong keys, malformed and wrong-length signatures', () => {
  const canonical = expect.canonical;
  const signature = expect.signature;
  assert.equal(P.verifySignature(keys.sig, canonical + 'x', signature), false);
  assert.equal(P.verifySignature(keys.up, canonical, signature), false);
  assert.equal(P.verifySignature(keys.sig, canonical, P.sign(keys.up, canonical)), false);
  assert.equal(P.verifySignature(keys.sig, canonical, '!!'), false);
  assert.equal(P.verifySignature(keys.sig, canonical, P.base64Url(Buffer.alloc(31, 0x11))), false);
  assert.equal(P.verifySignature(keys.sig, canonical, P.base64Url(Buffer.alloc(33, 0x11))), false);
  assert.equal(P.verifySignature(keys.sig, canonical, ''), false);
  assert.equal(P.verifySignature(keys.sig, canonical, signature + '='), false);
  assert.throws(() => P.sign(Buffer.alloc(31), canonical));
});
