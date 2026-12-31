/**
 * 全屏自动隐藏控制器异步回归：真实 Promise 与真实计时器驱动，窗口与探测为注入接口。
 * 覆盖未决探测期间停用、手动隐藏、显式显示、窗口关闭/替换、单飞合并与补发，以及正常隐藏/恢复。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/fullscreen-visibility
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  createFullscreenVisibility,
  DEFAULT_INTERVAL_MS,
} = require('../../../runtime/electron-helper/main/fullscreen-visibility.js');

interface DeferredDetection {
  resolve: (value: boolean) => void;
  reject: (error: Error) => void;
}
interface WindowStub {
  visible: boolean;
  destroyed: boolean;
  hideCalls: number;
  showCalls: number;
  isVisible: () => boolean;
  hide: () => void;
  show: () => void;
  isDestroyed: () => boolean;
}
interface Controller {
  start: () => void;
  dispose: () => void;
  invalidate: () => void;
  sync: () => Promise<void>;
  setHideOnFullscreen: (enabled: boolean) => void;
  explicitShow: () => void;
  markUserHidden: () => void;
  isUserHidden: () => boolean;
  isHiddenForFullscreen: () => boolean;
  isProbeActive: () => boolean;
  isTimerArmed: () => boolean;
}
interface Rig {
  controller: Controller;
  windowStub: WindowStub;
  detections: DeferredDetection[];
  detectCount: () => number;
  replaceWindow: (next: WindowStub | null) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error('timeout waiting for condition');
}

function makeWindow(visible = true): WindowStub {
  const stub: WindowStub = {
    visible,
    destroyed: false,
    hideCalls: 0,
    showCalls: 0,
    isVisible: () => stub.visible,
    hide: () => {
      stub.hideCalls += 1;
      stub.visible = false;
    },
    show: () => {
      stub.showCalls += 1;
      stub.visible = true;
    },
    isDestroyed: () => stub.destroyed,
  };
  return stub;
}

function createRig(options: { intervalMs?: number } = {}): Rig {
  const windowStub = makeWindow(true);
  const detections: DeferredDetection[] = [];
  let calls = 0;
  let current: WindowStub | null = windowStub;
  const controller = createFullscreenVisibility({
    detect: () => {
      calls += 1;
      return new Promise<boolean>((resolve, reject) => {
        detections.push({ resolve, reject });
      });
    },
    getWindow: () => current,
    intervalMs: options.intervalMs ?? 60_000,
  }) as Controller;
  return {
    controller,
    windowStub,
    detections,
    detectCount: () => calls,
    replaceWindow: (next: WindowStub | null) => {
      current = next;
    },
  };
}

test('未决探测期间停用：迟到 true 不隐藏、计时器已停且不再探测', async () => {
  const rig = createRig();
  try {
    rig.controller.setHideOnFullscreen(true);
    await waitFor(() => rig.detections.length === 1);
    assert.equal(rig.controller.isTimerArmed(), true);
    assert.equal(rig.controller.isProbeActive(), true);
    rig.controller.setHideOnFullscreen(false);
    assert.equal(rig.controller.isTimerArmed(), false);
    const first = rig.detections[0];
    assert.ok(first);
    first.resolve(true);
    await waitFor(() => rig.controller.isProbeActive() === false);
    assert.equal(rig.windowStub.hideCalls, 0);
    assert.equal(rig.windowStub.visible, true);
    assert.equal(rig.controller.isHiddenForFullscreen(), false);
    assert.equal(rig.detectCount(), 1);
  } finally {
    rig.controller.dispose();
  }
});

test('正常路径：全屏隐藏、退出全屏恢复；停用后重新启用恢复探测', async () => {
  const rig = createRig();
  try {
    assert.equal(DEFAULT_INTERVAL_MS, 1500);
    rig.controller.setHideOnFullscreen(true);
    await waitFor(() => rig.detections.length === 1);
    const hideDetection = rig.detections[0];
    assert.ok(hideDetection);
    hideDetection.resolve(true);
    await waitFor(() => rig.controller.isHiddenForFullscreen() === true);
    assert.equal(rig.windowStub.visible, false);
    assert.equal(rig.windowStub.hideCalls, 1);

    const probe = rig.controller.sync();
    await waitFor(() => rig.detections.length === 2);
    const restoreDetection = rig.detections[1];
    assert.ok(restoreDetection);
    restoreDetection.resolve(false);
    await probe;
    assert.equal(rig.windowStub.visible, true);
    assert.equal(rig.windowStub.showCalls, 1);
    assert.equal(rig.controller.isHiddenForFullscreen(), false);

    rig.controller.setHideOnFullscreen(false);
    assert.equal(rig.controller.isTimerArmed(), false);
    const before = rig.detectCount();
    rig.controller.setHideOnFullscreen(true);
    assert.equal(rig.controller.isTimerArmed(), true);
    await waitFor(() => rig.detections.length === before + 1);
    const reenabled = rig.detections[before];
    assert.ok(reenabled);
    reenabled.resolve(true);
    await waitFor(() => rig.windowStub.hideCalls === 2);
    assert.equal(rig.windowStub.visible, false);
  } finally {
    rig.controller.dispose();
  }
});

test('未决探测期间手动隐藏：迟到结果不反转现状；手动显示后新探测恢复隐藏', async () => {
  const rig = createRig();
  try {
    rig.controller.setHideOnFullscreen(true);
    await waitFor(() => rig.detections.length === 1);
    rig.controller.markUserHidden();
    rig.windowStub.hide();
    const first = rig.detections[0];
    assert.ok(first);
    first.resolve(true);
    await waitFor(() => rig.controller.isProbeActive() === false);
    assert.equal(rig.windowStub.visible, false);
    assert.equal(rig.windowStub.hideCalls, 1);
    assert.equal(rig.windowStub.showCalls, 0);
    assert.equal(rig.controller.isHiddenForFullscreen(), false);

    const before = rig.detectCount();
    await rig.controller.sync();
    assert.equal(rig.detectCount(), before);

    rig.controller.explicitShow();
    rig.windowStub.show();
    assert.equal(rig.controller.isUserHidden(), false);
    const probe = rig.controller.sync();
    await waitFor(() => rig.detections.length === before + 1);
    const fresh = rig.detections[before];
    assert.ok(fresh);
    fresh.resolve(true);
    await probe;
    await waitFor(() => rig.windowStub.hideCalls === 2);
    assert.equal(rig.windowStub.visible, false);
    assert.equal(rig.controller.isHiddenForFullscreen(), true);
  } finally {
    rig.controller.dispose();
  }
});

test('未决探测期间显式显示：旧 true 结果不重新隐藏，下一次探测正常生效', async () => {
  const rig = createRig();
  try {
    rig.controller.setHideOnFullscreen(true);
    await waitFor(() => rig.detections.length === 1);
    rig.controller.explicitShow();
    rig.windowStub.show();
    const stale = rig.detections[0];
    assert.ok(stale);
    stale.resolve(true);
    await waitFor(() => rig.controller.isProbeActive() === false);
    assert.equal(rig.windowStub.hideCalls, 0);
    assert.equal(rig.windowStub.visible, true);
    assert.equal(rig.controller.isHiddenForFullscreen(), false);

    const probe = rig.controller.sync();
    await waitFor(() => rig.detections.length === 2);
    const fresh = rig.detections[1];
    assert.ok(fresh);
    fresh.resolve(true);
    await probe;
    assert.equal(rig.windowStub.hideCalls, 1);
    assert.equal(rig.windowStub.visible, false);
  } finally {
    rig.controller.dispose();
  }
});

test('窗口在探测中销毁或替换：迟到结果不作用于旧窗口，新窗口实例恢复探测', async () => {
  const rig = createRig();
  try {
    rig.controller.setHideOnFullscreen(true);
    await waitFor(() => rig.detections.length === 1);
    rig.windowStub.destroyed = true;
    rig.controller.invalidate();
    const stale = rig.detections[0];
    assert.ok(stale);
    stale.resolve(true);
    await waitFor(() => rig.controller.isProbeActive() === false);
    assert.equal(rig.windowStub.hideCalls, 0);

    const before = rig.detectCount();
    await rig.controller.sync();
    assert.equal(rig.detectCount(), before);

    const nextWindow = makeWindow(true);
    rig.replaceWindow(nextWindow);
    const probe = rig.controller.sync();
    await waitFor(() => rig.detections.length === before + 1);
    const fresh = rig.detections[before];
    assert.ok(fresh);
    fresh.resolve(true);
    await probe;
    assert.equal(nextWindow.hideCalls, 1);
    assert.equal(nextWindow.visible, false);
    assert.equal(rig.windowStub.hideCalls, 0);
  } finally {
    rig.controller.dispose();
  }
});

test('单飞：在途期间多次同步合并为一次补发；探测抛错按非全屏安全处理，后续同步恢复', async () => {
  const rig = createRig();
  try {
    rig.controller.start();
    await waitFor(() => rig.detections.length === 1);
    await rig.controller.sync();
    await rig.controller.sync();
    assert.equal(rig.detectCount(), 1);

    const first = rig.detections[0];
    assert.ok(first);
    first.resolve(false);
    await waitFor(() => rig.detections.length === 2);
    assert.equal(rig.windowStub.hideCalls, 0);
    assert.equal(rig.windowStub.visible, true);

    const failing = rig.detections[1];
    assert.ok(failing);
    failing.reject(new Error('probe failed'));
    await waitFor(() => rig.controller.isProbeActive() === false);
    assert.equal(rig.windowStub.hideCalls, 0);
    assert.equal(rig.windowStub.visible, true);

    const probe = rig.controller.sync();
    await waitFor(() => rig.detections.length === 3);
    const third = rig.detections[2];
    assert.ok(third);
    third.resolve(true);
    await probe;
    await waitFor(() => rig.windowStub.hideCalls === 1);
    assert.equal(rig.windowStub.visible, false);
  } finally {
    rig.controller.dispose();
  }
});

test('计时器：在途探测期间多次 tick 合并为一次补发，补发后继续按时轮询', async () => {
  const windowStub = makeWindow(true);
  const detections: DeferredDetection[] = [];
  let detectCalls = 0;
  let tick: (() => void) | null = null;
  let clearCalls = 0;
  const controller = createFullscreenVisibility({
    detect: () => {
      detectCalls += 1;
      return new Promise<boolean>((resolve, reject) => {
        detections.push({ resolve, reject });
      });
    },
    getWindow: () => windowStub,
    intervalMs: 50,
    setIntervalImpl: (fn: () => void) => {
      tick = fn;
      return { unref: () => undefined };
    },
    clearIntervalImpl: () => {
      clearCalls += 1;
      tick = null;
    },
  }) as Controller;
  try {
    controller.start();
    assert.equal(controller.isTimerArmed(), true);
    await waitFor(() => detections.length === 1);
    const fireTick = () => {
      const current = tick;
      assert.ok(current);
      current();
    };
    fireTick();
    fireTick();
    assert.equal(detectCalls, 1);
    const first = detections[0];
    assert.ok(first);
    first.resolve(false);
    await waitFor(() => detections.length === 2);
    assert.equal(windowStub.hideCalls, 0);

    fireTick();
    const second = detections[1];
    assert.ok(second);
    second.resolve(true);
    await waitFor(() => windowStub.hideCalls === 1);
    await waitFor(() => detections.length === 3);
    const third = detections[2];
    assert.ok(third);
    third.resolve(false);
    await waitFor(() => windowStub.visible === true);

    controller.dispose();
    assert.equal(controller.isTimerArmed(), false);
    assert.equal(clearCalls, 1);
  } finally {
    controller.dispose();
  }
});
