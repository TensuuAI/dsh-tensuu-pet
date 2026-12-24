import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyPetConfigPatch, defaultPetConfig, parsePetConfig } from './config.ts';

describe('PetConfig', () => {
  it('fills defaults and keeps autoExpandCard false (non-intrusive click-to-expand)', () => {
    const defaults = defaultPetConfig();
    assert.equal(defaults.enabled, true);
    assert.equal(defaults.autoExpandCard, false);
    assert.equal(defaults.notificationsEnabled, true);
    assert.equal(defaults.idleRandomAnimations, true);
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
