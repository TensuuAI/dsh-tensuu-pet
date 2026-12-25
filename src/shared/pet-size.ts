/**
 * 桌宠尺寸与百分比互转：100% 对应默认 sizePx，边界按 schema 夹取。
 * @module @tensuuai/dsh-tensuu-pet/shared/pet-size
 */

/** 默认显示宽度，对应 100%。 */
export const PET_SIZE_DEFAULT_PX = 340;
/** schema 允许的最小宽度。 */
export const PET_SIZE_MIN_PX = 180;
/** schema 允许的最大宽度。 */
export const PET_SIZE_MAX_PX = 640;
/** 小 / 中 / 大预设宽度。 */
export const PET_SIZE_PRESETS_PX = [260, 340, 440] as const;

/** 把任意宽度夹到 schema 范围内的整数像素。 */
export function clampSizePx(sizePx: number): number {
  if (!Number.isFinite(sizePx)) return PET_SIZE_DEFAULT_PX;
  return Math.min(PET_SIZE_MAX_PX, Math.max(PET_SIZE_MIN_PX, Math.round(sizePx)));
}

/** 像素转整数百分比；默认 340px 显示为 100。 */
export function sizePxToPercent(sizePx: number): number {
  return Math.round((clampSizePx(sizePx) / PET_SIZE_DEFAULT_PX) * 100);
}

/** 滑动条与输入框使用的最小百分比。 */
export const PET_SIZE_MIN_PERCENT = sizePxToPercent(PET_SIZE_MIN_PX);
/** 滑动条与输入框使用的最大百分比。 */
export const PET_SIZE_MAX_PERCENT = sizePxToPercent(PET_SIZE_MAX_PX);

/** 把百分比夹到可用整数范围。 */
export function clampSizePercent(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.min(PET_SIZE_MAX_PERCENT, Math.max(PET_SIZE_MIN_PERCENT, Math.round(percent)));
}

/**
 * 百分比转像素。默认、边界和三档预设走精确回写，避免 76% / 129% 往返漂移。
 */
export function sizePercentToPx(percent: number): number {
  const next = clampSizePercent(percent);
  if (next === PET_SIZE_MIN_PERCENT) return PET_SIZE_MIN_PX;
  if (next === PET_SIZE_MAX_PERCENT) return PET_SIZE_MAX_PX;
  if (next === 100) return PET_SIZE_DEFAULT_PX;
  for (const preset of PET_SIZE_PRESETS_PX) {
    if (next === sizePxToPercent(preset)) return preset;
  }
  return clampSizePx((next / 100) * PET_SIZE_DEFAULT_PX);
}

/** 解析用户输入的百分比；空值或非数字返回 null。 */
export function parseSizePercentInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/%$/u, '');
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  return clampSizePercent(value);
}
