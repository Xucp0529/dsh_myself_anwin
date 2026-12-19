#!/usr/bin/env node
// Test-only bridge used by android/client's cross-language integration tests.
// It binds loopback with an ephemeral port; production CLI code never does this.
import { createLanHost } from '../../lib/host.js';

const dataDir = process.argv[2];
if (!dataDir) {
  process.stderr.write('usage: node lan-host-for-test.mjs <data-dir>\n');
  process.exit(2);
}

const silent = { info() {}, warn() {}, error() {} };
const host = createLanHost({
  dataDir,
  allowLoopbackForTests: true,
  bindAddressOverride: '127.0.0.1',
  portOverride: 0,
  retryDelays: [5, 5],
  logger: silent,
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    await host.stop();
  } finally {
    process.exit(0);
  }
}
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });

try {
  const state = await host.start();
  if (state.state !== 'listening') {
    process.stderr.write(`test host did not start: ${state.error || state.state}\n`);
    await host.stop();
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify({
    baseUrl: state.url,
    instanceId: state.instanceId,
    pairing: host.pairing(),
  })}\n`);
} catch (error) {
  process.stderr.write(`test host failed: ${error?.stack || error}\n`);
  await host.stop().catch(() => {});
  process.exit(1);
}
