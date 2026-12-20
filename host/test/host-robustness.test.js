import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as P from '../lib/protocol.js';
import { createLanHost } from '../lib/host.js';

const BASE = '/api/mobile/v1';
const silent = { info() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hostInTemp(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-robust-'));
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

function occupy(t) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(() => done())));
      resolve({ server, port: server.address().port });
    });
  });
}

function pairRequest(host, identity = { deviceKey: randomBytes(32).toString('base64url'), keyId: randomBytes(8).toString('hex') }) {
  const pair = host.pairing();
  const pairKey = P.derivePairKey(Buffer.from(pair.ticket, 'base64url'), pair.instanceId);
  const plain = Buffer.from(JSON.stringify({ deviceKey: identity.deviceKey, keyId: identity.keyId, device: { name: 'repro' } }), 'utf8');
  return { body: { instanceId: pair.instanceId, sealed: P.base64(P.seal(pairKey, plain, P.pairAad(pair.instanceId))) }, identity, pairKey, instanceId: pair.instanceId };
}

function postPair(port, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body));
    const req = request(port, { method: 'POST', path: `${BASE}/pair`, headers: { 'content-type': 'application/json' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, raw: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

import http from 'node:http';
function request(port, options, onResponse) {
  return http.request({ host: '127.0.0.1', port, method: options.method, path: options.path, headers: options.headers }, onResponse);
}

test('ticket rotation failure is fail-closed: no 200, no issued credential, old ticket is still the only ticket', async (t) => {
  const host = hostInTemp(t);
  const state = await host.start();
  const built = pairRequest(host);
  const oldTicket = host.pairing().ticket;
  const originalRotate = host.config.rotateTicket;
  host.config.rotateTicket = () => { throw new Error('simulated disk full while rotating ticket'); };

  const failed = await postPair(state.port, built.body);
  assert.equal(failed.status, 500, `unexpected success: ${failed.raw.toString()}`);
  assert.equal(host.devices.list(state.instanceId).length, 0, 'no credential may be issued when the ticket could not be consumed');
  assert.equal(host.pairing().ticket, oldTicket);

  host.config.rotateTicket = originalRotate;
  const retried = await postPair(state.port, built.body);
  assert.equal(retried.status, 200, retried.raw.toString());
  assert.equal(host.devices.list(state.instanceId).length, 1);
  assert.notEqual(host.pairing().ticket, oldTicket, 'successful retry consumes and rotates the ticket');
  const secondDevice = pairRequest(host);
  const second = await postPair(state.port, secondDevice.body);
  assert.equal(second.status, 200);
  assert.equal(host.devices.list(state.instanceId).length, 2);
});

test('concurrent start calls share one listener and stop closes it', async (t) => {
  const host = hostInTemp(t);
  const [a, b] = await Promise.all([host.start(), host.start()]);
  assert.equal(a.state, 'listening');
  assert.equal(b.state, 'listening');
  assert.equal(a.port, b.port, 'concurrent start must not bind two listeners');
  const c = await host.start();
  assert.equal(c.port, a.port);
  const stopped = await host.stop();
  assert.equal(stopped.state, 'stopped');
  assert.equal(host.status().port, null);
});

test('stop while a start is pending cancels that start and leaves no listener behind', async (t) => {
  const occupied = await occupy(t);
  const host = hostInTemp(t, { retryDelays: [150, 150], portOverride: undefined });
  host.config.update({ lanBindAddress: '192.168.0.101', lanPort: occupied.port, lanPortFixed: false });
  const starting = host.start();
  await sleep(30);
  const stopped = await host.stop();
  assert.equal(stopped.state, 'stopped');
  const finished = await starting;
  assert.equal(finished.state, 'stopped');
  assert.equal(host.status().state, 'stopped');
  assert.equal(host.status().port, null);
  assert.equal(host.status().url, null);
  await sleep(450);
  assert.equal(host.status().state, 'stopped', 'a late start completion must not resurrect the listener');
  assert.equal(host.status().port, null);
});
