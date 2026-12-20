import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateIpv4, listLanCandidates, assertBindablePrivateIpv4 } from '../lib/lan-network.js';

test('RFC1918 IPv4 ranges are private; loopback, link-local, CGNAT and public are not', () => {
  for (const address of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.254', '192.168.0.101', '192.168.255.254']) {
    assert.equal(isPrivateIpv4(address), true, address);
  }
  for (const address of ['127.0.0.1', '169.254.1.1', '100.64.0.1', '172.15.255.255', '172.32.0.1', '192.169.1.1', '8.8.8.8', '0.0.0.0', '::1', 'not-an-ip', '', null, undefined, '192.168.1.256']) {
    assert.equal(isPrivateIpv4(address), false, String(address));
  }
});

const interfaces = {
  WLAN: [
    { address: '192.168.0.101', family: 'IPv4', internal: false, netmask: '255.255.255.0' },
    { address: 'fe80::1', family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::' },
  ],
  Ethernet: [
    { address: '10.1.2.3', family: 4, internal: false, netmask: '255.255.0.0' },
  ],
  Public: [
    { address: '203.0.113.7', family: 'IPv4', internal: false, netmask: '255.255.255.0' },
  ],
  Loopback: [
    { address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' },
  ],
};

test('candidate list contains only non-internal private IPv4 interface addresses', () => {
  assert.deepEqual(listLanCandidates(interfaces), [
    { name: 'WLAN', address: '192.168.0.101', netmask: '255.255.255.0' },
    { name: 'Ethernet', address: '10.1.2.3', netmask: '255.255.0.0' },
  ]);
  assert.deepEqual(listLanCandidates({}), []);
  assert.deepEqual(listLanCandidates(null), []);
});

test('binding requires an assigned private IPv4 address; loopback only for explicit tests', () => {
  assert.equal(assertBindablePrivateIpv4('192.168.0.101', { interfaces }), '192.168.0.101');
  assert.throws(() => assertBindablePrivateIpv4('8.8.8.8', { interfaces }), { code: 'NOT_PRIVATE_IPV4' });
  assert.throws(() => assertBindablePrivateIpv4('0.0.0.0', { interfaces }), { code: 'NOT_PRIVATE_IPV4' });
  assert.throws(() => assertBindablePrivateIpv4('127.0.0.1', { interfaces }), { code: 'NOT_PRIVATE_IPV4' });
  assert.throws(() => assertBindablePrivateIpv4('10.0.0.55', { interfaces }), { code: 'ADDRESS_NOT_ASSIGNED' });
  assert.throws(() => assertBindablePrivateIpv4('192.168.0.101', { interfaces: {} }), { code: 'ADDRESS_NOT_ASSIGNED' });
  assert.throws(() => assertBindablePrivateIpv4(null, { interfaces }), { code: 'NOT_PRIVATE_IPV4' });

  assert.equal(assertBindablePrivateIpv4('127.0.0.1', { interfaces, allowLoopback: true }), '127.0.0.1');
  assert.equal(assertBindablePrivateIpv4('192.168.0.101', { interfaces, allowLoopback: true }), '192.168.0.101');
  assert.throws(() => assertBindablePrivateIpv4('127.0.0.1', { interfaces: { Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: false }] }, allowLoopback: true }), { code: 'ADDRESS_NOT_ASSIGNED' });
});
