/**
 * 主进程配置协调器集成测试：真实本地 HTTP（127.0.0.1 动态端口）替代宿主端点，副作用经生产依赖注入记录。
 * 覆盖初始同步、有效字段去重、失败 PUT/GET、在途 GET 与新 IPC/成功 PUT 交错、连续托盘点击串行化、
 * reload/show 边界与兜底常量。不启动 Electron。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/config-sync
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  createConfigSync,
  FALLBACK_CONFIG_SYNC_MS,
  SHOW_RESYNC_MIN_MS,
} = require('../../../runtime/electron-helper/main/config-sync.js');

type Config = Record<string, unknown>;
interface HostState {
  config: Config;
  failGet: boolean;
  failPut: boolean;
  getDelayMs: number;
  putDelayMs: number;
  getCount: number;
  putBodies: Config[];
  putActive: number;
  putMaxActive: number;
}
interface Host {
  state: HostState;
  baseUrl: string;
  close: () => Promise<void>;
}
interface Calls {
  window: boolean[];
  fullscreen: boolean[];
  ensureTray: boolean[];
  refreshTray: number[];
}
interface ApplyResult {
  applied: boolean;
  first?: boolean;
  reason?: string;
  sideEffects: string[];
}
interface SyncApi {
  syncFromHost(): Promise<{ ok: boolean; stale?: boolean; applied?: boolean; sideEffects?: string[] }>;
  applyHostConfig(next: unknown): ApplyResult;
  updateFromTray(patch: Config): Promise<{ ok: boolean }>;
  handleRendererReload(): Promise<{ ok: boolean; stale?: boolean; applied?: boolean }>;
  handleWindowShown(): Promise<{ ok: boolean; skipped?: boolean }>;
  startFallback(): void;
  stopFallback(): void;
  getConfig(): Config;
}

const BASE_CONFIG: Config = {
  enabled: true,
  sizePx: 340,
  petBubbleMode: false,
  autoExpandCard: false,
  notificationsEnabled: true,
  clickSoundEnabled: true,
  idleRandomAnimations: true,
  idleAnimationIntervalSec: 18,
  alwaysOnTop: true,
  hideOnFullscreen: true,
  automationSilent: false,
  trayEnabled: true,
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error('timeout waiting for condition');
}

async function startHost(initialConfig: Config): Promise<Host> {
  const state: HostState = {
    config: { ...BASE_CONFIG, ...initialConfig },
    failGet: false,
    failPut: false,
    getDelayMs: 0,
    putDelayMs: 0,
    getCount: 0,
    putBodies: [],
    putActive: 0,
    putMaxActive: 0,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/config') {
      state.getCount += 1;
      const snapshot = { ...state.config };
      const reply = (): void => {
        if (state.failGet) {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(snapshot));
      };
      if (state.getDelayMs > 0) setTimeout(reply, state.getDelayMs);
      else reply();
      return;
    }
    if (req.method === 'PUT' && url.pathname === '/config') {
      let body = '';
      req.on('data', (chunk: Buffer | string) => {
        body += String(chunk);
      });
      req.on('end', () => {
        void (async () => {
          const patch = JSON.parse(body) as Config;
          state.putBodies.push(patch);
          state.putActive += 1;
          state.putMaxActive = Math.max(state.putMaxActive, state.putActive);
          if (state.putDelayMs > 0) await sleep(state.putDelayMs);
          state.putActive -= 1;
          if (state.failPut) {
            res.writeHead(500, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false }));
            return;
          }
          state.config = { ...state.config, ...patch };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, config: state.config }));
        })();
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const close = async (): Promise<void> => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { state, baseUrl, close };
}

async function httpJson(method: string, url: string, body?: Config): Promise<{ ok: boolean; config?: Config }> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) return { ok: false };
  return { ok: true, config: (await response.json()) as Config };
}

function createRig(host: Host): { sync: SyncApi; calls: Calls } {
  const calls: Calls = { window: [], fullscreen: [], ensureTray: [], refreshTray: [] };
  const sync = createConfigSync({
    fetchConfig: () => httpJson('GET', `${host.baseUrl}/config`),
    putConfig: (patch: Config) => httpJson('PUT', `${host.baseUrl}/config`, patch),
    applyWindow: (value: boolean) => calls.window.push(value),
    syncFullscreen: (value: boolean) => calls.fullscreen.push(value),
    ensureTray: (enabled: boolean) => calls.ensureTray.push(enabled),
    refreshTray: () => calls.refreshTray.push(1),
  });
  return { sync: sync as SyncApi, calls };
}

test('初始 GET 应用一次；重复完整快照零副作用；主进程无关字段变化不触发副作用', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    const first = await sync.syncFromHost();
    assert.equal(first.ok, true);
    assert.deepEqual(calls.window, [true]);
    assert.deepEqual(calls.fullscreen, [true]);
    assert.deepEqual(calls.ensureTray, [true]);
    assert.equal(host.state.getCount, 1);
    for (let i = 0; i < 100; i += 1) {
      sync.applyHostConfig({ ...BASE_CONFIG, enabled: i % 2 === 0, idleAnimationIntervalSec: 18 + i });
    }
    assert.deepEqual(calls.window, [true]);
    assert.deepEqual(calls.fullscreen, [true]);
    assert.deepEqual(calls.ensureTray, [true]);
    assert.equal(calls.refreshTray.length, 0);
  } finally {
    await host.close();
  }
});

test('有效字段分别触发对应副作用；仅托盘菜单字段变化只刷新菜单；非法快照忽略', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    assert.equal(sync.applyHostConfig(null).reason, 'invalid');
    assert.equal(sync.applyHostConfig([1]).reason, 'invalid');
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 440 });
    assert.equal(calls.refreshTray.length, 1);
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 440 });
    assert.equal(calls.refreshTray.length, 1);
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 440, petBubbleMode: true });
    assert.equal(calls.refreshTray.length, 2);
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 440, petBubbleMode: true, alwaysOnTop: false });
    assert.deepEqual(calls.window, [true, false]);
    sync.applyHostConfig({
      ...BASE_CONFIG,
      sizePx: 440,
      petBubbleMode: true,
      alwaysOnTop: false,
      hideOnFullscreen: false,
    });
    assert.deepEqual(calls.fullscreen, [true, false]);
    sync.applyHostConfig({ ...BASE_CONFIG, alwaysOnTop: false, hideOnFullscreen: false, trayEnabled: false });
    assert.deepEqual(calls.ensureTray, [true, false]);
    assert.deepEqual(calls.window, [true, false]);
    assert.deepEqual(calls.fullscreen, [true, false]);
  } finally {
    await host.close();
  }
});

test('失败 GET 不改变本地配置与副作用；恢复后 GET 正常应用', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    host.state.failGet = true;
    const failed = await sync.syncFromHost();
    assert.deepEqual(failed, { ok: false });
    assert.deepEqual(sync.getConfig(), {});
    assert.equal(calls.window.length + calls.fullscreen.length + calls.ensureTray.length, 0);
    host.state.failGet = false;
    host.state.config = { ...BASE_CONFIG, alwaysOnTop: false };
    const ok = await sync.syncFromHost();
    assert.equal(ok.ok, true);
    assert.deepEqual(calls.window, [false]);
  } finally {
    await host.close();
  }
});

test('在途 GET 返回旧快照时被后到 IPC 新快照的请求代次抑制', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    host.state.config = { ...BASE_CONFIG, sizePx: 440, alwaysOnTop: false };
    host.state.getDelayMs = 250;
    const pending: Promise<{ ok: boolean; stale?: boolean }> = sync.syncFromHost();
    await waitFor(() => host.state.getCount === 2);
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 280, alwaysOnTop: false, hideOnFullscreen: false });
    const stale = await pending;
    assert.deepEqual(stale, { ok: true, stale: true });
    assert.equal(sync.getConfig().sizePx, 280);
    assert.equal(sync.getConfig().alwaysOnTop, false);
    assert.equal(sync.getConfig().hideOnFullscreen, false);
    assert.deepEqual(calls.window, [true, false]);
    assert.deepEqual(calls.fullscreen, [true, false]);
    assert.equal(calls.refreshTray.length, 1);
    assert.deepEqual(calls.ensureTray, [true]);
  } finally {
    await host.close();
  }
});

test('失败 PUT 不产生本地更新、副作用或配置变化；成功 PUT 后由宿主确认快照收敛', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    host.state.failPut = true;
    const failed = await sync.updateFromTray({ alwaysOnTop: false, sizePx: 440 });
    assert.deepEqual(failed, { ok: false });
    assert.equal(sync.getConfig().alwaysOnTop, true);
    assert.equal(sync.getConfig().sizePx, 340);
    assert.equal(host.state.config.alwaysOnTop, true);
    assert.deepEqual(calls.window, [true]);
    assert.equal(calls.refreshTray.length, 0);
    assert.equal(host.state.putBodies.length, 1);

    host.state.failPut = false;
    const ok = await sync.updateFromTray({ alwaysOnTop: false });
    assert.deepEqual(ok, { ok: true });
    assert.equal(host.state.config.alwaysOnTop, false);
    // 宿主确认写入后立即回读快照收敛，不等兜底轮询或手工回显。
    await waitFor(() => sync.getConfig().alwaysOnTop === false);
    assert.deepEqual(calls.window, [true, false]);
    assert.equal(calls.refreshTray.length, 1);

    const echo = sync.applyHostConfig({ ...host.state.config });
    assert.deepEqual(echo.sideEffects, []);
  } finally {
    await host.close();
  }
});

test('连续托盘点击的 PUT 严格串行且保持点击顺序；成功后由宿主确认快照收敛到最终状态', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    host.state.putDelayMs = 60;
    const clicks = [
      sync.updateFromTray({ sizePx: 260 }),
      sync.updateFromTray({ sizePx: 440 }),
      sync.updateFromTray({ sizePx: 440, petBubbleMode: true }),
    ];
    const results = await Promise.all(clicks);
    assert.deepEqual(results, [{ ok: true }, { ok: true }, { ok: true }]);
    assert.equal(host.state.putMaxActive, 1);
    assert.deepEqual(host.state.putBodies, [{ sizePx: 260 }, { sizePx: 440 }, { sizePx: 440, petBubbleMode: true }]);
    assert.equal(host.state.config.sizePx, 440);
    assert.equal(host.state.config.petBubbleMode, true);

    await waitFor(() => sync.getConfig().petBubbleMode === true);
    assert.equal(sync.getConfig().sizePx, 440);
    assert.equal(calls.window.length, 1);
    assert.equal(calls.fullscreen.length, 1);
    assert.equal(calls.ensureTray.length, 1);
    assert.ok(calls.refreshTray.length >= 1);
    const refreshes = calls.refreshTray.length;
    sync.applyHostConfig({ ...host.state.config });
    assert.equal(calls.refreshTray.length, refreshes);
  } finally {
    await host.close();
  }
});

test('在途 GET 与成功 PUT 交错：旧 GET 被代次抑制，PUT 后按新代次回读并收敛', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    host.state.config = { ...BASE_CONFIG, sizePx: 440 };
    host.state.getDelayMs = 250;
    const pending: Promise<{ ok: boolean; stale?: boolean }> = sync.syncFromHost();
    await waitFor(() => host.state.getCount === 2);
    const put = await sync.updateFromTray({ sizePx: 280 });
    assert.deepEqual(put, { ok: true });
    const stale = await pending;
    assert.deepEqual(stale, { ok: true, stale: true });
    await waitFor(() => sync.getConfig().sizePx === 280);
    assert.equal(calls.refreshTray.length, 1);
    const echo = sync.applyHostConfig({ ...host.state.config });
    assert.deepEqual(echo.sideEffects, []);
  } finally {
    await host.close();
  }
});

test('在途 GET 期间 PUT 失败：不递增代次，GET 结果仍可应用', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    host.state.config = { ...BASE_CONFIG, sizePx: 440 };
    host.state.getDelayMs = 200;
    host.state.failPut = true;
    const pending: Promise<{ ok: boolean; stale?: boolean }> = sync.syncFromHost();
    await waitFor(() => host.state.getCount === 2);
    const put = await sync.updateFromTray({ hideOnFullscreen: false });
    assert.deepEqual(put, { ok: false });
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(result.stale, undefined);
    assert.equal(sync.getConfig().sizePx, 440);
    assert.equal(sync.getConfig().hideOnFullscreen, true);
    assert.equal(calls.refreshTray.length, 1);
    assert.deepEqual(calls.fullscreen, [true]);
  } finally {
    await host.close();
  }
});

test('在途 GET 期间收到新快照与 reload：旧代结果被抑制，reload 按新代次重新 GET', async () => {
  const host = await startHost({});
  try {
    const { sync } = createRig(host);
    await sync.syncFromHost();
    host.state.getDelayMs = 200;
    const pending: Promise<{ ok: boolean; stale?: boolean }> = sync.syncFromHost();
    await waitFor(() => host.state.getCount === 2);
    sync.applyHostConfig({ ...BASE_CONFIG, sizePx: 280, hideOnFullscreen: false });
    host.state.config = { ...BASE_CONFIG, sizePx: 280, hideOnFullscreen: false };
    const reloaded = await sync.handleRendererReload();
    assert.equal(reloaded.ok, true);
    const stale = await pending;
    assert.deepEqual(stale, { ok: true, stale: true });
    await waitFor(() => host.state.getCount >= 3);
    assert.equal(sync.getConfig().sizePx, 280);
    assert.equal(sync.getConfig().hideOnFullscreen, false);
  } finally {
    await host.close();
  }
});

test('reload 总是重新 GET；show 在最小间隔内跳过；在途 GET 合并请求并在结束后补跑排队意图；兜底常量为 30 秒且可启停', async () => {
  const host = await startHost({});
  try {
    const { sync, calls } = createRig(host);
    await sync.syncFromHost();
    const reloaded = await sync.handleRendererReload();
    assert.equal(reloaded.ok, true);
    assert.equal(host.state.getCount, 2);
    const shown = await sync.handleWindowShown();
    assert.deepEqual(shown, { ok: true, skipped: true });
    assert.equal(host.state.getCount, 2);
    assert.equal(SHOW_RESYNC_MIN_MS, 10000);
    assert.equal(FALLBACK_CONFIG_SYNC_MS, 30000);

    host.state.getDelayMs = 100;
    const first = sync.syncFromHost();
    await waitFor(() => host.state.getCount === 3);
    const second = sync.syncFromHost();
    const joined = await Promise.all([first, second]);
    assert.equal(joined[0], joined[1]);
    // 在途期间到达的新同步意图不会丢失：当前 GET 结束后按新代次补跑一轮。
    await waitFor(() => host.state.getCount === 4);
    assert.equal(sync.getConfig().sizePx, 340);
    sync.startFallback();
    sync.stopFallback();
    assert.equal(calls.window.length, 1);
  } finally {
    await host.close();
  }
});
