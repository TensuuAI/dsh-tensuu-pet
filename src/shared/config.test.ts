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
    assert.equal(defaults.petBubbleMode, false);
    assert.equal(defaults.autoExpandCard, false);
    assert.equal(defaults.notificationsEnabled, true);
    assert.equal(defaults.idleRandomAnimations, true);
    assert.equal(defaults.idleAnimationIntervalSec, 18);
    assert.equal(defaults.alwaysOnTop, true);
    assert.equal(defaults.hideOnFullscreen, true);
    assert.equal(defaults.badgeAlign, 'right');
    assert.equal(defaults.petName, '');
  });

  it('keeps petBubbleMode out of legacy configs and defaults it to false', () => {
    const legacy = parsePetConfig({ idleQuietMode: true });
    assert.equal(legacy.ok, true);
    if (legacy.ok) {
      assert.equal(legacy.config.petBubbleMode, false);
      assert.equal(
        'petBubbleMode' in (migrateLegacyPetConfig({ idleQuietMode: true }) as Record<string, unknown>),
        false,
      );
    }
  });

  it('round-trips petBubbleMode through patches without touching other fields', () => {
    const base = { ...defaultPetConfig(), sizePx: 440, idleAnimationIntervalSec: 42 };
    const on = applyPetConfigPatch(base, { petBubbleMode: true });
    assert.equal(on.ok, true);
    if (!on.ok) return;
    assert.equal(on.config.petBubbleMode, true);
    assert.equal(on.config.sizePx, 440);
    assert.equal(on.config.idleAnimationIntervalSec, 42);
    assert.deepEqual(petConfigPatchSchema.parse({ petBubbleMode: true }), { petBubbleMode: true });
    const off = applyPetConfigPatch(on.config, { petBubbleMode: false });
    assert.equal(off.ok, true);
    if (!off.ok) return;
    assert.equal(off.config.petBubbleMode, false);
    assert.equal(off.config.sizePx, 440);
    const bad = applyPetConfigPatch(base, { petBubbleMode: 'yes' });
    assert.equal(bad.ok, false);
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
    const parsedOnce = parsePetConfig({ petName: '蓝毛小助手', idleRandomAnimations: false });
    assert.equal(parsedOnce.ok, true);
    if (parsedOnce.ok) assert.equal(parsedOnce.config.petName, '蓝毛小助手', '非空名称是有效自定义，原样保留');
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

  it('normalizes petName: only blanks fold to empty, every non-blank name persists', () => {
    const missing = parsePetConfig({ sizePx: 340 });
    assert.equal(missing.ok, true);
    if (missing.ok) assert.equal(missing.config.petName, '');

    for (const blank of ['', '   ', '\u3000', '\n\t ']) {
      const parsed = parsePetConfig({ petName: blank });
      assert.equal(parsed.ok, true);
      if (parsed.ok) assert.equal(parsed.config.petName, '', `空白名称 ${JSON.stringify(blank)} 应折算为空串`);
    }

    const custom = parsePetConfig({ petName: '  阿肥  ' });
    assert.equal(custom.ok, true);
    if (custom.ok) assert.equal(custom.config.petName, '阿肥');

    const legacyNamed = parsePetConfig({ petName: '蓝毛小助手' });
    assert.equal(legacyNamed.ok, true);
    if (legacyNamed.ok) assert.equal(legacyNamed.config.petName, '蓝毛小助手', '手动输入的原厂同名也保留');

    const longName = 'x'.repeat(33);
    const tooLong = parsePetConfig({ petName: longName });
    assert.equal(tooLong.ok, false);

    const patchedCustom = applyPetConfigPatch(defaultPetConfig(), { petName: ' 大肥鱼二号 ' });
    assert.equal(patchedCustom.ok, true);
    if (patchedCustom.ok) assert.equal(patchedCustom.config.petName, '大肥鱼二号');

    const patchedLegacy = applyPetConfigPatch(defaultPetConfig(), { petName: '蓝毛小助手' });
    assert.equal(patchedLegacy.ok, true);
    if (patchedLegacy.ok) assert.equal(patchedLegacy.config.petName, '蓝毛小助手', '补丁提交同名也原样保存');

    const patchedBlank = applyPetConfigPatch(defaultPetConfig(), { petName: '   ' });
    assert.equal(patchedBlank.ok, true);
    if (patchedBlank.ok) assert.equal(patchedBlank.config.petName, '');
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
      petBubbleMode: true,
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
      { petBubbleMode: false },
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
