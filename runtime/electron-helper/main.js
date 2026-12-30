'use strict';
/**
 * 天枢工作桌宠（DSH Tensuu Pet）Electron Helper 主进程入口。
 *
 * 负责创建透明无边框桌面窗口、挂载 `dsh-pet://` 通信协议桥、管理跨平台点击穿透、
 * 原生系统通知、系统托盘以及宿主存活看门狗。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/main
 */
const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, Notification, app, ipcMain, nativeImage, protocol, screen } = require('electron');
const { createBridge } = require('./main/bridge.js');
const { sessionNotifyTag } = require('./main/notify-tag.js');
const { createTray } = require('./main/tray.js');
const { createSingleInstance } = require('./platform/single-instance.js');
const { foregroundIsFullscreen } = require('./platform/fullscreen-watch.js');
const { dshHomeDir, resolveUserDataDir } = require('./main/user-data.js');
const { HOST_POLL_MS, hostIsGone, isBrokenPipeError, parseHostPid } = require('./platform/host-liveness.js');
const { POINTER_POLL_MS } = require('./platform/pointer-target.js');
const {
  TASKBAR_WATCHDOG_TICK_MS,
  shouldRunTaskbarWatchdog,
  taskbarWatchdogEnabledFromEnv,
} = require('./platform/taskbar-watchdog.js');
const { topmostLevel } = require('./platform/topmost-watchdog.js');
const { trayPlatform } = require('./platform/tray-platform.js');
const {
  WINDOW_WIDTH,
  WINDOW_HEIGHT,
  designWindowBounds,
  positionedWindowBounds,
  resetWindowBounds,
} = require('./platform/window-bounds.js');

const ASSETS_ROOT = path.resolve(__dirname, '..', '..', 'assets');
const HOST_PID = parseHostPid(process.env.DSH_TENSUU_PET_HOST_PID);
const BRIDGE_TOKEN = String(process.env.DSH_TENSUU_PET_BRIDGE_TOKEN || '');

// 确保受限环境下的 userData 目录可写
try {
  const decided = resolveUserDataDir({
    currentDir: app.getPath('userData'),
    dshHome: dshHomeDir(),
    appMode: false,
  });
  if (decided.fallback) app.setPath('userData', decided.dir);
} catch {
  /* 忽略 */
}

// 注册特权协议，使渲染层可以正常 fetch 并流式播放 WebM 视频
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dsh-pet',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

if (trayPlatform(process.platform).hideDock && app.dock) {
  app.dock.hide();
}

/** @type {BrowserWindow | null} */
let mainWin = null;
/** @type {((action: string) => { ok: boolean; delivery?: string; error?: { code: string; message: string } }) | null} */
let controlAction = null;
let trayCtrl = null;
let latestConfig = {};
let interactiveRects = [];
let isDragging = false;
let isIgnoringMouse = true;
let pointerTimer = null;
let hostTimer = null;
let taskbarTimer = null;
let shuttingDown = false;
let instanceLock = null;
let standbyTimer = null;
let fullscreenTimer = null;
let configPollTimer = null;
let hiddenForFullscreen = false;
let userHidden = false;
let windowAlwaysOnTop = true;
let hideOnFullscreen = true;
/** @type {Map<string, Electron.Notification>} */
const sessionNotifications = new Map();

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (pointerTimer) clearInterval(pointerTimer);
  if (hostTimer) clearInterval(hostTimer);
  if (taskbarTimer) clearInterval(taskbarTimer);
  if (standbyTimer) clearInterval(standbyTimer);
  if (fullscreenTimer) clearInterval(fullscreenTimer);
  if (configPollTimer) clearInterval(configPollTimer);
  instanceLock?.release();
  trayCtrl?.destroy();
  bridge.close();
  controlAction = null;
  if (mainWin && !mainWin.isDestroyed()) mainWin.destroy();
  app.exit(0);
}

process.stdout.on('error', (err) => {
  if (isBrokenPipeError(err)) shutdown();
});
process.stderr.on('error', (err) => {
  if (isBrokenPipeError(err)) shutdown();
});

function helperNotReady() {
  return { ok: false, error: { code: 'helper-not-ready', message: '桌宠窗口尚未就绪' } };
}

const bridge = createBridge({
  token: BRIDGE_TOKEN,
  onQuit: shutdown,
  onControl: (action) => (controlAction ? controlAction(action) : helperNotReady()),
});

function applyIgnoreMouse(nextIgnore) {
  if (!mainWin || mainWin.isDestroyed() || nextIgnore === isIgnoringMouse) return;
  isIgnoringMouse = nextIgnore;
  mainWin.setIgnoreMouseEvents(nextIgnore, { forward: true });
}

function pointInsideAnyRect(winBounds, point, rects) {
  const localX = point.x - winBounds.x;
  const localY = point.y - winBounds.y;
  for (const rect of rects) {
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
    if (
      localX >= rect.x - 4 &&
      localX <= rect.x + rect.width + 4 &&
      localY >= rect.y - 4 &&
      localY <= rect.y + rect.height + 4
    ) {
      return true;
    }
  }
  return false;
}

function startPointerPoll() {
  pointerTimer = setInterval(() => {
    if (!mainWin || mainWin.isDestroyed() || !mainWin.isVisible()) return;
    if (isDragging) {
      applyIgnoreMouse(false);
      return;
    }
    const point = screen.getCursorScreenPoint();
    const bounds = mainWin.getBounds();
    const inWindow =
      point.x >= bounds.x &&
      point.x < bounds.x + bounds.width &&
      point.y >= bounds.y &&
      point.y < bounds.y + bounds.height;
    if (!inWindow) {
      applyIgnoreMouse(true);
      return;
    }
    const hit = pointInsideAnyRect(bounds, point, interactiveRects);
    applyIgnoreMouse(!hit);
  }, POINTER_POLL_MS);
  pointerTimer.unref?.();
}

function windowBoundsAt(x, y) {
  if (screen.getAllDisplays().length === 0) return designWindowBounds(x, y);
  const center = { x: x + WINDOW_WIDTH / 2, y: y + WINDOW_HEIGHT / 2 };
  const target = screen.getDisplayNearestPoint(center) || screen.getPrimaryDisplay();
  return positionedWindowBounds(x, y, target.workArea);
}

function createWindow() {
  const primary = screen.getPrimaryDisplay().workArea;
  const initialX = Math.round(primary.x + primary.width - WINDOW_WIDTH - 20);
  const initialY = Math.round(primary.y + primary.height - WINDOW_HEIGHT - 12);

  mainWin = new BrowserWindow({
    x: initialX,
    y: initialY,
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: windowAlwaysOnTop,
    focusable: true,
    show: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  applyAlwaysOnTop(windowAlwaysOnTop);
  mainWin.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: false });
  mainWin.setIgnoreMouseEvents(true, { forward: true });
  isIgnoringMouse = true;

  const win = mainWin;
  let loaded = false;
  let previous;
  function reportWindow() {
    if (shuttingDown || win.isDestroyed()) return;
    const b = win.getBounds();
    const visible =
      loaded &&
      win.isVisible() &&
      !win.isMinimized() &&
      screen
        .getAllDisplays()
        .some(
          ({ workArea: a }) =>
            b.x < a.x + a.width && b.y < a.y + a.height && b.x + b.width > a.x && b.y + b.height > a.y,
        );
    if (previous === visible) return;
    previous = visible;
    process.stdout.write(`TENSUU_WINDOW:${JSON.stringify({ visible, loaded, bounds: b })}\n`);
  }
  controlAction = (action) => {
    if (win.isDestroyed() || win.webContents.isDestroyed() || !loaded) return helperNotReady();
    if (action === 'reset') win.setBounds(resetWindowBounds(screen.getPrimaryDisplay().workArea), false);
    if (win.isMinimized()) win.restore();
    win.showInactive();
    if (action === 'card') win.webContents.send('pet:tray-action', { action: 'toggle-card' });
    reportWindow();
    return { ok: true, delivery: action === 'card' ? 'dispatched' : 'applied' };
  };
  for (const event of ['show', 'hide', 'move', 'restore', 'minimize']) win.on(event, reportWindow);
  screen.on('display-removed', reportWindow);
  screen.on('display-metrics-changed', reportWindow);
  win.webContents.on('did-finish-load', () => {
    loaded = true;
    reportWindow();
  });
  win.webContents.on('render-process-gone', () => {
    if (!shuttingDown) app.exit(1);
  });
  void win.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch((error) => {
    console.error('桌宠窗口加载失败', error.message);
    if (!shuttingDown) app.exit(1);
  });
}

function applyAlwaysOnTop(onTop) {
  windowAlwaysOnTop = Boolean(onTop);
  if (!mainWin || mainWin.isDestroyed()) return;
  mainWin.setAlwaysOnTop(windowAlwaysOnTop, windowAlwaysOnTop ? topmostLevel(process.platform) : 'normal');
}

function startFullscreenWatch() {
  if (fullscreenTimer) clearInterval(fullscreenTimer);
  fullscreenTimer = setInterval(() => {
    void syncFullscreenVisibility();
  }, 1500);
  fullscreenTimer.unref?.();
}

async function syncFullscreenVisibility() {
  if (!mainWin || mainWin.isDestroyed() || !hideOnFullscreen) {
    if (hiddenForFullscreen && mainWin && !mainWin.isDestroyed() && !userHidden) {
      mainWin.show();
      hiddenForFullscreen = false;
    }
    return;
  }
  const fullscreen = await foregroundIsFullscreen(screen.getAllDisplays());
  if (fullscreen && mainWin.isVisible()) {
    mainWin.hide();
    hiddenForFullscreen = true;
    return;
  }
  if (!fullscreen && hiddenForFullscreen && !userHidden) {
    mainWin.show();
    hiddenForFullscreen = false;
  }
}

function resolveNotificationIcon(iconNameOrKind) {
  const safeName = String(iconNameOrKind || '').replace(/[^a-z0-9_-]/giu, '');
  const candidates = [
    safeName ? `${safeName}.png` : '',
    safeName ? `notify-${safeName}.png` : '',
    'notify-done.png',
  ].filter(Boolean);
  for (const file of candidates) {
    const fullPath = path.join(ASSETS_ROOT, 'pic', file);
    if (fs.existsSync(fullPath)) return nativeImage.createFromPath(fullPath);
  }
  const fallback = path.join(ASSETS_ROOT, 'logo.png');
  return fs.existsSync(fallback) ? nativeImage.createFromPath(fallback) : undefined;
}

function registerIpc() {
  ipcMain.on('pet:interactive-rects', (_event, payload) => {
    interactiveRects = Array.isArray(payload?.rects) ? payload.rects : [];
    isDragging = Boolean(payload?.dragging);
    if (isDragging) applyIgnoreMouse(false);
  });

  ipcMain.on('pet:move-by', (_event, payload) => {
    if (!mainWin || mainWin.isDestroyed()) return;
    const dx = Number(payload?.dx) || 0;
    const dy = Number(payload?.dy) || 0;
    if (dx === 0 && dy === 0) return;
    const cur = mainWin.getBounds();
    mainWin.setBounds(windowBoundsAt(cur.x + dx, cur.y + dy), false);
  });

  ipcMain.on('pet:set-topmost', (_event, flag) => {
    applyAlwaysOnTop(Boolean(flag));
  });

  ipcMain.on('pet:window-config', (_event, payload) => {
    hideOnFullscreen = payload?.hideOnFullscreen !== false;
    applyAlwaysOnTop(payload?.alwaysOnTop !== false);
    void syncFullscreenVisibility();
  });

  ipcMain.on('pet:host-config', (_event, payload) => {
    applyHostConfig(payload);
  });

  ipcMain.on('pet:request-focus', () => {
    if (!mainWin || mainWin.isDestroyed()) return;
    applyIgnoreMouse(false);
    mainWin.focus();
  });

  ipcMain.on('pet:notify', (_event, payload) => {
    if (!Notification.isSupported()) return;
    const title = String(payload?.title || '天枢桌宠').slice(0, 120);
    const body = String(payload?.body || '').slice(0, 240);
    const sessionId = typeof payload?.sessionId === 'string' && payload.sessionId ? payload.sessionId : '';
    if (sessionId) {
      const previous = sessionNotifications.get(sessionId);
      if (previous) {
        try {
          previous.close();
        } catch {
          /* 旧通知可能已被系统回收 */
        }
      }
    }
    const notification = new Notification({
      title,
      body,
      icon: resolveNotificationIcon(payload?.icon || payload?.kind),
      silent: false,
      ...(sessionId ? { tag: sessionNotifyTag(sessionId) } : {}),
    });
    notification.on('click', () => {
      if (mainWin && !mainWin.isDestroyed()) {
        if (!mainWin.isVisible()) mainWin.show();
        mainWin.webContents.send('pet:notification-clicked', {
          kind: payload?.kind || 'done',
          sessionId: payload?.sessionId || null,
          interactionId: payload?.interactionId || null,
        });
      }
    });
    notification.on('close', () => {
      if (sessionId && sessionNotifications.get(sessionId) === notification) {
        sessionNotifications.delete(sessionId);
      }
    });
    if (sessionId) sessionNotifications.set(sessionId, notification);
    notification.show();
  });
}

function ensureTray() {
  const wantTray = latestConfig.trayEnabled !== false;
  if (!wantTray) {
    trayCtrl?.destroy();
    trayCtrl = null;
    return;
  }
  if (trayCtrl) {
    trayCtrl.refresh();
    return;
  }
  try {
    trayCtrl = createTray({
      assetsRoot: ASSETS_ROOT,
      isVisible: () => Boolean(mainWin && !mainWin.isDestroyed() && mainWin.isVisible()),
      onToggleVisible: () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        if (mainWin.isVisible()) {
          userHidden = true;
          mainWin.hide();
        } else {
          userHidden = false;
          hiddenForFullscreen = false;
          mainWin.show();
        }
      },
      onOpenCard: () => {
        if (!mainWin || mainWin.isDestroyed()) return;
        if (!mainWin.isVisible()) mainWin.show();
        mainWin.webContents.send('pet:tray-action', { action: 'open-card' });
      },
      onRevealHost: () => {
        void bridge.request('POST', '/dsh-tensuu-pet/reveal');
      },
      onUpdateConfig: (patch) => {
        latestConfig = { ...latestConfig, ...patch };
        trayCtrl?.refresh();
        void bridge.request('PUT', '/dsh-tensuu-pet/config', JSON.stringify(patch));
      },
      getConfig: () => latestConfig,
    });
  } catch {
    trayCtrl = null;
  }
}

function applyHostConfig(next) {
  if (!next || typeof next !== 'object') return;
  latestConfig = { ...latestConfig, ...next };
  hideOnFullscreen = latestConfig.hideOnFullscreen !== false;
  applyAlwaysOnTop(latestConfig.alwaysOnTop !== false);
  ensureTray();
  void syncFullscreenVisibility();
}

async function syncConfigFromHost() {
  try {
    const res = await bridge.request('GET', '/dsh-tensuu-pet/config');
    if (res.status === 200 && res.body) {
      applyHostConfig(JSON.parse(res.body));
    }
  } catch {
    /* 忽略初始同步失败 */
  }
}

function startConfigPoll() {
  if (configPollTimer) clearInterval(configPollTimer);
  configPollTimer = setInterval(() => {
    void syncConfigFromHost();
  }, 2000);
  configPollTimer.unref?.();
}

async function bootDesktopPet() {
  bridge.registerProtocol(protocol);
  await bridge.start();
  registerIpc();
  createWindow();
  startPointerPoll();
  startFullscreenWatch();
  await syncConfigFromHost();
  hideOnFullscreen = latestConfig.hideOnFullscreen !== false;
  applyAlwaysOnTop(latestConfig.alwaysOnTop !== false);
  ensureTray();
  startConfigPoll();

  if (
    shouldRunTaskbarWatchdog(
      process.platform,
      taskbarWatchdogEnabledFromEnv(process.env.DSH_TENSUU_PET_TASKBAR_WATCHDOG),
    )
  ) {
    taskbarTimer = setInterval(() => {
      if (mainWin && !mainWin.isDestroyed()) mainWin.setSkipTaskbar(true);
    }, TASKBAR_WATCHDOG_TICK_MS);
    taskbarTimer.unref?.();
  }
}

app.whenReady().then(async () => {
  instanceLock = createSingleInstance({ lockDir: app.getPath('userData') });
  if (instanceLock.tryAcquire() !== 'primary') {
    // 待命进程不会建窗，必须先告诉宿主握手已完成，否则 15 秒后会被当成启动失败并反复拉起。
    process.stdout.write(`TENSUU_WINDOW:${JSON.stringify({ standby: true, visible: false, loaded: false })}\n`);
    standbyTimer = setInterval(() => {
      if (shuttingDown || !instanceLock) return;
      if (instanceLock.tryAcquire() === 'primary') {
        clearInterval(standbyTimer);
        standbyTimer = null;
        instanceLock.startHeartbeat();
        // 接管后才会建窗并发 bridge ready；先通知宿主重新开始握手计时。
        process.stdout.write(
          `TENSUU_WINDOW:${JSON.stringify({ takingOver: true, standby: false, visible: false, loaded: false })}\n`,
        );
        void bootDesktopPet();
      }
    }, 3_000);
    standbyTimer.unref?.();
  } else {
    instanceLock.startHeartbeat();
    await bootDesktopPet();
  }

  if (HOST_PID > 0 && !hostTimer) {
    hostTimer = setInterval(() => {
      if (hostIsGone(HOST_PID)) shutdown();
    }, HOST_POLL_MS);
    hostTimer.unref?.();
  }
});

app.on('window-all-closed', () => {
  /* 保持托盘存活，直到宿主发出 /quit */
});
