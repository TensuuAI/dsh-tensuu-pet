/**
 * 桌宠动画状态机：决定工作状态驻留与单次动作让位，不接触 DOM、视频与素材选择。
 * 时间与调度器由构造参数注入，便于脱离浏览器断言驻留与让位规则。
 * 不变量：非紧急态须驻留 dwellMs 后才切换；点击单次动作播完才收敛到最新工作状态。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/animation-state-machine
 */
(function attachAnimationStateMachine(globalScope) {
  'use strict';

  const ANIMATION_DWELL_MS = 1200;
  const DEFAULT_URGENT_STATES = ['waiting', 'error', 'success'];

  /**
   * 创建动画状态机。
   *
   * @param options - `dwellMs` 驻留时长；`urgentStates` 立即切换的状态集合；`now` 取时函数；`schedule`/`cancel` 定时器；`onDwellAdvance` 驻留到点回调。
   * @returns 状态机方法集合；`requestWorkState` 返回当前应播放的视觉目标。
   */
  function createAnimationStateMachine(options) {
    const opts = options || {};
    const dwellMs = Number(opts.dwellMs) > 0 ? Number(opts.dwellMs) : ANIMATION_DWELL_MS;
    const urgentStates = new Set(Array.isArray(opts.urgentStates) ? opts.urgentStates : DEFAULT_URGENT_STATES);
    const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    const schedule = typeof opts.schedule === 'function' ? opts.schedule : (fn, ms) => setTimeout(fn, ms);
    const cancel = typeof opts.cancel === 'function' ? opts.cancel : (handle) => clearTimeout(handle);
    const onDwellAdvance = typeof opts.onDwellAdvance === 'function' ? opts.onDwellAdvance : () => {};

    let shownWorkState = null;
    let desiredWorkState = null;
    let pendingWorkState = null;
    let pendingSinceMs = 0;
    let dwellHandle = null;
    let oneShotKind = null;

    function workVisual() {
      return { mode: 'work', workState: shownWorkState };
    }

    function clearDwell() {
      if (dwellHandle !== null) {
        cancel(dwellHandle);
        dwellHandle = null;
      }
    }

    function resetPending() {
      clearDwell();
      pendingWorkState = null;
      pendingSinceMs = 0;
    }

    function commitPending() {
      shownWorkState = pendingWorkState;
      resetPending();
    }

    function commitDesired() {
      shownWorkState = desiredWorkState;
      resetPending();
    }

    function armDwell() {
      clearDwell();
      const remaining = Math.max(0, dwellMs - (now() - pendingSinceMs));
      dwellHandle = schedule(function onDwellTimer() {
        dwellHandle = null;
        if (oneShotKind !== null || pendingWorkState === null) return;
        if (now() - pendingSinceMs < dwellMs) {
          armDwell();
          return;
        }
        commitPending();
        onDwellAdvance(workVisual());
      }, remaining);
    }

    function startOneShot(kind) {
      oneShotKind = kind === 'idle' ? 'idle' : 'click';
      resetPending();
    }

    function endOneShot() {
      if (oneShotKind === null) return null;
      oneShotKind = null;
      commitDesired();
      return workVisual();
    }

    function handleVideoInvalid() {
      resetPending();
      if (oneShotKind === null) return null;
      oneShotKind = null;
      commitDesired();
      return workVisual();
    }

    function cancelDwell() {
      resetPending();
    }

    function cancelOneShot() {
      oneShotKind = null;
    }

    function requestWorkState(nextState) {
      desiredWorkState = nextState;
      if (oneShotKind !== null) {
        // 点击单次动作须播完再收敛；空闲随机动作遇到紧急态立即让位。
        if (oneShotKind === 'idle' && urgentStates.has(nextState)) {
          oneShotKind = null;
          shownWorkState = nextState;
          resetPending();
          return workVisual();
        }
        return { mode: 'oneshot' };
      }
      if (urgentStates.has(nextState)) {
        shownWorkState = nextState;
        resetPending();
        return workVisual();
      }
      if (shownWorkState === nextState) {
        resetPending();
        return workVisual();
      }
      if (pendingWorkState !== nextState) {
        pendingWorkState = nextState;
        pendingSinceMs = now();
        armDwell();
        return workVisual();
      }
      if (now() - pendingSinceMs >= dwellMs) {
        commitPending();
        return workVisual();
      }
      if (dwellHandle === null) armDwell();
      return workVisual();
    }

    function isOneShotActive() {
      return oneShotKind !== null;
    }

    function getShownWorkState() {
      return shownWorkState;
    }

    return {
      cancelDwell: cancelDwell,
      cancelOneShot: cancelOneShot,
      endOneShot: endOneShot,
      getShownWorkState: getShownWorkState,
      handleVideoInvalid: handleVideoInvalid,
      isOneShotActive: isOneShotActive,
      requestWorkState: requestWorkState,
      startOneShot: startOneShot,
    };
  }

  const api = {
    ANIMATION_DWELL_MS: ANIMATION_DWELL_MS,
    createAnimationStateMachine: createAnimationStateMachine,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (globalScope) globalScope.TensuuAnimationStateMachine = api;
})(typeof window === 'undefined' ? null : window);
