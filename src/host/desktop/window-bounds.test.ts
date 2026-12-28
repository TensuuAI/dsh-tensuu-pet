import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
type Rect = { x: number; y: number; width: number; height: number };
const { WINDOW_WIDTH, WINDOW_HEIGHT, positionedWindowBounds, resetWindowBounds } =
  require('../../../runtime/electron-helper/platform/window-bounds.js') as {
    WINDOW_WIDTH: number;
    WINDOW_HEIGHT: number;
    positionedWindowBounds: (x: number, y: number, area: Rect) => Rect;
    resetWindowBounds: (area: Rect) => Rect;
  };

const area: Rect = { x: 0, y: 0, width: 1920, height: 1040 };

describe('window bounds', () => {
  it('keeps the 440x720 design size on every drag position', () => {
    assert.equal(WINDOW_WIDTH, 440);
    assert.equal(WINDOW_HEIGHT, 720);
    for (const [x, y, expected] of [
      [960, 320, { x: 960, y: 320 }],
      [-400, -400, { x: -176, y: -216 }],
      [5000, 5000, { x: 1840, y: 960 }],
      [1839.5, 959.5, { x: 1840, y: 960 }],
    ] as const) {
      assert.deepEqual(positionedWindowBounds(x, y, area), {
        x: expected.x,
        y: expected.y,
        width: 440,
        height: 720,
      });
    }
  });

  it('returns to the same bounds after repeated horizontal drag round trips', () => {
    let current = positionedWindowBounds(900, 800, area);
    for (let i = 0; i < 4; i++) {
      current = positionedWindowBounds(current.x + 60, current.y, area);
      assert.deepEqual(current, { x: 960, y: 800, width: 440, height: 720 });
      current = positionedWindowBounds(current.x - 60, current.y, area);
      assert.deepEqual(current, { x: 900, y: 800, width: 440, height: 720 });
    }
  });

  it('clamps positions against the design-sized window', () => {
    assert.deepEqual(positionedWindowBounds(-400, -400, area), {
      x: area.x - 176,
      y: area.y - 216,
      width: 440,
      height: 720,
    });
    assert.deepEqual(positionedWindowBounds(5000, 5000, area), {
      x: area.x + area.width - 80,
      y: area.y + area.height - 80,
      width: 440,
      height: 720,
    });
    assert.deepEqual(positionedWindowBounds(-400, 5000, area), {
      x: area.x - 176,
      y: area.y + area.height - 80,
      width: 440,
      height: 720,
    });
  });

  it('places the reset position at the work-area bottom-right with design size', () => {
    assert.deepEqual(resetWindowBounds(area), {
      x: area.x + area.width - 440 - 20,
      y: area.y + area.height - 720 - 12,
      width: 440,
      height: 720,
    });
    assert.deepEqual(resetWindowBounds({ x: -1920, y: 40, width: 1920, height: 1040 }), {
      x: -1920 + 1920 - 440 - 20,
      y: 40 + 1040 - 720 - 12,
      width: 440,
      height: 720,
    });
    assert.deepEqual(resetWindowBounds({ x: 100, y: 50, width: 300, height: 400 }), {
      x: 100,
      y: 50,
      width: 440,
      height: 720,
    });
  });
});
