import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultDataDir, openConfigStore, DEFAULT_LAN_PORT } from '../lib/config.js';

function tempFile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'config.json') };
}

test('data dir defaults follow DSH_LAN_HOST_HOME, DSH_HOME or ~/.dsh', () => {
  assert.equal(defaultDataDir({ env: { DSH_LAN_HOST_HOME: 'D:\\MyData' }, homedir: 'C:\\Users\\x' }), 'D:\\MyData');
  assert.equal(defaultDataDir({ env: { DSH_HOME: 'D:\\dshhome' }, homedir: 'C:\\Users\\x' }), join('D:\\dshhome', 'lan-host'));
  assert.equal(defaultDataDir({ env: {}, homedir: 'C:\\Users\\x' }), join('C:\\Users\\x', '.dsh', 'lan-host'));
});

test('first open creates a valid identity + ticket and persists it', (t) => {
  const { dir, file } = tempFile(t);
  let clock = 1_700_000_000_000;
  const store = openConfigStore(file, { now: () => clock, hostname: 'DESKTOP-TEST' });

  const first = store.get();
  assert.match(first.instanceId, /^[0-9a-f]{8}$/);
  assert.equal(first.name, 'DESKTOP-TEST');
  assert.equal(first.lanBindAddress, '');
  assert.equal(first.lanPort, DEFAULT_LAN_PORT);
  assert.equal(first.lanPortFixed, false);
  assert.match(first.pairingTicket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(first.pairingTicket, 'base64url').length, 32);
  assert.equal(first.createdAt, clock);
  assert.equal(first.lastPairedAt, null);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), first);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['config.json']);

  const reopened = openConfigStore(file, { now: () => clock + 1, hostname: 'OTHER' });
  assert.deepEqual(reopened.get(), first, 'identity is not regenerated on reopen');
});

test('update validates the patch, persists atomically and does not accept unknown keys', (t) => {
  const { dir, file } = tempFile(t);
  const store = openConfigStore(file, { hostname: 'TEST' });
  const updated = store.update({ lanBindAddress: '192.168.0.101', lanPort: 51999, lanPortFixed: true, name: '书房电脑' });
  assert.equal(updated.lanBindAddress, '192.168.0.101');
  assert.equal(updated.lanPort, 51999);
  assert.equal(updated.lanPortFixed, true);
  assert.equal(updated.name, '书房电脑');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), updated);
  assert.deepEqual(readdirSync(dir), ['config.json']);

  assert.throws(() => store.update({ lanPort: 80 }));
  assert.throws(() => store.update({ lanBindAddress: 'not-an-ip' }));
  assert.throws(() => store.update({ nonExistent: true }));
  assert.throws(() => store.update({ instanceId: 'aaaaaaaa' }), /immutable|change/i);
  assert.deepEqual(store.get(), updated, 'rejected patches leave the store untouched');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), updated);
});

test('rotateTicket produces a new ticket, records the pairing time and survives reload', (t) => {
  const { file } = tempFile(t);
  let clock = 5000;
  const store = openConfigStore(file, { now: () => clock, hostname: 'TEST' });
  const old = store.get().pairingTicket;
  clock = 9000;
  const next = store.rotateTicket(clock);
  assert.notEqual(next.pairingTicket, old);
  assert.match(next.pairingTicket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(next.lastPairedAt, 9000);
  assert.equal(next.lastTicketIssuedAt, 9000);
  assert.equal(openConfigStore(file, { now: () => clock, hostname: 'TEST' }).get().pairingTicket, next.pairingTicket);
});

test('corrupt config is rejected and left on disk untouched', (t) => {
  const { dir, file } = tempFile(t);
  writeFileSync(file, '{ broken', 'utf8');
  assert.throws(() => openConfigStore(file, { hostname: 'TEST' }), /JSON|config/i);
  assert.equal(readFileSync(file, 'utf8'), '{ broken');

  writeFileSync(file, JSON.stringify({ version: 1, instanceId: 'not-hex', name: 'x', lanBindAddress: '', lanPort: 51887, lanPortFixed: false, pairingTicket: 'x', createdAt: 1, lastPairedAt: null }), 'utf8');
  assert.throws(() => openConfigStore(file, { hostname: 'TEST' }), /config/i);
  assert.match(readFileSync(file, 'utf8'), /not-hex/);
  assert.deepEqual(readdirSync(dir), ['config.json']);

  mkdirSync(join(dir, 'fake-dir'), { recursive: true });
  assert.throws(() => openConfigStore(join(dir, 'fake-dir'), { hostname: 'TEST' }));
});
