'use strict';
/**
 * 系统托盘菜单：提供显示/隐藏桌宠、展开待办卡片、唤起 DSH 与核心偏好开关。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/tray
 */
const fs = require('node:fs');
const path = require('node:path');
const { Menu, Tray, nativeImage } = require('electron');
const { trayPlatform } = require('../platform/tray-platform.js');

/**
 * 创建系统托盘。
 *
 * @param {{
 *   assetsRoot: string;
 *   onToggleVisible: () => void;
 *   isVisible: () => boolean;
 *   onOpenCard: () => void;
 *   onRevealHost: () => void;
 *   onUpdateConfig: (patch: Record<string, unknown>) => void;
 *   getConfig: () => Record<string, unknown>;
 * }} deps
 */
function createTray(deps) {
  const platformSpec = trayPlatform(process.platform);
  const logoPath = path.join(deps.assetsRoot, 'logo.png');
  let icon = nativeImage.createEmpty();
  if (fs.existsSync(logoPath)) {
    icon = nativeImage.createFromPath(logoPath).resize({ width: 18, height: 18 });
    if (platformSpec.templateImage) icon.setTemplateImage(true);
  }

  const tray = new Tray(icon);
  tray.setToolTip('天枢工作桌宠 (DSH Tensuu Pet)');

  function buildMenu() {
    const cfg = deps.getConfig() || {};
    const sizePx = Number(cfg.sizePx) || 340;
    return Menu.buildFromTemplate([
      {
        label: deps.isVisible() ? '隐藏桌宠' : '显示桌宠',
        click: () => {
          deps.onToggleVisible();
          refresh();
        },
      },
      {
        label: '展开工作卡片',
        click: () => deps.onOpenCard(),
      },
      {
        label: '唤起 DSH 主窗口',
        click: () => deps.onRevealHost(),
      },
      { type: 'separator' },
      {
        label: '桌宠尺寸',
        submenu: [
          {
            label: '小号 (260px)',
            type: 'radio',
            checked: sizePx <= 280,
            click: () => deps.onUpdateConfig({ sizePx: 260 }),
          },
          {
            label: '中号 (340px)',
            type: 'radio',
            checked: sizePx > 280 && sizePx < 400,
            click: () => deps.onUpdateConfig({ sizePx: 340 }),
          },
          {
            label: '大号 (440px)',
            type: 'radio',
            checked: sizePx >= 400,
            click: () => deps.onUpdateConfig({ sizePx: 440 }),
          },
        ],
      },
      {
        label: '提问/审批时自动展开卡片',
        type: 'checkbox',
        checked: Boolean(cfg.autoExpandCard),
        click: (item) => deps.onUpdateConfig({ autoExpandCard: item.checked }),
      },
      {
        label: '系统通知提醒',
        type: 'checkbox',
        checked: cfg.notificationsEnabled !== false,
        click: (item) => deps.onUpdateConfig({ notificationsEnabled: item.checked }),
      },
      {
        label: '点击反馈音效',
        type: 'checkbox',
        checked: cfg.clickSoundEnabled !== false,
        click: (item) => deps.onUpdateConfig({ clickSoundEnabled: item.checked }),
      },
      {
        label: '空闲随机展示动作',
        type: 'checkbox',
        checked: cfg.idleRandomAnimations !== false,
        click: (item) => deps.onUpdateConfig({ idleRandomAnimations: item.checked }),
      },
      {
        label: '安静空闲（只播待机呼吸）',
        type: 'checkbox',
        checked: Boolean(cfg.idleQuietMode),
        click: (item) => deps.onUpdateConfig({ idleQuietMode: item.checked }),
      },
      {
        label: '窗口置顶',
        type: 'checkbox',
        checked: cfg.alwaysOnTop !== false,
        click: (item) => deps.onUpdateConfig({ alwaysOnTop: item.checked }),
      },
      {
        label: '全屏时隐藏桌宠',
        type: 'checkbox',
        checked: cfg.hideOnFullscreen !== false,
        click: (item) => deps.onUpdateConfig({ hideOnFullscreen: item.checked }),
      },
      {
        label: '静默定时自动化回合',
        type: 'checkbox',
        checked: Boolean(cfg.automationSilent),
        click: (item) => deps.onUpdateConfig({ automationSilent: item.checked }),
      },
    ]);
  }

  function refresh() {
    try {
      tray.setContextMenu(buildMenu());
    } catch {
      /* 托盘已销毁时忽略 */
    }
  }

  refresh();
  if (platformSpec.leftClickPopsMenu) {
    tray.on('click', () => tray.popUpContextMenu(buildMenu()));
  }

  return {
    refresh,
    destroy: () => {
      try {
        tray.destroy();
      } catch {
        /* 忽略 */
      }
    },
  };
}

module.exports = { createTray };
