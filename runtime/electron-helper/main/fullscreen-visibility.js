'use strict';
/**
 * 全屏自动隐藏控制器：把异步全屏探测与窗口显隐、用户操作、配置切换收敛到一个状态机。
 *
 * 不变量：探测结果只在发起时捕获的窗口实例、配置与状态代次都未变化时生效；任何状态变更
 * （停用、手动隐藏/显示、显式显示、窗口关闭/销毁）都立即递增代次使在途结果失效。同一时刻
 * 至多一个探测在途（单飞），期间到达的同步请求合并为结束后的一次补发；用户手动隐藏且非
 * 全屏导致时跳过探测，停用时不保留计时器。只依赖注入的探测与窗口接口，主进程负责接线。
 * 清理顺序：dispose 先失效代次再停计时器，之后不再发起探测或窗口调用。
 */

const DEFAULT_INTERVAL_MS = 1500;

/**
 * @param {{
 *   detect: () => Promise<boolean>;
 *   getWindow: () => ({ isDestroyed?: () => boolean, isVisible: () => boolean, hide: () => void, show: () => void } | null);
 *   intervalMs?: number;
 *   setIntervalImpl?: typeof setInterval;
 *   clearIntervalImpl?: typeof clearInterval;
 * }} options
 * @returns {{
 *   start: () => void,
 *   dispose: () => void,
 *   invalidate: () => void,
 *   sync: () => Promise<void>,
 *   setHideOnFullscreen: (enabled: boolean) => void,
 *   explicitShow: () => void,
 *   markUserHidden: () => void,
 *   isUserHidden: () => boolean,
 *   isHiddenForFullscreen: () => boolean,
 *   isProbeActive: () => boolean,
 *   isTimerArmed: () => boolean
 * }}
 */
function createFullscreenVisibility(options) {
  const detect = options.detect;
  const getWindow = options.getWindow;
  const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : DEFAULT_INTERVAL_MS;
  const setIntervalImpl = typeof options.setIntervalImpl === 'function' ? options.setIntervalImpl : setInterval;
  const clearIntervalImpl = typeof options.clearIntervalImpl === 'function' ? options.clearIntervalImpl : clearInterval;

  let timer = null;
  let disposed = false;
  let hideOnFullscreen = true;
  let userHidden = false;
  let hiddenForFullscreen = false;
  let generation = 0;
  let inFlight = false;
  let pending = false;

  function isAlive(win) {
    return Boolean(win) && !(typeof win.isDestroyed === 'function' && win.isDestroyed());
  }

  function invalidate() {
    generation += 1;
  }

  function armTimer() {
    if (timer !== null || disposed || !hideOnFullscreen) return;
    timer = setIntervalImpl(() => {
      void sync();
    }, intervalMs);
    timer.unref?.();
  }

  function disarmTimer() {
    if (timer === null) return;
    clearIntervalImpl(timer);
    timer = null;
  }

  function restoreIfNeeded() {
    if (!hiddenForFullscreen) return;
    const win = getWindow();
    if (isAlive(win) && !userHidden) win.show();
    hiddenForFullscreen = false;
  }

  function applyLayout(fullscreen) {
    const win = getWindow();
    if (!isAlive(win)) return;
    if (fullscreen) {
      if (userHidden || !win.isVisible()) return;
      win.hide();
      hiddenForFullscreen = true;
      return;
    }
    if (!hiddenForFullscreen) return;
    if (!userHidden) win.show();
    hiddenForFullscreen = false;
  }

  async function sync() {
    if (disposed) return;
    const win = getWindow();
    if (!hideOnFullscreen || !isAlive(win)) {
      restoreIfNeeded();
      return;
    }
    if (userHidden && !hiddenForFullscreen) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    try {
      do {
        pending = false;
        const token = generation;
        const target = getWindow();
        if (!hideOnFullscreen || !isAlive(target)) {
          if (!hideOnFullscreen) restoreIfNeeded();
          break;
        }
        let fullscreen = false;
        try {
          fullscreen = await detect();
        } catch {
          fullscreen = false;
        }
        // 探测在途期间任何状态变化（停用、手动显隐、显式显示、窗口关闭/替换）都会递增代次并使结果失效。
        const stillValid =
          !disposed && token === generation && hideOnFullscreen && getWindow() === target && isAlive(target);
        if (stillValid) {
          try {
            applyLayout(fullscreen);
          } catch {
            /* 窗口在判定与调用之间失效时保持现状 */
          }
        }
      } while (pending && !disposed);
    } finally {
      inFlight = false;
      if (pending && !disposed) {
        pending = false;
        void sync();
      }
    }
  }

  function setHideOnFullscreen(enabled) {
    const next = enabled !== false;
    hideOnFullscreen = next;
    invalidate();
    if (next) armTimer();
    else disarmTimer();
    void sync();
  }

  function explicitShow() {
    userHidden = false;
    hiddenForFullscreen = false;
    invalidate();
    armTimer();
  }

  function markUserHidden() {
    userHidden = true;
    invalidate();
  }

  function start() {
    if (disposed) return;
    armTimer();
    void sync();
  }

  function dispose() {
    disposed = true;
    invalidate();
    disarmTimer();
  }

  return {
    start,
    dispose,
    invalidate,
    sync,
    setHideOnFullscreen,
    explicitShow,
    markUserHidden,
    isUserHidden: () => userHidden,
    isHiddenForFullscreen: () => hiddenForFullscreen,
    isProbeActive: () => inFlight,
    isTimerArmed: () => timer !== null,
  };
}

module.exports = { createFullscreenVisibility, DEFAULT_INTERVAL_MS };
