'use strict';
/**
 * 主进程配置协调器：renderer 转发的宿主快照统一经 applyHostConfig 进入，按主进程实际使用的字段
 * 去重后再触发窗口/全屏/托盘副作用。托盘操作只向宿主提交 PUT，本地状态只由宿主成功快照更新。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/main/config-sync
 */
const { trayMenuState } = require('./tray-menu-state.js');

const FALLBACK_CONFIG_SYNC_MS = 30_000;
const SHOW_RESYNC_MIN_MS = 10_000;

function normalizePatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value;
}

/**
 * @param {{
 *   fetchConfig: () => Promise<{ ok: boolean, config?: object }>;
 *   putConfig: (patch: object) => Promise<{ ok: boolean }>;
 *   applyWindow: (alwaysOnTop: boolean) => void;
 *   syncFullscreen: (hideOnFullscreen: boolean) => void;
 *   ensureTray: (trayEnabled: boolean) => void;
 *   refreshTray: () => void;
 * }} deps
 */
function createConfigSync(deps) {
  const fetchConfig = deps.fetchConfig;
  const putConfig = deps.putConfig;
  const applyWindow = deps.applyWindow;
  const syncFullscreen = deps.syncFullscreen;
  const ensureTray = deps.ensureTray;
  const refreshTray = deps.refreshTray;

  let latestConfig = {};
  let applied = null;
  let fallbackTimer = null;
  let inFlight = null;
  let lastSyncAt = 0;
  let generation = 0;
  let putQueue = Promise.resolve();
  let syncQueued = false;

  function effectiveOf(config) {
    return {
      alwaysOnTop: config.alwaysOnTop !== false,
      hideOnFullscreen: config.hideOnFullscreen !== false,
      trayEnabled: config.trayEnabled !== false,
      trayMenu: JSON.stringify(trayMenuState(config)),
    };
  }

  function applyHostConfig(next) {
    const normalized = normalizePatch(next);
    if (!normalized) return { applied: false, reason: 'invalid', sideEffects: [] };
    generation += 1;
    const before = applied;
    latestConfig = { ...latestConfig, ...normalized };
    const nextEffective = effectiveOf(latestConfig);
    const sideEffects = [];
    if (before === null) {
      applyWindow(nextEffective.alwaysOnTop);
      syncFullscreen(nextEffective.hideOnFullscreen);
      ensureTray(nextEffective.trayEnabled, latestConfig);
      sideEffects.push('window', 'fullscreen', 'tray');
    } else {
      if (nextEffective.alwaysOnTop !== before.alwaysOnTop) {
        applyWindow(nextEffective.alwaysOnTop);
        sideEffects.push('window');
      }
      if (nextEffective.hideOnFullscreen !== before.hideOnFullscreen) {
        syncFullscreen(nextEffective.hideOnFullscreen);
        sideEffects.push('fullscreen');
      }
      if (nextEffective.trayEnabled !== before.trayEnabled) {
        ensureTray(nextEffective.trayEnabled);
        sideEffects.push('tray');
      } else if (nextEffective.trayMenu !== before.trayMenu) {
        refreshTray();
        sideEffects.push('tray-refresh');
      }
    }
    applied = nextEffective;
    return { applied: sideEffects.length > 0, first: before === null, sideEffects };
  }

  async function syncFromHost() {
    if (inFlight) {
      // 在途 GET 属于旧代次：标记意图，待其结束后按当前代次补跑一轮，避免新同步意图被吞掉。
      syncQueued = true;
      return inFlight;
    }
    const startGeneration = generation;
    const request = (async () => {
      try {
        const result = await fetchConfig();
        if (!result || result.ok !== true) return { ok: false };
        if (generation !== startGeneration) return { ok: true, stale: true };
        lastSyncAt = Date.now();
        const outcome = applyHostConfig(result.config);
        return { ok: true, applied: outcome.applied, sideEffects: outcome.sideEffects };
      } catch {
        return { ok: false };
      } finally {
        inFlight = null;
        if (syncQueued) {
          syncQueued = false;
          void syncFromHost();
        }
      }
    })();
    inFlight = request;
    return request;
  }

  function updateFromTray(patch) {
    const normalized = normalizePatch(patch);
    if (!normalized) return Promise.resolve({ ok: false });
    const run = async () => {
      try {
        const result = await putConfig(normalized);
        if (result && result.ok === true) {
          generation += 1;
          // 宿主已确认写入：立即按新代次回读快照，让托盘状态尽快收敛到宿主事实。
          void syncFromHost();
          return { ok: true };
        }
        return { ok: false };
      } catch {
        return { ok: false };
      }
    };
    const next = putQueue.then(run, run);
    putQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function handleRendererReload() {
    return syncFromHost();
  }

  function handleWindowShown() {
    if (lastSyncAt > 0 && Date.now() - lastSyncAt < SHOW_RESYNC_MIN_MS)
      return Promise.resolve({ ok: true, skipped: true });
    return syncFromHost();
  }

  function startFallback() {
    stopFallback();
    fallbackTimer = setInterval(() => {
      void syncFromHost();
    }, FALLBACK_CONFIG_SYNC_MS);
    fallbackTimer.unref?.();
  }

  function stopFallback() {
    if (fallbackTimer !== null) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
  }

  return {
    applyHostConfig,
    syncFromHost,
    updateFromTray,
    handleRendererReload,
    handleWindowShown,
    startFallback,
    stopFallback,
    getConfig: () => latestConfig,
  };
}

module.exports = { createConfigSync, FALLBACK_CONFIG_SYNC_MS, SHOW_RESYNC_MIN_MS };
