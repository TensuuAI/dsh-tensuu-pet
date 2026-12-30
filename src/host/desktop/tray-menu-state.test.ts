import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { trayMenuState } = require('../../../runtime/electron-helper/main/tray-menu-state.js') as {
  trayMenuState: (cfg: Record<string, unknown>) => {
    sizeSmall: boolean;
    sizeMedium: boolean;
    sizeLarge: boolean;
    petBubbleMode: boolean;
    autoExpandCard: boolean;
    idleRandomAnimations: boolean;
    alwaysOnTop: boolean;
    hideOnFullscreen: boolean;
    automationSilent: boolean;
    clickSoundEnabled: boolean;
  };
};

describe('tray menu state', () => {
  it('derives tray checks from the latest host config, including external patches', () => {
    const initial = trayMenuState({
      sizePx: 440,
      petBubbleMode: true,
      autoExpandCard: false,
      clickSoundEnabled: false,
      idleRandomAnimations: false,
      alwaysOnTop: false,
      hideOnFullscreen: false,
      automationSilent: true,
    });
    assert.equal(initial.sizeLarge, true);
    assert.equal(initial.petBubbleMode, true);
    assert.equal(initial.autoExpandCard, false);
    assert.equal(initial.clickSoundEnabled, false);
    assert.equal(initial.idleRandomAnimations, false);
    assert.equal(initial.alwaysOnTop, false);
    assert.equal(initial.hideOnFullscreen, false);
    assert.equal(initial.automationSilent, true);

    const afterPanelPatch = trayMenuState({
      sizePx: 440,
      petBubbleMode: false,
      autoExpandCard: true,
      clickSoundEnabled: false,
      idleRandomAnimations: false,
      alwaysOnTop: false,
      hideOnFullscreen: false,
      automationSilent: true,
    });
    assert.equal(afterPanelPatch.autoExpandCard, true);
    assert.equal(afterPanelPatch.petBubbleMode, false);
    assert.equal(afterPanelPatch.sizeLarge, true);
    assert.equal(afterPanelPatch.clickSoundEnabled, false);
  });
});
