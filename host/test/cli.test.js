import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../bin/dsh-lan-host.js';

const INTERFACES = {
  WLAN: [{ address: '192.168.0.101', family: 'IPv4', internal: false, netmask: '255.255.255.0' }],
  Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true, netmask: '255.0.0.0' }],
};

function capture() {
  let text = '';
  return { get text() { return text; }, write(chunk) { text += String(chunk); return true; } };
}

function withHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lan-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, env: { DSH_LAN_HOST_HOME: dir } };
}

test('init validates a real private interface, saves address/port/name and reports the config path', async (t) => {
  const { dir, env } = withHome(t);
  const out = capture();
  const err = capture();
  const code = await runCli(['init', '--address', '192.168.0.101', '--port', '52001', '--fixed', '--name', '书房电脑'], {
    env, interfaces: () => INTERFACES, stdout: out, stderr: err,
  });
  assert.equal(code, 0, err.text);
  assert.match(out.text, /192\.168\.0\.101:52001/);
  assert.equal(err.text, '');

  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.equal(config.lanBindAddress, '192.168.0.101');
  assert.equal(config.lanPort, 52001);
  assert.equal(config.lanPortFixed, true);
  assert.equal(config.name, '书房电脑');
  assert.equal(config.lanBindAddress, '192.168.0.101');
});

test('init rejects public, loopback or unassigned addresses and prints candidates', async (t) => {
  const { dir, env } = withHome(t);
  for (const address of ['8.8.8.8', '127.0.0.1', '10.0.0.99', '0.0.0.0']) {
    const out = capture();
    const err = capture();
    const code = await runCli(['init', '--address', address], { env, interfaces: () => INTERFACES, stdout: out, stderr: err });
    assert.equal(code, 1, address);
    assert.match(err.text, /private IPv4|not assigned/i);
    assert.match(err.text, /192\.168\.0\.101/, 'available private candidates are listed');
    const configPath = join(dir, 'config.json');
    if (existsSync(configPath)) {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      assert.equal(config.lanBindAddress, '', 'rejected init leaves the stored address empty');
    }
  }
});

test('init rejects missing/invalid arguments', async (t) => {
  const { env } = withHome(t);
  assert.equal(await runCli(['init'], { env, interfaces: () => INTERFACES, stdout: capture(), stderr: capture() }), 2);
  assert.equal(await runCli(['init', '--address', '192.168.0.101', '--port', '80'], { env, interfaces: () => INTERFACES, stdout: capture(), stderr: capture() }), 2);
  assert.equal(await runCli(['bogus'], { env, interfaces: () => INTERFACES, stdout: capture(), stderr: capture() }), 2);
});

test('run without a chosen address exits 2 and lists candidates instead of listening', async (t) => {
  const { env } = withHome(t);
  const out = capture();
  const err = capture();
  const code = await runCli(['run'], { env, interfaces: () => INTERFACES, stdout: out, stderr: err });
  assert.equal(code, 2);
  assert.match(err.text, /192\.168\.0\.101/);
  assert.match(err.text, /init --address/);
});

test('help exits 0 and documents init/run', async () => {
  const out = capture();
  const code = await runCli(['--help'], { env: {}, interfaces: () => INTERFACES, stdout: out, stderr: capture() });
  assert.equal(code, 0);
  assert.match(out.text, /init/);
  assert.match(out.text, /run/);
});
