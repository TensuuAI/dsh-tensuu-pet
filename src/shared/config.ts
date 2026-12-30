/**
 * 桌面桌宠配置唯一真源：schema、默认值、校验与补丁合并。
 * @module @tensuuai/dsh-tensuu-pet/shared/config
 */
import { z } from 'zod';

/** 宠物初始停靠角落。 */
export const PET_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

/** 宠物停靠角落类型。 */
export type PetCorner = (typeof PET_CORNERS)[number];

/** 工作流角标相对气泡或桌宠的水平对齐。 */
export const BADGE_ALIGNS = ['left', 'center', 'right'] as const;

/** 工作流角标水平对齐类型。 */
export type BadgeAlign = (typeof BADGE_ALIGNS)[number];

/** 桌面桌宠配置 schema（严格拒绝未知键）。 */
export const petConfigSchema = z
  .object({
    /** 是否启用桌面宠物。 */
    enabled: z.boolean().default(true),
    /** 气泡模式：开启后隐藏鱼动画及其命中区域，仅保留气泡与既有卡片、菜单、拖动交互。 */
    petBubbleMode: z.boolean().default(false),
    /** 宠物显示名称；空串表示未设置，显示层回落 DEFAULT_PET_NAME。 */
    petName: z.string().trim().max(32).default(''),
    /** 宠物显示宽度（像素），高度按 16:9 等比换算。 */
    sizePx: z.number().int().min(180).max(640).default(340),
    /** 四类工作流角标相对气泡或桌宠的水平对齐；默认居右。 */
    badgeAlign: z.enum(BADGE_ALIGNS).default('right'),
    /** 宠物初始停靠角落。 */
    corner: z.enum(PET_CORNERS).default('bottom-right'),
    /** 距屏幕左右边缘偏移（像素）。 */
    marginXPx: z.number().int().min(0).max(400).default(28),
    /** 距屏幕上下边缘偏移（像素）。 */
    marginYPx: z.number().int().min(0).max(400).default(48),
    /** 新提问或审批到达时是否自动展开交互卡片；默认 false（不抢焦点，点击气泡/角标/通知展开）。 */
    autoExpandCard: z.boolean().default(false),
    /** 是否发送操作系统原生通知。 */
    notificationsEnabled: z.boolean().default(true),
    /** 点击宠物时是否播放内置音效。 */
    clickSoundEnabled: z.boolean().default(true),
    /** 是否忽略定时任务触发的回合：不显示工作状态、不计待办、不发通知。 */
    automationSilent: z.boolean().default(false),
    /** 是否在系统托盘常驻快捷图标。 */
    trayEnabled: z.boolean().default(true),
    /** 拖拽宠物时是否限制在当前显示器工作区内。 */
    confineToScreen: z.boolean().default(true),
    /** 空闲时是否从全部 115 个素材中随机轮播轻松小动作；关闭后只循环待机动作。 */
    idleRandomAnimations: z.boolean().default(true),
    /** 空闲随机动作的间隔秒数。 */
    idleAnimationIntervalSec: z.number().int().min(8).max(300).default(18),
    /** 桌宠窗口是否始终置顶。 */
    alwaysOnTop: z.boolean().default(true),
    /** 前台窗口全屏时是否自动隐藏桌宠。 */
    hideOnFullscreen: z.boolean().default(true),
    /** 唤起 DSH 桌面主窗口使用的自定义协议名（不含 ://）。 */
    revealScheme: z
      .string()
      .trim()
      .regex(/^[a-zA-Z][a-zA-Z0-9+.-]{0,31}$/)
      .default('dsh'),
  })
  .strict();

/** 只读成品配置。 */
export type PetConfig = Readonly<z.infer<typeof petConfigSchema>>;

// Zod 4 的 partial() 仍会填入默认值，补丁只应包含提交的字段。
const patchFields = Object.fromEntries(
  Object.entries(petConfigSchema.shape).map(([key, field]) => [key, field.removeDefault()]),
) as { [K in keyof PetConfig]: ReturnType<(typeof petConfigSchema.shape)[K]['removeDefault']> };
export const petConfigPatchSchema = z.strictObject(patchFields).partial();

/** 配置补丁类型。 */
export type PetConfigPatch = z.infer<typeof petConfigPatchSchema>;

/** 配置解析结果判别联合。 */
export type ConfigParseResult =
  | { readonly ok: true; readonly config: PetConfig }
  | { readonly ok: false; readonly error: { readonly code: 'invalid-config'; readonly message: string } };

/** 返回内置默认配置（只读冻结副本）。 */
export function defaultPetConfig(): PetConfig {
  return Object.freeze(petConfigSchema.parse({}));
}

/**
 * 折算旧版「仅待机动作」开关：quiet===true 一律令 idleRandomAnimations=false。
 *
 * 旧版渲染条件为 `!idleRandomAnimations || idleQuietMode`，落盘 `{ idleRandomAnimations: true, idleQuietMode: true }`
 * 的用户实际被 quiet 压制随机动作；此时保留 true 会丢失用户设置。quiet===false 时
 * quiet 不参与渲染条件，保留已有 idleRandomAnimations（缺失按默认 true）。
 * @param raw - 旧版落盘配置或补丁；删除其中的 idleQuietMode 键。
 * @returns 折算后的记录；迁移幂等，可重复执行。
 */
export function migrateLegacyPetConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = { ...(raw as Record<string, unknown>) };
  const quiet = record.idleQuietMode;
  delete record.idleQuietMode;
  if (typeof quiet === 'boolean') {
    record.idleRandomAnimations = quiet ? false : (record.idleRandomAnimations ?? true);
  }
  return record;
}

/**
 * 解析并校验完整配置对象。
 *
 * @param raw - 外部未校验输入（如磁盘 JSON 或路由参数）。
 * @returns 已填满默认值的只读配置，或带结构化错误码的失败结果。
 */
export function parsePetConfig(raw: unknown): ConfigParseResult {
  const result = petConfigSchema.safeParse(migrateLegacyPetConfig(raw ?? {}));
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first && first.path.length > 0 ? first.path.join('.') : 'config';
    return {
      ok: false,
      error: {
        code: 'invalid-config',
        message: `${path}: ${first?.message ?? 'invalid value'}`,
      },
    };
  }
  return { ok: true, config: Object.freeze(result.data) };
}

/**
 * 将部分配置补丁合并到当前成品配置上并校验。
 *
 * @param current - 当前已校验配置。
 * @param rawPatch - 外部提交的局部更新字段。
 * @returns 合并后的只读配置或校验错误。
 */
export function applyPetConfigPatch(current: PetConfig, rawPatch: unknown): ConfigParseResult {
  const patchResult = petConfigPatchSchema.safeParse(migrateLegacyPetConfig(rawPatch));
  if (!patchResult.success) {
    const first = patchResult.error.issues[0];
    const path = first && first.path.length > 0 ? first.path.join('.') : 'patch';
    return {
      ok: false,
      error: {
        code: 'invalid-config',
        message: `${path}: ${first?.message ?? 'invalid patch'}`,
      },
    };
  }
  return parsePetConfig({ ...current, ...patchResult.data });
}
