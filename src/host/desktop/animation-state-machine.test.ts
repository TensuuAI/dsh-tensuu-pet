import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

type Visual = { mode: 'work'; workState: string | null } | { mode: 'oneshot' };

interface Scheduler {
  now: () => number;
  schedule: (fn: () => void, ms: number) => number;
  cancel: (handle: number) => void;
  advance: (ms: number) => void;
}

interface Machine {
  cancelDwell: () => void;
  cancelOneShot: () => void;
  endOneShot: () => Visual | null;
  getShownWorkState: () => string | null;
  handleVideoInvalid: () => Visual | null;
  isOneShotActive: () => boolean;
  requestWorkState: (state: string | null) => Visual;
  startOneShot: (kind: 'click' | 'idle') => void;
}

interface MachineModule {
  ANIMATION_DWELL_MS: number;
  createAnimationStateMachine: (options?: Record<string, unknown>) => Machine;
}

const require = createRequire(import.meta.url);
const { ANIMATION_DWELL_MS, createAnimationStateMachine } =
  require('../../../runtime/electron-helper/renderer/animation-state-machine.js') as MachineModule;

function createScheduler(): Scheduler {
  let current = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const advance = (ms: number) => {
    current += ms;
    let fired = true;
    while (fired) {
      fired = false;
      for (const [handle, timer] of [...timers]) {
        if (timer.at <= current) {
          timers.delete(handle);
          timer.run();
          fired = true;
          break;
        }
      }
    }
  };
  return {
    now: () => current,
    schedule: (fn, ms) => {
      seq += 1;
      timers.set(seq, { at: current + ms, run: fn });
      return seq;
    },
    cancel: (handle) => {
      timers.delete(handle);
    },
    advance,
  };
}

function buildMachine() {
  const scheduler = createScheduler();
  const advances: Visual[] = [];
  const machine = createAnimationStateMachine({
    dwellMs: ANIMATION_DWELL_MS,
    now: scheduler.now,
    schedule: scheduler.schedule,
    cancel: scheduler.cancel,
    onDwellAdvance: (visual: Visual) => advances.push(visual),
  });
  return { machine, scheduler, advances };
}

describe('animation state machine', () => {
  it('默认驻留时长为 1200ms', () => {
    assert.equal(ANIMATION_DWELL_MS, 1200);
  });

  it('稳定非紧急态：仅一次快照，驻留到点自动切换，无需新快照', () => {
    const { machine, scheduler, advances } = buildMachine();
    const initial = machine.requestWorkState('working');
    assert.deepEqual(initial, { mode: 'work', workState: null });

    scheduler.advance(ANIMATION_DWELL_MS - 1);
    assert.equal(advances.length, 0);
    assert.equal(machine.getShownWorkState(), null);

    scheduler.advance(1);
    assert.deepEqual(advances, [{ mode: 'work', workState: 'working' }]);
    assert.equal(machine.getShownWorkState(), 'working');
  });

  it('连续 thinking→working→result 快速翻转：驻留按最后一次变化重排，到点提交 result', () => {
    const { machine, scheduler, advances } = buildMachine();
    machine.requestWorkState('thinking');
    scheduler.advance(400);
    machine.requestWorkState('working');
    scheduler.advance(400);
    machine.requestWorkState('result');
    assert.equal(advances.length, 0);
    assert.equal(machine.getShownWorkState(), null);

    scheduler.advance(ANIMATION_DWELL_MS - 1);
    assert.equal(advances.length, 0);

    scheduler.advance(1);
    assert.deepEqual(advances, [{ mode: 'work', workState: 'result' }]);
  });

  it('驻留未满不切换：未达驻留时长不提交，且不产生提前回调', () => {
    const { machine, scheduler, advances } = buildMachine();
    machine.requestWorkState('working');
    scheduler.advance(ANIMATION_DWELL_MS - 100);
    assert.equal(advances.length, 0);
    assert.equal(machine.getShownWorkState(), null);
  });

  it('waiting/error/success 立即切换，并清除尚未到点的驻留计时', () => {
    for (const urgent of ['waiting', 'error', 'success']) {
      const { machine, scheduler, advances } = buildMachine();
      machine.requestWorkState('working');
      const visual = machine.requestWorkState(urgent);
      assert.deepEqual(visual, { mode: 'work', workState: urgent });
      assert.equal(machine.getShownWorkState(), urgent);

      scheduler.advance(ANIMATION_DWELL_MS * 4);
      assert.equal(advances.length, 0);
      assert.equal(machine.getShownWorkState(), urgent);
    }
  });

  it('点击单次动作不被紧急态打断，播完后再切到最新工作状态', () => {
    const { machine, scheduler, advances } = buildMachine();
    machine.requestWorkState('working');
    scheduler.advance(ANIMATION_DWELL_MS);
    assert.equal(machine.getShownWorkState(), 'working');
    const advanceCount = advances.length;

    machine.startOneShot('click');
    const during = machine.requestWorkState('waiting');
    assert.deepEqual(during, { mode: 'oneshot' });
    assert.equal(machine.isOneShotActive(), true);
    assert.equal(machine.getShownWorkState(), 'working');
    assert.equal(advances.length, advanceCount);

    const ended = machine.endOneShot();
    assert.deepEqual(ended, { mode: 'work', workState: 'waiting' });
    assert.equal(machine.isOneShotActive(), false);
  });

  it('随机空闲单次动作可被紧急态立即打断', () => {
    const { machine } = buildMachine();
    machine.startOneShot('idle');
    assert.equal(machine.isOneShotActive(), true);

    const visual = machine.requestWorkState('error');
    assert.deepEqual(visual, { mode: 'work', workState: 'error' });
    assert.equal(machine.isOneShotActive(), false);
    assert.equal(machine.getShownWorkState(), 'error');
  });

  it('单次结束切到最终状态：播放期间多次目标变化以最后一次为准', () => {
    const { machine } = buildMachine();
    machine.startOneShot('click');
    machine.requestWorkState('working');
    machine.requestWorkState('success');
    const ended = machine.endOneShot();
    assert.deepEqual(ended, { mode: 'work', workState: 'success' });
  });

  it('视频出错后单次状态收敛，不残留在单次态', () => {
    const { machine } = buildMachine();
    machine.startOneShot('click');
    machine.requestWorkState('working');
    const visual = machine.handleVideoInvalid();
    assert.deepEqual(visual, { mode: 'work', workState: 'working' });
    assert.equal(machine.isOneShotActive(), false);

    const fresh = buildMachine();
    assert.equal(fresh.machine.handleVideoInvalid(), null);
  });

  it('拖拽清除驻留：cancelDwell 后到点不再提交', () => {
    const { machine, scheduler, advances } = buildMachine();
    machine.requestWorkState('working');
    machine.cancelDwell();
    scheduler.advance(ANIMATION_DWELL_MS * 3);
    assert.equal(advances.length, 0);
    assert.equal(machine.getShownWorkState(), null);
  });

  it('拖拽打断单次动作：cancelOneShot 后不再停留在单次态', () => {
    const { machine } = buildMachine();
    machine.startOneShot('click');
    machine.requestWorkState('working');
    assert.equal(machine.isOneShotActive(), true);

    machine.cancelOneShot();
    assert.equal(machine.isOneShotActive(), false);
    const visual = machine.requestWorkState('working');
    assert.deepEqual(visual, { mode: 'work', workState: null });
  });
});
