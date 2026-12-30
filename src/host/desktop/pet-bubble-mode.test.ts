/**
 * 气泡模式集成测试：真实 ConfigStore + StateHub + 统一路由，加真实渲染状态视图模块。
 * 覆盖默认关闭、PUT 切换、落盘持久化、快照下发、补丁隔离，以及气泡模式空闲标签口径。
 * 落盘用例的配置产物写入仓库 .pet-test/1229/bubble-mode-acceptance/unit-artifacts/ 并保留供复核，不做清理。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/pet-bubble-mode
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { emptyWorkStatusSnapshot, type WorkStatusState } from '../../shared/work-status.ts';
import type { HostLogger } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { StateHub } from '../state-hub.ts';
import { ConfigStore } from '../config-store.ts';
import { createRouteHandler } from '../routes/router.ts';
import { ROUTE_PREFIX } from '../../shared/constants.ts';

interface StatusView {
  readonly showBubble: boolean;
  readonly badges: readonly { readonly bucket: string; readonly text: string; readonly count: number }[];
  readonly bubble: {
    readonly waiting: boolean;
    readonly dotState: string;
    readonly text: string;
    readonly badgeCount: number;
    readonly badgeVisible: boolean;
    readonly attentionRing: boolean;
  };
  readonly menuPendingCount: number;
}

const require = createRequire(import.meta.url);
const { statusViewOf } = require('../../../runtime/electron-helper/renderer/status-view.js') as {
  statusViewOf: (state: {
    readonly workStatus: unknown;
    readonly pendingQueue?: readonly unknown[];
    readonly config?: { readonly petBubbleMode?: boolean; readonly petName?: string };
  }) => StatusView;
};

const noopLogger: HostLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const artifactsRoot = join(repoRoot, '.pet-test', '1229', 'bubble-mode-acceptance', 'unit-artifacts');
let rigSeq = 0;

function makeRig() {
  rigSeq += 1;
  const dir = join(artifactsRoot, `${Date.now()}-${process.pid}-${rigSeq}`);
  mkdirSync(dir, { recursive: true });
  const configPath = join(dir, 'config.json');
  const configStore = new ConfigStore(configPath, noopLogger);
  const stateHub = new StateHub(configStore.get());
  const queue = new InteractionQueue((items) => stateHub.publishPendingQueue(items));
  let configChanged = 0;
  const handle = createRouteHandler({
    configStore,
    stateHub,
    queue,
    onRevealHost: () => undefined,
    onConfigChanged: () => {
      configChanged += 1;
    },
  });
  return { dir, configPath, configStore, stateHub, handle, getConfigChanged: () => configChanged };
}

async function putConfig(
  handle: ReturnType<typeof createRouteHandler>,
  patch: Record<string, unknown>,
): Promise<{ ok: boolean; config: Record<string, unknown> }> {
  const result = await handle(`${ROUTE_PREFIX}/config`, 'PUT', JSON.stringify(patch));
  assert.equal(result.status, 200);
  return JSON.parse(result.body ?? '') as { ok: boolean; config: Record<string, unknown> };
}

function waitingStatus(task: string): ReturnType<typeof emptyWorkStatusSnapshot> {
  return {
    ...emptyWorkStatusSnapshot(),
    state: 'waiting' as WorkStatusState,
    task,
    waitingCount: 1,
  };
}

describe('气泡模式空闲标签', () => {
  it('气泡模式空闲显示配置的宠物名，圆点不沿用等待态', () => {
    const view = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: true, petName: '大肥鱼' },
    });
    assert.equal(view.showBubble, true);
    assert.equal(view.bubble.text, '大肥鱼');
    assert.equal(view.bubble.dotState, 'idle');
    assert.notEqual(view.bubble.dotState, 'waiting');
    assert.equal(view.bubble.waiting, false);
    assert.equal(view.bubble.badgeVisible, false);
    assert.equal(view.bubble.attentionRing, false);
    assert.deepEqual(view.badges, []);
  });

  it('普通模式空闲保持不显示气泡与空文案', () => {
    const view = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: false, petName: '大肥鱼' },
    });
    assert.equal(view.showBubble, false);
    assert.equal(view.bubble.text, '');
    const legacy = statusViewOf({ workStatus: emptyWorkStatusSnapshot(), pendingQueue: [] });
    assert.equal(legacy.showBubble, false);
  });

  it('气泡模式等待态仍优先显示待办文案与等待圆点', () => {
    const view = statusViewOf({
      workStatus: waitingStatus('验收问题'),
      pendingQueue: [],
      config: { petBubbleMode: true, petName: '大肥鱼' },
    });
    assert.equal(view.showBubble, true);
    assert.equal(view.bubble.text, '验收问题');
    assert.equal(view.bubble.dotState, 'waiting');
    assert.equal(view.bubble.waiting, true);
    assert.equal(view.bubble.badgeVisible, true);
    assert.equal(view.bubble.badgeCount, 1);
  });

  it('待处理转空闲后回到宠物名标签与空闲圆点', () => {
    const config = { petBubbleMode: true, petName: '大肥鱼' };
    const before = statusViewOf({ workStatus: waitingStatus('验收问题'), pendingQueue: [], config });
    assert.equal(before.bubble.text, '验收问题');
    assert.equal(before.bubble.dotState, 'waiting');
    const after = statusViewOf({ workStatus: emptyWorkStatusSnapshot(), pendingQueue: [], config });
    assert.equal(after.showBubble, true);
    assert.equal(after.bubble.text, '大肥鱼');
    assert.equal(after.bubble.dotState, 'idle');
    assert.equal(after.bubble.waiting, false);
    assert.equal(after.bubble.badgeVisible, false);
    assert.equal(after.bubble.attentionRing, false);
  });

  it('petName 缺失或空白时回落到默认名称', () => {
    const missing = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: true },
    });
    assert.equal(missing.bubble.text, '大肥鱼');
    const blank = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: true, petName: '   ' },
    });
    assert.equal(blank.bubble.text, '大肥鱼');
  });

  it('非空自定义名称原样显示，含与原厂默认同名的名称', () => {
    const sameAsFactory = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: true, petName: '蓝毛小助手' },
    });
    assert.equal(sameAsFactory.bubble.text, '蓝毛小助手');
    const custom = statusViewOf({
      workStatus: emptyWorkStatusSnapshot(),
      pendingQueue: [],
      config: { petBubbleMode: true, petName: '阿肥' },
    });
    assert.equal(custom.bubble.text, '阿肥');
  });
});

describe('气泡模式配置链路', () => {
  it('默认配置关闭气泡模式，初始快照保留鱼显示', () => {
    const rig = makeRig();
    const snapshot = rig.stateHub.snapshot();
    assert.equal(snapshot.sections.config.data.petBubbleMode, false);
    assert.equal(snapshot.sections.config.data.enabled, true);
  });

  it('PUT /config 切换气泡模式并经长轮询快照下发', async () => {
    const rig = makeRig();
    const before = rig.stateHub.snapshot();
    const longPoll = rig.handle(`${ROUTE_PREFIX}/state?since=${before.counter}&timeout=3000`, 'GET');
    const updated = await putConfig(rig.handle, { petBubbleMode: true });
    assert.equal(updated.ok, true);
    assert.equal(updated.config.petBubbleMode, true);
    const waited = JSON.parse((await longPoll).body ?? '') as {
      counter: number;
      sections: { config: { data: { petBubbleMode: boolean } } };
    };
    assert.ok(waited.counter > before.counter);
    assert.equal(waited.sections.config.data.petBubbleMode, true);
    assert.equal(rig.getConfigChanged(), 1, '切换应通知桌面链路（launcher 同步入口）');
  });

  it('切换写入磁盘配置，重启存储后读取保持，补丁互不串扰', async () => {
    const rig = makeRig();
    await putConfig(rig.handle, { petBubbleMode: true, sizePx: 440 });
    assert.equal(existsSync(rig.configPath), true);
    const reloaded = new ConfigStore(rig.configPath, noopLogger);
    assert.equal(reloaded.get().petBubbleMode, true);
    assert.equal(reloaded.get().sizePx, 440);

    const off = await putConfig(rig.handle, { petBubbleMode: false });
    assert.equal(off.config.petBubbleMode, false);
    assert.equal(off.config.sizePx, 440, '关闭气泡模式不应动其他字段');
    assert.equal(new ConfigStore(rig.configPath, noopLogger).get().sizePx, 440);
  });

  it('PUT /config 提交自定义名称落盘持久化，重启存储后保持', async () => {
    const rig = makeRig();
    const named = await putConfig(rig.handle, { petName: '阿肥' });
    assert.equal(named.ok, true);
    assert.equal(named.config.petName, '阿肥');
    assert.equal(new ConfigStore(rig.configPath, noopLogger).get().petName, '阿肥');

    const blanked = await putConfig(rig.handle, { petName: '   ' });
    assert.equal(blanked.ok, true);
    assert.equal(blanked.config.petName, '', '空白名称折算为空串');
    assert.equal(new ConfigStore(rig.configPath, noopLogger).get().petName, '');

    const sameAsFactory = await putConfig(rig.handle, { petName: '蓝毛小助手' });
    assert.equal(sameAsFactory.ok, true);
    assert.equal(sameAsFactory.config.petName, '蓝毛小助手', '同名自定义名称原样保存');
    assert.equal(new ConfigStore(rig.configPath, noopLogger).get().petName, '蓝毛小助手');

    const renamed = await putConfig(rig.handle, { petName: '阿肥二号' });
    assert.equal(renamed.ok, true);
    const longPoll = rig.handle(`${ROUTE_PREFIX}/state?since=0&timeout=3000`, 'GET');
    const waited = JSON.parse((await longPoll).body ?? '') as {
      sections: { config: { data: { petName: string } } };
    };
    assert.equal(waited.sections.config.data.petName, '阿肥二号', '改名经长轮询快照下发');
  });

  it('与既有交互开关叠加配置互不覆盖', async () => {
    const rig = makeRig();
    await putConfig(rig.handle, { autoExpandCard: true, alwaysOnTop: false });
    const on = await putConfig(rig.handle, { petBubbleMode: true });
    assert.equal(on.config.petBubbleMode, true);
    assert.equal(on.config.autoExpandCard, true);
    assert.equal(on.config.alwaysOnTop, false);
    const off = await putConfig(rig.handle, { petBubbleMode: false });
    assert.equal(off.config.autoExpandCard, true);
    assert.equal(off.config.alwaysOnTop, false);
  });
});
