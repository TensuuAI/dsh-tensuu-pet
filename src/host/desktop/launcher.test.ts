import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BRIDGE_PREFIX } from '../../shared/constants.ts';
import type { HostLogger } from '../context.ts';
import { DesktopPetLauncher } from './launcher.ts';

const logger: HostLogger = {
  info() {},
  warn() {},
  error() {},
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPids(pidLog: string): number[] {
  try {
    return readFileSync(pidLog, 'utf8')
      .split('\n')
      .map((line) => Number(line))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch {
    return [];
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidCount(pidLog: string, count: number, timeoutMs: number): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = readPids(pidLog);
    if (pids.length >= count) return pids;
    await sleep(40);
  }
  return readPids(pidLog);
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error('等待条件超时');
}

async function withLauncher(
  helperSource: string,
  run: (launcher: DesktopPetLauncher, pidLog: string, packageRoot: string) => Promise<void>,
): Promise<void> {
  const packageRoot = mkdtempSync(join(tmpdir(), 'tensuu-launcher-'));
  const helperDir = join(packageRoot, 'runtime', 'electron-helper');
  mkdirSync(helperDir, { recursive: true });
  const pidLog = join(packageRoot, 'pids.log');
  writeFileSync(pidLog, '', 'utf8');
  writeFileSync(
    join(helperDir, 'main.js'),
    `require('node:fs').appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');\n${helperSource}`,
    'utf8',
  );

  const previousElectron = process.env.DSH_TENSUU_PET_ELECTRON;
  const previousDisplay = process.env.DISPLAY;
  process.env.DSH_TENSUU_PET_ELECTRON = process.execPath;
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) process.env.DISPLAY = ':99';

  const launcher = new DesktopPetLauncher({
    logger,
    packageRoot,
    handshakeTimeoutMs: 250,
    windowTimeoutMs: 250,
    handleRoute: async () => ({ status: 200, body: '{}' }),
  });
  try {
    launcher.start();
    await run(launcher, pidLog, packageRoot);
  } finally {
    await launcher.stop();
    if (previousElectron === undefined) delete process.env.DSH_TENSUU_PET_ELECTRON;
    else process.env.DSH_TENSUU_PET_ELECTRON = previousElectron;
    if (previousDisplay === undefined) delete process.env.DISPLAY;
    else process.env.DISPLAY = previousDisplay;
    rmSync(packageRoot, { recursive: true, force: true });
  }
}

describe('DesktopPetLauncher handshake recovery', () => {
  it('restarts the helper after the handshake timeout', async () => {
    await withLauncher('setInterval(() => {}, 1000);\n', async (_launcher, pidLog) => {
      const pids = await waitForPidCount(pidLog, 2, 4_000);
      assert.ok(pids.length >= 2, `握手超时后应重新拉起 helper，实际 pid=${pids.join(',')}`);
      assert.equal(pidAlive(pids[0]!), false);
    });
  });

  it('does not restart a standby helper after the handshake deadline', async () => {
    await withLauncher(
      `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');\nsetInterval(() => {}, 1000);\n`,
      async (launcher, pidLog) => {
        const started = await waitForPidCount(pidLog, 1, 2_000);
        assert.equal(started.length, 1);
        await sleep(700);
        const pids = readPids(pidLog);
        assert.equal(pids.length, 1);
        assert.equal(pidAlive(pids[0]!), true);
        assert.equal(launcher.isRunning(), false);
      },
    );
  });

  it('restarts when takeover does not send bridge ready', async () => {
    await withLauncher(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (_launcher, pidLog) => {
        const pids = await waitForPidCount(pidLog, 2, 4_000);
        assert.ok(pids.length >= 2, `接管后握手超时应当重启，实际 pid=${pids.join(',')}`);
        assert.equal(pidAlive(pids[0]!), false);
      },
    );
  });

  it('keeps the helper after takeover reports bridge ready and a visible window', async () => {
    await withLauncher(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `  process.stdout.write(${JSON.stringify(`${BRIDGE_PREFIX}${JSON.stringify({ type: 'ready', port: 9 })}`)} + '\\n');`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ visible: true, loaded: true, bounds: { x: 0, y: 0, width: 440, height: 610 } }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (launcher, pidLog) => {
        const started = await waitForPidCount(pidLog, 1, 2_000);
        assert.equal(started.length, 1);
        await sleep(700);
        const pids = readPids(pidLog);
        assert.equal(pids.length, 1);
        assert.equal(pidAlive(pids[0]!), true);
        assert.equal(launcher.isRunning(), true);
      },
    );
  });
});

describe('DesktopPetLauncher control', () => {
  it('把控制动作经鉴权 HTTP 发给已就绪 helper，并拒绝非法动作', async () => {
    const source = [
      `const http = require('node:http');`,
      `const fs = require('node:fs');`,
      `const path = require('node:path');`,
      `const log = path.join(__dirname, 'controls.jsonl');`,
      `const server = http.createServer((req, res) => {`,
      `  const chunks = [];`,
      `  req.on('data', (chunk) => chunks.push(chunk));`,
      `  req.on('end', () => {`,
      `    if (req.method === 'POST' && req.url === '/control') {`,
      `      const raw = Buffer.concat(chunks).toString('utf8');`,
      `      fs.appendFileSync(log, JSON.stringify({ tokenOk: req.headers['x-pet-token'] === process.env.DSH_TENSUU_PET_BRIDGE_TOKEN, body: raw }) + '\\n');`,
      `      res.writeHead(200, { 'content-type': 'application/json' });`,
      `      res.end(JSON.stringify({ ok: true, delivery: JSON.parse(raw).action === 'card' ? 'dispatched' : 'applied' }));`,
      `      return;`,
      `    }`,
      `    if (req.method === 'POST' && req.url === '/quit') {`,
      `      res.writeHead(200);`,
      `      res.end('ok');`,
      `      setImmediate(() => process.exit(0));`,
      `      return;`,
      `    }`,
      `    res.writeHead(404);`,
      `    res.end();`,
      `  });`,
      `});`,
      `server.listen(0, '127.0.0.1', () => {`,
      `  const port = server.address().port;`,
      `  process.stdout.write(${JSON.stringify(BRIDGE_PREFIX)} + JSON.stringify({ type: 'ready', port }) + '\\n');`,
      `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ visible: true, loaded: true, bounds: { x: 0, y: 0, width: 440, height: 720 } }) + '\\n');`,
      `});`,
    ].join('\n');
    await withLauncher(source, async (launcher, _pidLog, packageRoot) => {
      await waitFor(() => launcher.isRunning(), 4_000);
      assert.deepEqual(await launcher.control('card'), { ok: true, delivery: 'dispatched' }, 'card 只确认派发');
      assert.deepEqual(await launcher.control('reset'), { ok: true, delivery: 'applied' }, 'reset 已执行');
      const invalid = await launcher.control('bogus');
      assert.equal(invalid.ok, false, '未知动作不应成功');
      if (!invalid.ok) assert.equal(invalid.error.code, 'invalid-action', '未知动作应返回 invalid-action');
      const logPath = join(packageRoot, 'runtime', 'electron-helper', 'controls.jsonl');
      const rows = readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { tokenOk: boolean; body: string });
      assert.equal(rows.length, 2, '只应发出两次有效控制请求');
      assert.deepEqual(
        rows.map((row) => JSON.parse(row.body)),
        [{ action: 'card' }, { action: 'reset' }],
        '应按顺序发送动作',
      );
      assert.ok(
        rows.every((row) => row.tokenOk),
        '每次控制都应携带本实例桥令牌',
      );
    });
  });

  it('未启动时拒绝控制动作并给出明确错误码', async () => {
    const packageRoot = mkdtempSync(join(tmpdir(), 'tensuu-launcher-disabled-'));
    try {
      const launcher = new DesktopPetLauncher({
        logger,
        packageRoot,
        handleRoute: async () => ({ status: 200, body: '{}' }),
      });
      const result = await launcher.control('card');
      assert.equal(result.ok, false, '未启用启动器不应成功');
      if (!result.ok) assert.equal(result.error.code, 'launcher-disabled', '应返回 launcher-disabled');
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
    }
  });
});
