import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { openDeviceStore, DEFAULT_TTL_MS } from '../lib/devices.js';

const INSTANCE = 'a1b2c3d4';
const DEVICE_KEY = Buffer.alloc(32, 0x22).toString('base64url');

function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-devices-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'devices.json'), store: openDeviceStore(join(dir, 'devices.json'), options) };
}

test('issue returns a T1-shaped credential and stores only its hash', (t) => {
  let clock = 1_700_000_000_000;
  const { dir, file, store } = setup(t, { now: () => clock });
  const issued = store.issue({
    instanceId: INSTANCE,
    deviceKey: DEVICE_KEY,
    keyId: '0011223344556677',
    device: { deviceId: 'phone-1', name: 'Xiaomi 15', platform: 'android', osVersion: '4.0.0.0', appVersion: '0.1.0', evil: 'x'.repeat(1000), deviceKey: 'override' },
  });

  assert.equal(issued.deviceId, 'phone-1');
  assert.equal(issued.expiresAt, clock + DEFAULT_TTL_MS);
  assert.equal(issued.keyId, '0011223344556677');
  const match = /^a1b2c3d4\.(\d+)\.([A-Za-z0-9_-]{43})$/.exec(issued.credential);
  assert.ok(match);
  assert.equal(Number(match[1]), Math.floor(issued.expiresAt / 1000));
  assert.equal(Buffer.from(match[2], 'base64url').length, 32);

  const raw = readFileSync(file, 'utf8');
  assert.equal(raw.includes(issued.credential), false);
  assert.equal(raw.includes(match[2]), false);
  const row = JSON.parse(raw).devices[0];
  assert.equal(row.tokenHash.length, 64);
  assert.equal(row.deviceKey, DEVICE_KEY);
  assert.equal(row.keyId, '0011223344556677');
  assert.equal(row.name, 'Xiaomi 15');
  assert.equal(row.platform, 'android');
  assert.equal('evil' in row, false);
  assert.equal(row.deviceKey, DEVICE_KEY, 'device metadata must not override the real deviceKey');
  assert.deepEqual(readdirSync(dir), ['devices.json']);

  const found = store.lookupToken(issued.credential, INSTANCE);
  assert.ok(found);
  assert.equal(found.deviceId, 'phone-1');
  assert.equal(store.lookupToken(issued.credential, 'ffffffff'), null);
  assert.equal(store.lookupToken(issued.credential + 'x', INSTANCE), null);
  assert.equal(store.lookupToken('', INSTANCE), null);
  assert.equal(store.findByKeyId('0011223344556677', INSTANCE).deviceId, 'phone-1');
});

test('live lookup distinguishes active, expired and revoked records', (t) => {
  let clock = 10_000;
  const { store } = setup(t, { now: () => clock, ttlMs: 1000 });
  const issued = store.issue({ instanceId: INSTANCE, deviceKey: DEVICE_KEY, keyId: '0011223344556677', device: {} });
  const record = store.lookupToken(issued.credential, INSTANCE);
  assert.equal(store.isLive(record), true);
  assert.equal(issued.expiresAt, 11_000);
  assert.equal(issued.deviceId.length > 0, true, 'deviceId falls back to a generated id');

  clock = 11_000;
  assert.equal(store.isLive(record), false, 'expiry is exclusive at expiresAt');
  clock = 10_500;
  assert.equal(store.isLive(record), true);

  assert.equal(store.revoke(record), true);
  assert.equal(record.revokedAt, 10_500);
  assert.equal(store.revoke(record), false, 'second revoke is a no-op');
  assert.equal(store.isLive(record), false);
  assert.equal(store.lookupToken(issued.credential, INSTANCE).revokedAt, 10_500);
});

test('issued credentials survive reopening the device store', (t) => {
  const { file, store } = setup(t);
  const issued = store.issue({ instanceId: INSTANCE, deviceKey: DEVICE_KEY, keyId: '0011223344556677', device: { name: 'A' } });
  const reopened = openDeviceStore(file, {});
  assert.equal(reopened.lookupToken(issued.credential, INSTANCE).name, 'A');
  assert.equal(reopened.findByKeyId('0011223344556677', INSTANCE).deviceId, issued.deviceId);
});

test('credential issuance validates shapes and rejects keyId reuse', (t) => {
  const { store } = setup(t);
  const input = { instanceId: INSTANCE, deviceKey: DEVICE_KEY, keyId: '0011223344556677', device: {} };
  store.issue(input);
  assert.throws(() => store.issue({ ...input, deviceKey: Buffer.alloc(32, 0x23).toString('base64url') }), { code: 'KEY_ID_IN_USE' });
  assert.throws(() => store.issue({ ...input, keyId: '0011223344556677'.toUpperCase() }));
  assert.throws(() => store.issue({ ...input, keyId: 'short' }));
  assert.throws(() => store.issue({ ...input, keyId: '0011223344556688', deviceKey: 'not-a-key' }));
  assert.throws(() => store.issue({ ...input, keyId: '0011223344556688', deviceKey: Buffer.alloc(32, 0x22).toString('base64') }));
  assert.throws(() => store.issue({ ...input, keyId: '0011223344556688', instanceId: 'nope' }));
});

test('public list view never returns token hash, device key or credential material', (t) => {
  const { store } = setup(t);
  const issued = store.issue({ instanceId: INSTANCE, deviceKey: DEVICE_KEY, keyId: '0011223344556677', device: { name: 'A', platform: 'android' } });
  const rows = store.list(INSTANCE);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['createdAt', 'deviceId', 'expiresAt', 'keyId', 'lastSeenAt', 'name', 'platform', 'revoked', 'revokedAt'].sort());
  const raw = JSON.stringify(rows);
  assert.equal(raw.includes(issued.credential), false);
  assert.equal(raw.includes(DEVICE_KEY), false);
  assert.equal(raw.includes('tokenHash'), false);
  assert.equal('deviceKey' in rows[0], false);
  assert.deepEqual(store.list('ffffffff'), []);
});

test('corrupt or wrong-version device files are rejected without overwrite', (t) => {
  const { dir, file } = setup(t);
  writeFileSync(file, '{ broken');
  assert.throws(() => openDeviceStore(file));
  assert.equal(readFileSync(file, 'utf8'), '{ broken');
  writeFileSync(file, JSON.stringify({ version: 99, devices: [] }));
  assert.throws(() => openDeviceStore(file));
  assert.deepEqual(readdirSync(dir), ['devices.json']);
});
