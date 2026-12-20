import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as plugin from '../lib/index.js';

const silent = { info() {}, warn() {}, error() {} };

function fakeContext() {
  const effects = [];
  return {
    logger: silent,
    effects,
    effect(fn, label) {
      const dispose = fn();
      effects.push({ dispose, label });
      return dispose;
    },
    async dispose() {
      for (const { dispose } of effects.splice(0)) await dispose?.();
    },
  };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('plugin entry exports the Cordis contract surface', () => {
  assert.equal(plugin.name, 'dsh-lan-host');
  assert.ok(Array.isArray(plugin.inject));
  assert.equal(typeof plugin.apply, 'function');
});

test('apply starts the LAN server and the ctx.effect cleanup stops it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-plugin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = fakeContext();
  const host = plugin.apply(ctx, { dataDir: dir }, {
    allowLoopbackForTests: true,
    bindAddressOverride: '127.0.0.1',
    portOverride: 0,
    retryDelays: [5, 5],
    logger: silent,
  });
  await waitFor(() => host.status().state === 'listening', 'listening');
  assert.ok(host.status().port > 0);
  assert.equal(ctx.effects.length, 1);
  assert.match(ctx.effects[0].label, /dsh-lan-host/);

  await ctx.dispose();
  assert.equal(host.status().state, 'stopped');
  assert.equal(host.status().port, null);
});

test('apply without an address stays idle in needs-address and cleanup is still safe', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-plugin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = fakeContext();
  const host = plugin.apply(ctx, { dataDir: dir }, {
    networkInterfaces: () => ({ WLAN: [{ address: '192.168.0.101', family: 'IPv4', internal: false, netmask: '255.255.255.0' }] }),
    logger: silent,
  });
  await waitFor(() => host.status().state === 'needs-address', 'needs-address');
  assert.equal(host.status().port, null);
  assert.deepEqual(host.candidates().map((c) => c.address), ['192.168.0.101']);
  await ctx.dispose();
  assert.equal(host.status().state, 'stopped');
});

test('Cordis config cannot turn on the test-only loopback / override switches', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-plugin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = fakeContext();
  const host = plugin.apply(ctx, {
    dataDir: dir,
    allowLoopbackForTests: true,
    bindAddressOverride: '127.0.0.1',
    portOverride: 0,
    retryDelays: [5, 5],
    networkInterfaces: () => ({ Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' }] }),
  });
  await waitFor(() => host.status().state === 'needs-address', 'needs-address without operator-chosen address');
  assert.equal(host.status().port, null);
  await ctx.dispose();
  assert.equal(host.status().state, 'stopped');
});

test('apply logs and returns an error state for corrupt state instead of throwing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-plugin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'config.json'), '{ broken');
  const ctx = fakeContext();
  let host;
  assert.doesNotThrow(() => {
    host = plugin.apply(ctx, { dataDir: dir });
  });
  assert.equal(host.status().state, 'error');
  assert.match(host.status().error, /config|JSON/i);
  await ctx.dispose();
});
