import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyPetConfigPatch,
  defaultPetConfig,
  migrateLegacyPetConfig,
  parsePetConfig,
  petConfigPatchSchema,
  type PetConfig,
} from './config.ts';

describe('PetConfig', () => {
  it('fills defaults and keeps autoExpandCard false (non-intrusive click-to-expand)', () => {
    const defaults = defaultPetConfig();
    assert.equal(defaults.enabled, true);
    assert.equal(defaults.autoExpandCard, false);
    assert.equal(defaults.notificationsEnabled, true);
    assert.equal(defaults.idleRandomAnimations, true);
    assert.equal(defaults.idleAnimationIntervalSec, 18);
    assert.equal(defaults.alwaysOnTop, true);
    assert.equal(defaults.hideOnFullscreen, true);
    assert.equal(defaults.badgeAlign, 'right');
  });

  it('migrates the legacy idleQuietMode flag into idleRandomAnimations', () => {
    // 旧版每次保存都写入完整配置；开启安静空闲的用户落盘为 true+true。
    const legacyQuiet = parsePetConfig({ idleRandomAnimations: true, idleQuietMode: true });
    assert.equal(legacyQuiet.ok, true);
    if (legacyQuiet.ok) {
      assert.equal(legacyQuiet.config.idleRandomAnimations, false);
      assert.equal('idleQuietMode' in legacyQuiet.config, false);
    }
    const quietMissingRandom = parsePetConfig({ idleQuietMode: true });
    assert.equal(quietMissingRandom.ok, true);
    if (quietMissingRandom.ok) assert.equal(quietMissingRandom.config.idleRandomAnimations, false);
    const loudMissingRandom = parsePetConfig({ idleQuietMode: false });
    assert.equal(loudMissingRandom.ok, true);
    if (loudMissingRandom.ok) assert.equal(loudMissingRandom.config.idleRandomAnimations, true);
    const loudKeepsRandom = parsePetConfig({ idleRandomAnimations: true, idleQuietMode: false });
    assert.equal(loudKeepsRandom.ok, true);
    if (loudKeepsRandom.ok) assert.equal(loudKeepsRandom.config.idleRandomAnimations, true);
    const quietOverridesRandom = parsePetConfig({ idleRandomAnimations: false, idleQuietMode: false });
    assert.equal(quietOverridesRandom.ok, true);
    if (quietOverridesRandom.ok) assert.equal(quietOverridesRandom.config.idleRandomAnimations, false);
    const patched = applyPetConfigPatch(defaultPetConfig(), { idleQuietMode: true });
    assert.equal(patched.ok, true);
    if (patched.ok) assert.equal(patched.config.idleRandomAnimations, false);
    const patchedKeepsRandom = applyPetConfigPatch(defaultPetConfig(), {
      idleRandomAnimations: true,
      idleQuietMode: false,
    });
    assert.equal(patchedKeepsRandom.ok, true);
    if (patchedKeepsRandom.ok) assert.equal(patchedKeepsRandom.config.idleRandomAnimations, true);
  });

  it('keeps legacy idle migration idempotent and free of the idleQuietMode key', () => {
    const legacy = { petName: '蓝毛小助手', idleRandomAnimations: true, idleQuietMode: true };
    const once = migrateLegacyPetConfig(legacy);
    assert.deepEqual(once, { petName: '蓝毛小助手', idleRandomAnimations: false });
    assert.deepEqual(migrateLegacyPetConfig(once), once);
    assert.deepEqual(migrateLegacyPetConfig(migrateLegacyPetConfig({})), {});
    const current = parsePetConfig(defaultPetConfig());
    assert.equal(current.ok, true);
    if (current.ok) assert.equal(current.config.idleRandomAnimations, true);
  });

  it('defaults missing badgeAlign to right for older config files', () => {
    const parsed = parsePetConfig({ sizePx: 340 });
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal(parsed.config.badgeAlign, 'right');
  });

  it('accepts left, center, and right badge alignment and rejects other values', () => {
    for (const badgeAlign of ['left', 'center', 'right'] as const) {
      const parsed = parsePetConfig({ badgeAlign });
      assert.equal(parsed.ok, true);
      if (parsed.ok) assert.equal(parsed.config.badgeAlign, badgeAlign);
    }
    const bad = parsePetConfig({ badgeAlign: 'top' });
    assert.equal(bad.ok, false);
    const patched = applyPetConfigPatch(defaultPetConfig(), { badgeAlign: 'center' });
    assert.equal(patched.ok, true);
    if (patched.ok) assert.equal(patched.config.badgeAlign, 'center');
  });

  it('keeps every non-default field when applying a single-field patch', () => {
    const parsed = parsePetConfig({
      enabled: false,
      petName: '测试桌宠',
      sizePx: 440,
      corner: 'top-left',
      marginXPx: 12,
      marginYPx: 16,
      autoExpandCard: true,
      notificationsEnabled: false,
      clickSoundEnabled: false,
      automationSilent: true,
      trayEnabled: false,
      confineToScreen: false,
      idleRandomAnimations: false,
      idleAnimationIntervalSec: 42,
      alwaysOnTop: false,
      hideOnFullscreen: false,
      revealScheme: 'tensuu',
      badgeAlign: 'left',
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const current = parsed.config;
    const defaults = defaultPetConfig();
    for (const key of Object.keys(defaults) as (keyof PetConfig)[]) {
      assert.notEqual(current[key], defaults[key], `${key} 必须先写成非默认值`);
    }

    const patches: Array<Partial<PetConfig>> = [
      { enabled: true },
      { petName: '另一只桌宠' },
      { sizePx: 260 },
      { corner: 'bottom-left' },
      { marginXPx: 20 },
      { marginYPx: 24 },
      { autoExpandCard: false },
      { notificationsEnabled: true },
      { clickSoundEnabled: true },
      { automationSilent: false },
      { trayEnabled: true },
      { confineToScreen: true },
      { idleRandomAnimations: true },
      { idleAnimationIntervalSec: 18 },
      { alwaysOnTop: true },
      { hideOnFullscreen: true },
      { revealScheme: 'dsh' },
      { badgeAlign: 'right' },
    ];
    for (const patch of patches) {
      const key = Object.keys(patch)[0] as keyof PetConfig;
      const result = applyPetConfigPatch(current, patch);
      assert.equal(result.ok, true);
      if (!result.ok) continue;
      assert.equal(result.config[key], patch[key]);
      for (const other of Object.keys(current) as (keyof PetConfig)[]) {
        if (other === key) continue;
        assert.equal(result.config[other], current[other], `${String(key)} 补丁不应改写 ${String(other)}`);
      }
    }

    assert.deepEqual(petConfigPatchSchema.parse({ autoExpandCard: true }), { autoExpandCard: true });
  });

  it('preserves unrelated settings when toggling cards and notifications independently', () => {
    const base = { ...defaultPetConfig(), sizePx: 440, clickSoundEnabled: false };
    for (const autoExpandCard of [true, false]) {
      for (const notificationsEnabled of [true, false]) {
        const expected = { ...base, autoExpandCard, notificationsEnabled };
        const cards = applyPetConfigPatch({ ...expected, autoExpandCard: !autoExpandCard }, { autoExpandCard });
        const alerts = applyPetConfigPatch(
          { ...expected, notificationsEnabled: !notificationsEnabled },
          { notificationsEnabled },
        );
        assert.deepEqual(cards, { ok: true, config: expected });
        assert.deepEqual(alerts, { ok: true, config: expected });
      }
    }
  });

  it('rejects invalid config values with structured error code', () => {
    const bad = parsePetConfig({ sizePx: 9999 });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error.code, 'invalid-config');
  });

  it('applies valid partial patches and rejects unknown keys', () => {
    const base = defaultPetConfig();
    const ok = applyPetConfigPatch(base, { sizePx: 440, autoExpandCard: true });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.config.sizePx, 440);
      assert.equal(ok.config.autoExpandCard, true);
    }

    const bad = applyPetConfigPatch(base, { unknownFlag: true });
    assert.equal(bad.ok, false);
  });
});
