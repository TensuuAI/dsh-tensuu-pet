import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

interface BridgeControlOptions {
  readonly token: string;
  readonly onQuit: () => void;
  readonly onControl: (action: string) => {
    ok: boolean;
    delivery?: string;
    error?: { code?: string; message?: string };
  };
}

interface BridgeInstance {
  start(): Promise<number>;
  close(): void;
}

const require = createRequire(import.meta.url);
const { createBridge } = require('../../../runtime/electron-helper/main/bridge.js') as {
  createBridge(options: BridgeControlOptions): BridgeInstance;
};

const TOKEN = 'diag-bridge-token';

async function withBridge(
  onControl: BridgeControlOptions['onControl'],
  run: (port: number) => Promise<void>,
): Promise<void> {
  const bridge = createBridge({ token: TOKEN, onQuit: () => undefined, onControl });
  const port = await bridge.start();
  try {
    await run(port);
  } finally {
    bridge.close();
  }
}

function postControl(port: number, token: string, body: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-pet-token': token },
    body,
  });
}

describe('bridge /control', () => {
  it('校验令牌后把合法动作交给控制处理器', async () => {
    let seen = '';
    await withBridge(
      (action) => {
        seen = action;
        return { ok: true, delivery: 'dispatched' };
      },
      async (port) => {
        const response = await postControl(port, TOKEN, JSON.stringify({ action: 'card' }));
        assert.equal(response.status, 200, '合法令牌与动作应返回 200');
        assert.deepEqual(await response.json(), { ok: true, delivery: 'dispatched' }, '成功响应应保留派发语义');
        assert.equal(seen, 'card', '处理器应收到显式动作');
      },
    );
  });

  it('令牌不匹配时拒绝且不执行动作', async () => {
    let calls = 0;
    await withBridge(
      () => {
        calls += 1;
        return { ok: true };
      },
      async (port) => {
        const response = await postControl(port, 'wrong-token', JSON.stringify({ action: 'card' }));
        assert.equal(response.status, 403, '错误令牌应返回 403');
        assert.equal(calls, 0, '错误令牌不应触发控制处理器');
      },
    );
  });

  it('动作不在白名单时返回校验错误且不执行', async () => {
    let calls = 0;
    await withBridge(
      () => {
        calls += 1;
        return { ok: true };
      },
      async (port) => {
        const response = await postControl(port, TOKEN, JSON.stringify({ action: 'hide' }));
        assert.equal(response.status, 400, '未知动作应返回 400');
        const payload = (await response.json()) as { error?: { code?: string } };
        assert.equal(payload.error?.code, 'invalid-action', '错误码应指明动作非法');
        assert.equal(calls, 0, '非法动作不应触发控制处理器');
      },
    );
  });

  it('窗口未就绪时返回 503 与稳定错误码', async () => {
    let calls = 0;
    await withBridge(
      () => {
        calls += 1;
        return { ok: false, error: { code: 'helper-not-ready', message: '桌宠窗口尚未就绪' } };
      },
      async (port) => {
        const response = await postControl(port, TOKEN, JSON.stringify({ action: 'reset' }));
        assert.equal(response.status, 503, '未就绪应返回 503');
        const payload = (await response.json()) as { ok?: boolean; error?: { code?: string; message?: string } };
        assert.equal(payload.ok, false, '失败响应 ok 应为 false');
        assert.equal(payload.error?.code, 'helper-not-ready', '应透传 helper-not-ready');
        assert.equal(payload.error?.message, '桌宠窗口尚未就绪', '应透传可展示文案');
        assert.equal(calls, 1, '未就绪只尝试执行一次');
      },
    );
  });

  it('请求体不是合法 JSON 时返回 400', async () => {
    await withBridge(
      () => ({ ok: true }),
      async (port) => {
        const response = await postControl(port, TOKEN, '{');
        assert.equal(response.status, 400, '损坏 JSON 应返回 400');
      },
    );
  });
});
