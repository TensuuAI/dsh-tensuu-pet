'use strict';
/**
 * Electron Preload：向桌宠渲染层暴露受控 IPC 接口（关闭 nodeIntegration，开启 contextIsolation）。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/preload
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tensuuPet', {
  apiBase: 'dsh-pet://host/dsh-tensuu-pet',

  /** 上报当前可交互控件矩形（窗口内 DIP 坐标）与拖拽态，供主进程精准开关点击穿透。 */
  setInteractiveRects(rects, dragging) {
    ipcRenderer.send('pet:interactive-rects', {
      rects: Array.isArray(rects) ? rects : [],
      dragging: Boolean(dragging),
    });
  },

  /** 增量移动桌宠窗口位置。 */
  moveWindowBy(dx, dy) {
    ipcRenderer.send('pet:move-by', { dx: Math.round(dx), dy: Math.round(dy) });
  },

  /** 设置是否始终置顶。 */
  setAlwaysOnTop(flag) {
    ipcRenderer.send('pet:set-topmost', Boolean(flag));
  },

  /** 状态配置单一入口：完整宿主配置交给主进程按有效字段去重后应用。 */
  applyHostConfig(config) {
    ipcRenderer.send('pet:host-config', config && typeof config === 'object' ? config : {});
  },

  /** 当用户点击卡片里的输入框时请求键盘焦点，使文本输入在各平台可靠生效。 */
  requestKeyboardFocus() {
    ipcRenderer.send('pet:request-focus');
  },

  /** 弹出操作系统原生通知（点击后回调 onNotificationClick）。 */
  showNativeNotification(payload) {
    ipcRenderer.send('pet:notify', payload);
  },

  /** 监听原生系统通知被用户点击的事件。 */
  onNotificationClick(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('pet:notification-clicked', handler);
    return () => ipcRenderer.removeListener('pet:notification-clicked', handler);
  },

  /** 监听系统托盘菜单发起的操作（如展开卡片）。 */
  onTrayAction(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('pet:tray-action', handler);
    return () => ipcRenderer.removeListener('pet:tray-action', handler);
  },

  /** 监听主窗口显示状态变化（隐藏/显示/最小化/恢复与首次加载）。 */
  onVisibilityChange(callback) {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('pet:visibility', handler);
    return () => ipcRenderer.removeListener('pet:visibility', handler);
  },
});
