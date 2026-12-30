/**
 * 侧栏对齐投影的共享结构：客户端提交、宿主存储与渲染层消费同一份定义。
 * @module @tensuuai/dsh-tensuu-pet/shared/sidebar-alignment
 */

/** 侧栏主状态互斥桶：待办 / 运行（含侧栏计入的子代理）/ 异常未读 / 未读。 */
export const SIDEBAR_BUCKETS = ['waiting', 'running', 'error_unread', 'completed_unread'] as const;

/** 侧栏主状态桶。 */
export type SidebarBucket = (typeof SIDEBAR_BUCKETS)[number];

/** 单个会话的侧栏主状态。 */
export interface SidebarSessionStatus {
  readonly sessionId: string;
  readonly title: string;
  readonly bucket: SidebarBucket;
  readonly runningSubagentCount: number;
}

/** 四类互斥计数。 */
export interface SidebarAlignmentCounts {
  readonly waiting: number;
  readonly running: number;
  readonly errorUnread: number;
  readonly completedUnread: number;
}

/** 宿主保存并广播的最新侧栏投影。 */
export interface SidebarAlignmentSnapshot {
  readonly ready: boolean;
  readonly generation: number;
  readonly receivedAtMs: number;
  readonly sessions: readonly SidebarSessionStatus[];
  readonly counts: SidebarAlignmentCounts;
}

/** 投影来源页面的自报类型（仅诊断信息，宿主不据此赋予优先级）。 */
export const SIDEBAR_SURFACES = ['desktop-main', 'web-client'] as const;

/** 投影来源类型。 */
export type SidebarSurface = (typeof SIDEBAR_SURFACES)[number];

/** 客户端经认证通道提交的完整投影帧；`seq` 为同一页面实例内单调递增。 */
export interface SidebarAlignmentFrame {
  readonly ready: boolean;
  readonly surface: SidebarSurface;
  readonly instanceId: string;
  readonly seq: number;
  /** 页面实例启动时间（毫秒）；新实例晚于旧实例接管来源。 */
  readonly startedAtMs: number;
  readonly sessions: readonly SidebarSessionStatus[];
}

/** 对齐计数的存活窗口（毫秒）；客户端心跳间隔 8 秒，窗口覆盖两次心跳。 */
export const SIDEBAR_ALIGNMENT_STALE_MS = 24_000;

/** 客户端自报实例启动时间允许超前宿主时钟的最大偏差（毫秒）。 */
export const SIDEBAR_START_SKEW_MS = 60_000;

/** 投影标题的路由长度上限（UTF-16 码元）；客户端截断与宿主校验共用同一数值。 */
export const SIDEBAR_TITLE_MAX_LENGTH = 200;

/** 截断超长标题：按码元切片，末位落在代理对高位时回退一位，不产生孤立代理项。 */
export function truncateSidebarTitle(value: string): string {
  if (value.length <= SIDEBAR_TITLE_MAX_LENGTH) return value;
  let end = SIDEBAR_TITLE_MAX_LENGTH;
  const lastUnit = value.charCodeAt(end - 1);
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) end -= 1;
  return value.slice(0, end);
}

/** 零计数。 */
export function emptySidebarAlignmentCounts(): SidebarAlignmentCounts {
  return { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 };
}

/** 支持严格对齐的宿主在首个客户端帧到达前的初始快照：未就绪、空会话、计数隐藏。 */
export function initialSidebarAlignmentSnapshot(): SidebarAlignmentSnapshot {
  return {
    ready: false,
    generation: 0,
    receivedAtMs: 0,
    sessions: [],
    counts: emptySidebarAlignmentCounts(),
  };
}

/** 由投影会话列表汇总互斥计数。 */
export function countSidebarSessions(sessions: readonly SidebarSessionStatus[]): SidebarAlignmentCounts {
  const counts = { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 };
  for (const session of sessions) {
    if (session.bucket === 'waiting') counts.waiting += 1;
    else if (session.bucket === 'running') counts.running += 1;
    else if (session.bucket === 'error_unread') counts.errorUnread += 1;
    else counts.completedUnread += 1;
  }
  return counts;
}

/** 投影是否仍可作为当前侧栏状态使用。 */
export function isSidebarAlignmentFresh(snapshot: SidebarAlignmentSnapshot | null | undefined, nowMs: number): boolean {
  return (
    snapshot != null &&
    snapshot.ready === true &&
    Number.isFinite(snapshot.receivedAtMs) &&
    nowMs - snapshot.receivedAtMs <= SIDEBAR_ALIGNMENT_STALE_MS
  );
}
