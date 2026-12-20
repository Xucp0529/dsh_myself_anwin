import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLanHost } from '../lib/host.js';

const silent = { info() {}, warn() {}, error() {} };
const INTERFACES = {
  WLAN: [{ address: '192.168.0.101', family: 'IPv4', internal: false, netmask: '255.255.255.0' }],
  Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' }],
};

function hostInTemp(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-host-test-'));
  const host = createLanHost({ dataDir: dir, logger: silent, networkInterfaces: () => INTERFACES, retryDelays: [5, 5], ...options });
  t.after(async () => {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

function occupyLoopbackPort(t) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(() => done())));
      resolve({ server, port: server.address().port });
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('candidates list private interfaces; no chosen address means needs-address and no listener', async (t) => {
  const host = hostInTemp(t);
  assert.deepEqual(host.candidates(), [{ name: 'WLAN', address: '192.168.0.101', netmask: '255.255.255.0' }]);
  const state = await host.start();
  assert.equal(state.state, 'needs-address');
  assert.equal(state.address, null);
  assert.equal(state.port, null);
  assert.equal(state.url, null);
  assert.equal(state.error, null);
  assert.deepEqual(host.pairing().urls, []);
});

test('public, loopback-by-default and unassigned addresses are rejected without listening', async (t) => {
  const publicHost = hostInTemp(t, { bindAddressOverride: '8.8.8.8' });
  const s1 = await publicHost.start();
  assert.equal(s1.state, 'error');
  assert.match(s1.error, /private IPv4/i);
  assert.equal(s1.port, null);

  const loopbackHost = hostInTemp(t, { bindAddressOverride: '127.0.0.1' });
  const s2 = await loopbackHost.start();
  assert.equal(s2.state, 'error');
  assert.match(s2.error, /private IPv4/i);
  assert.equal(s2.port, null);

  const unassignedHost = hostInTemp(t, { bindAddressOverride: '10.99.99.99', allowLoopbackForTests: true });
  const s3 = await unassignedHost.start();
  assert.equal(s3.state, 'error');
  assert.match(s3.error, /not assigned/i);
  assert.equal(s3.port, null);
});

test('explicit test loopback binds only that address, starts and stops cleanly; pairing payload reflects state', async (t) => {
  const host = hostInTemp(t, { bindAddressOverride: '127.0.0.1', allowLoopbackForTests: true, portOverride: 0 });
  const state = await host.start();
  assert.equal(state.state, 'listening');
  assert.equal(state.address, '127.0.0.1');
  assert.ok(state.port > 0 && state.port <= 65535);
  assert.equal(state.url, `http://127.0.0.1:${state.port}`);
  const pairing = host.pairing();
  assert.equal(pairing.instanceId, state.instanceId);
  assert.equal(pairing.name, state.name);
  assert.deepEqual(pairing.urls, [state.url]);
  assert.match(pairing.ticket, /^[A-Za-z0-9_-]{43}$/);

  const again = await host.start();
  assert.equal(again.port, state.port);
  const stopped = await host.stop();
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.port, null);
  assert.equal(stopped.url, null);
  await host.stop();
});

test('auto port mode retries, then switches to an available port and persists it', async (t) => {
  const occupied = await occupyLoopbackPort(t);
  const host = hostInTemp(t, { bindAddressOverride: '127.0.0.1', allowLoopbackForTests: true });
  host.config.update({ lanBindAddress: '192.168.0.101', lanPort: occupied.port, lanPortFixed: false });
  const state = await host.start();
  assert.equal(state.state, 'listening');
  assert.notEqual(state.port, occupied.port);
  assert.ok(state.port >= 1024);
  assert.equal(host.config.get().lanPort, state.port, 'actual port is written back in auto mode');
  assert.equal(host.pairing().urls[0], `http://127.0.0.1:${state.port}`);
});

test('fixed port mode fails with a clear error and does not switch or overwrite the configured port', async (t) => {
  const occupied = await occupyLoopbackPort(t);
  const host = hostInTemp(t, { bindAddressOverride: '127.0.0.1', allowLoopbackForTests: true });
  host.config.update({ lanBindAddress: '192.168.0.101', lanPort: occupied.port, lanPortFixed: true });
  const state = await host.start();
  assert.equal(state.state, 'error');
  assert.match(state.error, /固定|占用/);
  assert.equal(state.port, null);
  assert.equal(host.config.get().lanPort, occupied.port);
  await sleep(20);
});

test('a failed start can be retried after freeing the fixed port', async (t) => {
  const occupied = await occupyLoopbackPort(t);
  const host = hostInTemp(t, { bindAddressOverride: '127.0.0.1', allowLoopbackForTests: true });
  host.config.update({ lanBindAddress: '192.168.0.101', lanPort: occupied.port, lanPortFixed: true });
  assert.equal((await host.start()).state, 'error');
  await new Promise((done) => occupied.server.close(() => done()));
  await sleep(20);
  const state = await host.start();
  assert.equal(state.state, 'listening');
  assert.equal(state.port, occupied.port);
  assert.equal(host.config.get().lanPort, occupied.port);
});
