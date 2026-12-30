'use strict';
/**
 * 把成品配置折成托盘菜单勾选态，供主进程在外部改配置后刷新。
 */

function trayMenuState(cfg) {
  const sizePx = Number(cfg?.sizePx) || 340;
  return {
    sizePx,
    sizeSmall: sizePx <= 280,
    sizeMedium: sizePx > 280 && sizePx < 400,
    sizeLarge: sizePx >= 400,
    petBubbleMode: cfg?.petBubbleMode === true,
    autoExpandCard: Boolean(cfg?.autoExpandCard),
    notificationsEnabled: cfg?.notificationsEnabled !== false,
    clickSoundEnabled: cfg?.clickSoundEnabled !== false,
    idleRandomAnimations: cfg?.idleRandomAnimations !== false,
    alwaysOnTop: cfg?.alwaysOnTop !== false,
    hideOnFullscreen: cfg?.hideOnFullscreen !== false,
    automationSilent: Boolean(cfg?.automationSilent),
  };
}

module.exports = { trayMenuState };
