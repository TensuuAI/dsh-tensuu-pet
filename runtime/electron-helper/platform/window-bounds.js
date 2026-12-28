/**
 * 窗口定位纯几何（不依赖 Electron）。
 * 缩放显示器上 setPosition 会复用 getBounds 读回的 DIP 尺寸并逐次漂移，因此定位只按固定 440×720 设计尺寸计算，
 * 产出完整矩形交给 setBounds 写回。
 * @module dsh-pet/runtime/electron-helper/window-bounds
 */
'use strict';

const WINDOW_WIDTH = 440;
const WINDOW_HEIGHT = 720;
const RESET_MARGIN_X = 20;
const RESET_MARGIN_Y = 12;
const EDGE_VISIBLE = 80;
const LEFT_OVERHANG_RATIO = 0.4;
const TOP_OVERHANG_RATIO = 0.3;

function designWindowBounds(x, y) {
  return { x: Math.round(x), y: Math.round(y), width: WINDOW_WIDTH, height: WINDOW_HEIGHT };
}

function positionedWindowBounds(x, y, area) {
  const minX = area.x - Math.round(WINDOW_WIDTH * LEFT_OVERHANG_RATIO);
  const maxX = area.x + area.width - EDGE_VISIBLE;
  const minY = area.y - Math.round(WINDOW_HEIGHT * TOP_OVERHANG_RATIO);
  const maxY = area.y + area.height - EDGE_VISIBLE;
  return designWindowBounds(Math.max(minX, Math.min(maxX, x)), Math.max(minY, Math.min(maxY, y)));
}

function resetWindowBounds(area) {
  return designWindowBounds(
    area.x + Math.max(0, area.width - WINDOW_WIDTH - RESET_MARGIN_X),
    area.y + Math.max(0, area.height - WINDOW_HEIGHT - RESET_MARGIN_Y),
  );
}

module.exports = { WINDOW_WIDTH, WINDOW_HEIGHT, designWindowBounds, positionedWindowBounds, resetWindowBounds };
