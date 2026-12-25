import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PET_SIZE_MAX_PERCENT,
  PET_SIZE_MIN_PERCENT,
  parseSizePercentInput,
  sizePercentToPx,
  sizePxToPercent,
} from './pet-size.ts';

describe('pet size percent mapping', () => {
  it('maps default and schema bounds to clean percentages', () => {
    assert.equal(sizePxToPercent(340), 100);
    assert.equal(PET_SIZE_MIN_PERCENT, 53);
    assert.equal(PET_SIZE_MAX_PERCENT, 188);
    assert.equal(sizePxToPercent(180), 53);
    assert.equal(sizePxToPercent(640), 188);
  });

  it('round-trips default, bounds, and small/medium/large presets', () => {
    for (const sizePx of [180, 260, 340, 440, 640]) {
      assert.equal(sizePercentToPx(sizePxToPercent(sizePx)), sizePx);
    }
  });

  it('clamps typed percentages and rejects empty or non-numeric input', () => {
    assert.equal(parseSizePercentInput('100'), 100);
    assert.equal(parseSizePercentInput(' 76% '), 76);
    assert.equal(parseSizePercentInput('12'), 53);
    assert.equal(parseSizePercentInput('240'), 188);
    assert.equal(parseSizePercentInput(''), null);
    assert.equal(parseSizePercentInput('abc'), null);
    assert.equal(sizePercentToPx(100), 340);
    assert.equal(sizePercentToPx(76), 260);
    assert.equal(sizePercentToPx(129), 440);
  });
});
