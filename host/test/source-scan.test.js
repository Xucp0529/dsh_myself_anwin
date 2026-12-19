import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (/\.(?:js|mjs|cjs)$/.test(name)) out.push(full);
  }
  return out;
}

const runtimeFiles = [...filesUnder(join(root, 'lib')), ...filesUnder(join(root, 'bin'))];
const stripComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
const runtimeText = runtimeFiles.map((file) => stripComments(readFileSync(file, 'utf8'))).join('\n');

test('host package has zero third-party runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(pkg[key], undefined, `${key} must be absent`);
  }
  assert.equal(pkg.type, 'module');
  assert.match(pkg.dsh.bundle.patch, /cordis\.patch\.yml$/);
});

test('runtime imports are only allowed built-ins and local files', () => {
  const allowedBuiltins = new Set(['node:http', 'node:crypto', 'node:fs', 'node:os', 'node:path', 'node:url']);
  for (const file of runtimeFiles) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      const spec = match[1];
      if (spec.startsWith('.')) continue;
      assert.ok(allowedBuiltins.has(spec), `${file}: unexpected import ${spec}`);
    }
    assert.equal(/\bimport\s*\(/.test(source), false, `${file}: dynamic import is not allowed in runtime code`);
  }
});

test('runtime code contains no outbound HTTP/WebSocket client, public URL or relay/tunnel module', () => {
  for (const forbidden of [
    /node:https/, /node:net/, /node:dgram/, /node:tls/, /node:dns/,
    /\bfetch\s*\(/, /\bhttps\.request\b/, /\bhttp\.request\b/, /new\s+WebSocket\b/,
    /WebSocketServer/, /https:\/\//, /relayUrl/, /publicRelay/, /cloudflared/, /zeronews/i,
    /tailcat/i, /frpc/i, /p2p\b/i, /createServer.*upgrade/i,
  ]) {
    assert.equal(forbidden.test(runtimeText), false, `forbidden runtime pattern ${forbidden}`);
  }
  assert.ok(runtimeText.includes('candidate.listen(port, bindAddress)'), 'the only listen call uses the explicit bindAddress');
  assert.equal(runtimeText.includes("'0.0.0.0'"), false);
  assert.equal(runtimeText.includes("'::'"), false);
});
