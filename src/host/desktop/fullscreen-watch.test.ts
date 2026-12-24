import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { rectCoversDisplay } = require('../../../runtime/electron-helper/platform/fullscreen-watch.js') as {
  rectCoversDisplay: (
    win: { x: number; y: number; width: number; height: number },
    display: { x: number; y: number; width: number; height: number },
  ) => boolean;
};

describe('fullscreen rect coverage', () => {
  it('treats a window that covers the display as fullscreen', () => {
    const display = { x: 0, y: 0, width: 1920, height: 1080 };
    assert.equal(rectCoversDisplay({ x: 0, y: 0, width: 1920, height: 1080 }, display), true);
    assert.equal(rectCoversDisplay({ x: 100, y: 80, width: 800, height: 600 }, display), false);
  });
});
