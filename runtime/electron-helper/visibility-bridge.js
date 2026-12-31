'use strict';
/**
 * 把 BrowserWindow 自身的显示状态折算为渲染层可见性事件。
 * 监听窗口原生 show/hide/minimize/restore 与首次 did-finish-load，避免在各调用点分散上报。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/visibility-bridge
 */

function isWindowHidden(win) {
  return !win.isVisible() || win.isMinimized();
}

/**
 * @param {import('electron').BrowserWindow} win
 * @param {{ channel?: string, onChange?: (hidden: boolean) => void }} [options]
 * @returns {() => void} 解除监听
 */
function attachVisibilityBridge(win, options = {}) {
  const channel = options.channel || 'pet:visibility';
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  let lastHidden = null;

  const emit = () => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    const hidden = isWindowHidden(win);
    if (hidden === lastHidden) return;
    lastHidden = hidden;
    win.webContents.send(channel, { hidden });
    if (onChange) onChange(hidden);
  };

  const onLoaded = () => {
    lastHidden = null;
    emit();
  };

  const events = ['show', 'hide', 'minimize', 'restore'];
  for (const event of events) win.on(event, emit);
  win.webContents.on('did-finish-load', onLoaded);

  return () => {
    if (!win || win.isDestroyed()) return;
    for (const event of events) win.removeListener(event, emit);
    if (!win.webContents.isDestroyed()) win.webContents.removeListener('did-finish-load', onLoaded);
  };
}

module.exports = { attachVisibilityBridge, isWindowHidden };
