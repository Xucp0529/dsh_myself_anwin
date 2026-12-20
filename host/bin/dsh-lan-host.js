#!/usr/bin/env node
import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultDataDir, openConfigStore } from '../lib/config.js';
import { createLanHost } from '../lib/host.js';
import { assertBindablePrivateIpv4, listLanCandidates } from '../lib/lan-network.js';

const USAGE = [
  '用法：',
  '  dsh-lan-host init --address <私网 IPv4> [--port 51887] [--fixed] [--name <电脑名>]',
  '  dsh-lan-host run',
  '',
  'init  选择并校验本机某张网卡上的私网 IPv4 地址，保存身份与端口配置。',
  'run   启动独立 LAN-only 宿主；只监听已选择的私网 IPv4 地址，不启动任何公网线路。',
  '',
  '环境变量 DSH_LAN_HOST_HOME 可指定配置目录（默认 ~/.dsh/lan-host）。',
  '',
].join('\n');

class UsageError extends Error {}

function parseInit(args) {
  let address = '';
  let port = null;
  let name = '';
  let fixed = false;
  let help = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--address') {
      address = args[++i] ?? '';
      if (!address) throw new UsageError('--address 需要一个私网 IPv4 地址');
    } else if (arg === '--port') {
      const raw = args[++i];
      port = Number(raw);
      if (raw === undefined || !Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new UsageError('--port 必须是 1024..65535 的整数');
      }
    } else if (arg === '--name') {
      name = args[++i] ?? '';
      if (!name) throw new UsageError('--name 需要一个值');
    } else if (arg === '--fixed') {
      fixed = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new UsageError(`未知参数：${arg}`);
    }
  }
  return { address, port, name, fixed, help };
}

function printCandidates(stream, candidates) {
  if (!candidates.length) {
    stream.write('未找到私网 IPv4 网卡地址（10/8、172.16/12、192.168/16）。\n');
    return;
  }
  stream.write('本机可选的私网 IPv4 地址：\n');
  for (const candidate of candidates) stream.write(`- ${candidate.name}：${candidate.address}\n`);
}

async function runInit(args, io) {
  let options;
  try {
    options = parseInit(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr.write(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  if (!options.address) {
    io.stderr.write('缺少 --address <私网 IPv4>\n');
    printCandidates(io.stderr, listLanCandidates(io.interfaces()));
    io.stderr.write('\n示例：dsh-lan-host init --address 192.168.0.101\n');
    return 2;
  }
  try {
    assertBindablePrivateIpv4(options.address, { interfaces: io.interfaces() });
  } catch (error) {
    io.stderr.write(`地址不可用：${error.message}\n`);
    printCandidates(io.stderr, listLanCandidates(io.interfaces()));
    return 1;
  }

  const dataDir = defaultDataDir({ env: io.env });
  const store = openConfigStore(join(dataDir, 'config.json'), {});
  try {
    const cfg = store.update({
      lanBindAddress: options.address,
      ...(options.port !== null ? { lanPort: options.port } : {}),
      ...(options.fixed ? { lanPortFixed: true } : {}),
      ...(options.name ? { name: options.name } : {}),
    });
    io.stdout.write(`已保存配置：${store.file}\n`);
    io.stdout.write(`监听地址：http://${cfg.lanBindAddress}:${cfg.lanPort}（仅此私网地址）\n`);
    io.stdout.write(`实例号：${cfg.instanceId}\n`);
    io.stdout.write('下一步：dsh-lan-host run（或在 DSH 中加载 dsh-lan-host 插件）。\n');
    return 0;
  } catch (error) {
    io.stderr.write(`保存配置失败：${error.message}\n`);
    return 2;
  }
}

async function runHost(args, io) {
  if (args.includes('--help') || args.includes('-h')) {
    io.stdout.write(USAGE);
    return 0;
  }
  if (args.length) {
    io.stderr.write(`run 不接受额外参数：${args.join(' ')}\n`);
    return 2;
  }
  const dataDir = defaultDataDir({ env: io.env });
  const log = {
    info: (message) => io.stdout.write(`${message}\n`),
    warn: (message) => io.stderr.write(`${message}\n`),
    error: (message) => io.stderr.write(`${message}\n`),
  };
  let host;
  try {
    host = createLanHost({ dataDir, networkInterfaces: io.interfaces, logger: log });
  } catch (error) {
    io.stderr.write(`启动失败：${error.message}\n`);
    return 1;
  }
  const state = await host.start();
  if (state.state === 'needs-address') {
    io.stderr.write('尚未选择局域网绑定地址。\n');
    printCandidates(io.stderr, host.candidates());
    io.stderr.write('请先运行：dsh-lan-host init --address <私网 IPv4>\n');
    await host.stop();
    return 2;
  }
  if (state.state !== 'listening') {
    io.stderr.write(`启动失败：${state.error || state.state}\n`);
    await host.stop();
    return 1;
  }

  io.stdout.write(`DSH LAN host 已监听 ${state.url}\n`);
  io.stdout.write(`实例号：${state.instanceId} 电脑名：${state.name}\n`);
  io.stdout.write('以下配对票据是一次性资格，等同于当前二维码内容，请勿发给不受信任的人：\n');
  io.stdout.write(`${JSON.stringify(host.pairing())}\n`);
  io.stdout.write('按 Ctrl+C 停止。\n');

  await new Promise((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      void host.stop().finally(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

/**
 * Testable CLI entry. Returns the process exit code.
 */
export async function runCli(argv, {
  env = process.env,
  interfaces = () => os.networkInterfaces(),
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const args = [...argv];
  if (!args.length || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    stdout.write(USAGE);
    return 0;
  }
  const command = args.shift();
  const io = { env, interfaces, stdout, stderr };
  if (command === 'init') return runInit(args, io);
  if (command === 'run') return runHost(args, io);
  stderr.write(`未知命令：${command}\n\n${USAGE}`);
  return 2;
}

const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  runCli(process.argv.slice(2))
    .then((code) => { if (code) process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`dsh-lan-host: ${error?.stack || error}\n`);
      process.exitCode = 1;
    });
}
