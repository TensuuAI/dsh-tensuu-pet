/**
 * 插件共享常量：路由前缀、bridge 协议前缀、尺寸档位与内置动画映射。
 * @module @tensuuai/dsh-tensuu-pet/shared/constants
 */

/** Cordis 插件标识名。 */
export const PLUGIN_NAME = 'tensuu-pet';

/** npm 包唯一标识（供客户端模块加载器注册）。 */
export const PACKAGE_ID = '@tensuuai/dsh-tensuu-pet';

/** 宿主注册的统一内部路由前缀（HTTP 与 Electron Bridge 共用）。 */
export const ROUTE_PREFIX = '/dsh-tensuu-pet';

/** Electron Helper 与宿主之间 stdout 协议行前缀。 */
export const BRIDGE_PREFIX = 'dsh-tensuu-pet-bridge:';

/** $DSH_HOME 下的插件数据目录名。 */
export const DATA_DIR_NAME = 'dsh-tensuu-pet';

/** 宠物宽度预设（像素）。 */
export const PET_SIZE_PRESETS_PX = {
  small: 260,
  medium: 340,
  large: 440,
} as const;

/** 宠物名称为空（未设置）时显示的默认名称。 */
export const DEFAULT_PET_NAME = '大肥鱼';

/** 长轮询单次最大挂起时间（毫秒）。 */
export const STATE_POLL_MAX_WAIT_MS = 10_000;

/** 终态工作状态（完成/出错）在气泡中的停留时长（毫秒）。 */
export const TERMINAL_STATUS_TTL_MS = 8_000;

/** 根会话进入已完成/异常未读前的统一宽限（毫秒）。单会话与多子代理共用。 */
export const WORKFLOW_SETTLE_MS = 4_000;

/** 子代理异常在「处理中」里的短暂闪示时长（毫秒）。 */
export const SUBAGENT_ERROR_FLASH_MS = 2_500;

/** 非终态工作状态在无新事件且无在途工具时的回收时限（毫秒）。 */
export const WORK_STATUS_STALE_MS = 5 * 60 * 1000;

/** 工作状态看门狗巡检间隔（毫秒）。 */
export const WORK_STATUS_WATCHDOG_TICK_MS = 30_000;

/** 通知图标文件名（不含扩展名，对应 assets/pic/<name>.png）。 */
export const NOTIFY_ICONS = {
  done: 'notify-done',
  error: 'notify-error',
  truncated: 'notify-truncated',
  approval: 'notify-approval',
  question: 'notify-question',
} as const;

/** 工作状态六档对应的内置动画文件名（不含 .webm），顺序与 WORK_STATUS_STATES 一致。 */
export const WORK_STATUS_ANIMATIONS = {
  thinking: '工作状态-思考冒泡',
  working: '工作状态-忙碌点按',
  result: '工作状态-清点归档',
  waiting: '工作状态-原地踱步张望',
  success: '工作状态-雀跃庆祝',
  error: '工作状态-垂头叹气冒汗',
} as const;

/** 基础交互动画文件名（不含 .webm）。 */
export const CORE_ANIMATIONS = {
  idle: '待机呼吸休闲',
  drag: '被鼠标拖拽悬空反馈',
  clicks: [
    '点击回应-开心跃动',
    '点击回应-害羞惊讶',
    '点击回应-傲娇生气',
    '点击回应-挠痒咯咯笑',
    '点击回应-元气挥手',
  ] as readonly string[],
} as const;
