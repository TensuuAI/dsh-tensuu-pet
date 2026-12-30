import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BRIDGE_PREFIX } from '../../shared/constants.ts';
import type { HostLogger } from '../context.ts';
import { HelperChild } from './helper-child.ts';

const logger: HostLogger = {
  info() {},
  warn() {},
  error() {},
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(20);
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`等待超时：${what}`);
}

function writeFakeHelper(dir: string, source: string): void {
  writeFileSync(join(dir, 'main.js'), source, 'utf8');
}

interface ControlRequestLog {
  readonly url: string;
  readonly method: string;
  readonly tokenOk: boolean;
  readonly body: string;
}

function readControlLog(helperDir: string): ControlRequestLog[] {
  try {
    return readFileSync(join(helperDir, 'control-requests.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ControlRequestLog);
  } catch {
    return [];
  }
}

function controlHelperSource(status: number, body: string): string {
  return [
    `const http = require('node:http');`,
    `const fs = require('node:fs');`,
    `const path = require('node:path');`,
    `const log = path.join(__dirname, 'control-requests.jsonl');`,
    `const server = http.createServer((req, res) => {`,
    `  const chunks = [];`,
    `  req.on('data', (chunk) => chunks.push(chunk));`,
    `  req.on('end', () => {`,
    `    if (req.method === 'POST' && req.url === '/control') {`,
    `      fs.appendFileSync(log, JSON.stringify({ url: req.url, method: req.method, tokenOk: req.headers['x-pet-token'] === process.env.DSH_TENSUU_PET_BRIDGE_TOKEN, body: Buffer.concat(chunks).toString('utf8') }) + '\\n');`,
    `      res.writeHead(${status}, { 'content-type': 'application/json' });`,
    `      res.end(${JSON.stringify(body)});`,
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
}

async function withHelper(
  source: string,
  run: (
    helper: HelperChild,
    exits: Array<{ code: number | null; signal: NodeJS.Signals | null }>,
    helperDir: string,
  ) => Promise<void>,
  options: { controlTimeoutMs?: number; handshakeTimeoutMs?: number; windowTimeoutMs?: number } = {},
): Promise<void> {
  const helperDir = mkdtempSync(join(tmpdir(), 'tensuu-helper-child-'));
  writeFakeHelper(helperDir, source);
  const exits: Array<{ code: number | null; signal: NodeJS.Signals | null }> = [];
  const helper = new HelperChild({
    electronBin: process.execPath,
    helperDir,
    logger,
    handshakeTimeoutMs: options.handshakeTimeoutMs ?? 250,
    windowTimeoutMs: options.windowTimeoutMs ?? 250,
    controlTimeoutMs: options.controlTimeoutMs,
    handleRoute: async () => ({ status: 200, body: '{}' }),
    onUnexpectedExit: (code, signal) => {
      exits.push({ code, signal });
    },
  });
  try {
    await run(helper, exits, helperDir);
  } finally {
    await helper.stop();
    rmSync(helperDir, { recursive: true, force: true });
  }
}

describe('HelperChild handshake timeout', () => {
  it('restarts when the helper never completes the bridge handshake', async () => {
    await withHelper('setInterval(() => {}, 1000);\n', async (helper, exits) => {
      await sleep(500);
      assert.equal(helper.isAlive(), false);
      assert.equal(exits.length, 1);
    });
  });

  it('keeps a standby helper alive after the handshake deadline', async () => {
    await withHelper(
      `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');\nsetInterval(() => {}, 1000);\n`,
      async (helper, exits) => {
        await sleep(500);
        assert.equal(helper.isAlive(), true);
        assert.equal(helper.isVisible(), false);
        assert.equal(exits.length, 0);
      },
    );
  });

  it('restarts when takeover never reaches bridge ready', async () => {
    await withHelper(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (helper, exits) => {
        await sleep(550);
        assert.equal(helper.isAlive(), false);
        assert.equal(exits.length, 1);
      },
    );
  });

  it('clears the takeover handshake timeout after bridge ready and a visible window', async () => {
    await withHelper(
      [
        `process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ standby: true, visible: false, loaded: false }) + '\\n');`,
        `setTimeout(() => {`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false }) + '\\n');`,
        `  process.stdout.write(${JSON.stringify(`${BRIDGE_PREFIX}${JSON.stringify({ type: 'ready', port: 9 })}`)} + '\\n');`,
        `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ visible: true, loaded: true, bounds: { x: 0, y: 0, width: 440, height: 610 } }) + '\\n');`,
        `}, 80);`,
        `setInterval(() => {}, 1000);`,
      ].join('\n'),
      async (helper, exits) => {
        await sleep(550);
        assert.equal(helper.isAlive(), true);
        assert.equal(helper.isVisible(), true);
        assert.equal(exits.length, 0);
      },
    );
  });
});

describe('HelperChild control bridge', () => {
  it('把动作经带令牌的 loopback /control 发给已就绪 helper', async () => {
    await withHelper(
      controlHelperSource(200, '{"ok":true,"delivery":"dispatched"}'),
      async (helper, _exits, helperDir) => {
        await waitUntil(() => helper.loaded, 2_000, 'helper 窗口就绪');
        const result = await helper.control('card');
        assert.deepEqual(result, { ok: true, delivery: 'dispatched' }, '卡片刻度应保留 dispatched 语义');
        const requests = readControlLog(helperDir);
        assert.equal(requests.length, 1, '只应发送一次控制请求');
        assert.equal(requests[0]!.method, 'POST', '控制应使用 POST');
        assert.equal(requests[0]!.url, '/control', '控制应走 /control');
        assert.equal(requests[0]!.tokenOk, true, '应携带本实例的桥令牌');
        assert.deepEqual(JSON.parse(requests[0]!.body), { action: 'card' }, '请求体应携带动作');
      },
      { handshakeTimeoutMs: 2_000, windowTimeoutMs: 2_000 },
    );
  });

  it('响应等待期间 abort 信号可立即停止等待', async () => {
    const source = [
      `const http = require('node:http');`,
      `const fs = require('node:fs');`,
      `const path = require('node:path');`,
      `const log = path.join(__dirname, 'control-requests.jsonl');`,
      `const server = http.createServer((req, res) => {`,
      `  if (req.method === 'POST' && req.url === '/control') {`,
      `    const chunks = [];`,
      `    req.on('data', (chunk) => chunks.push(chunk));`,
      `    req.on('end', () => {`,
      `      fs.appendFileSync(log, JSON.stringify({ url: req.url, method: req.method, tokenOk: true, body: Buffer.concat(chunks).toString('utf8') }) + '\\n');`,
      `    });`,
      `    return;`,
      `  }`,
      `  if (req.method === 'POST' && req.url === '/quit') {`,
      `    res.writeHead(200);`,
      `    res.end('ok');`,
      `    setImmediate(() => process.exit(0));`,
      `    return;`,
      `  }`,
      `  res.writeHead(404);`,
      `  res.end();`,
      `});`,
      `server.listen(0, '127.0.0.1', () => {`,
      `  const port = server.address().port;`,
      `  process.stdout.write(${JSON.stringify(BRIDGE_PREFIX)} + JSON.stringify({ type: 'ready', port }) + '\\n');`,
      `  process.stdout.write('TENSUU_WINDOW:' + JSON.stringify({ visible: true, loaded: true, bounds: { x: 0, y: 0, width: 440, height: 720 } }) + '\\n');`,
      `});`,
    ].join('\n');
    await withHelper(
      source,
      async (helper, _exits, helperDir) => {
        await waitUntil(() => helper.loaded, 2_000, 'helper 窗口就绪');
        const controller = new AbortController();
        const pending = helper.control('card', controller.signal);
        await waitUntil(() => readControlLog(helperDir).length === 1, 2_000, '控制请求已到达');
        const started = Date.now();
        controller.abort();
        const result = await pending;
        assert.equal(result.ok, false, '中断应返回失败');
        if (!result.ok) assert.equal(result.error.code, 'control-aborted', '中断应返回 control-aborted');
        assert.ok(Date.now() - started < 1_000, 'abort 应立即结束等待');
      },
      { handshakeTimeoutMs: 2_000, windowTimeoutMs: 2_000, controlTimeoutMs: 5_000 },
    );
  });

  it('透传 helper 拒绝结果且不重试控制请求', async () => {
    const failure = JSON.stringify({ ok: false, error: { code: 'helper-busy', message: '桌宠暂不可用' } });
    await withHelper(
      controlHelperSource(503, failure),
      async (helper, _exits, helperDir) => {
        await waitUntil(() => helper.loaded, 2_000, 'helper 窗口就绪');
        const result = await helper.control('reset');
        assert.equal(result.ok, false, '拒绝应返回失败');
        if (!result.ok) {
          assert.equal(result.error.code, 'helper-busy', '应透传错误码');
          assert.equal(result.error.message, '桌宠暂不可用', '应透传失败文案');
        }
        assert.equal(readControlLog(helperDir).length, 1, '失败后不得重试控制请求');
      },
      { handshakeTimeoutMs: 2_000, windowTimeoutMs: 2_000 },
    );
  });

  it('窗口未就绪或 helper 已停止时返回明确失败', async () => {
    await withHelper(
      'setInterval(() => {}, 1000);\n',
      async (helper) => {
        const notReady = await helper.control('show');
        assert.equal(notReady.ok, false, '未握手时不应成功');
        if (!notReady.ok) assert.equal(notReady.error.code, 'helper-not-ready', '应返回 helper-not-ready');
      },
      { handshakeTimeoutMs: 2_000, windowTimeoutMs: 2_000 },
    );
    await withHelper(
      controlHelperSource(200, '{"ok":true}'),
      async (helper) => {
        await waitUntil(() => helper.loaded, 2_000, 'helper 窗口就绪');
        await helper.stop();
        const unavailable = await helper.control('show');
        assert.equal(unavailable.ok, false, '停止后不应成功');
        if (!unavailable.ok) assert.equal(unavailable.error.code, 'helper-unavailable', '应返回 helper-unavailable');
      },
      { handshakeTimeoutMs: 2_000, windowTimeoutMs: 2_000 },
    );
  });
});
