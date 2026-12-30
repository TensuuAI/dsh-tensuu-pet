/**
 * 宿主侧栏投影存储：只接受已认证 web 通道的完整快照，按实例与序号原子替换。
 *
 * - 单一来源槽：任一时刻只有一个当前页面实例生效，不同页面的投影不合并；
 * - 同一页面实例：`seq` 单调递增，旧帧丢弃；
 * - 新页面实例（刷新/重连）：宿主按收到帧时的时钟钳制实例启动时间，仅在更晚启动时接管；
 *   同一毫秒启动的实例按 `instanceId` 字典序单向择优，避免同刻互相覆盖；
 * - 当前来源超过 {@link SIDEBAR_ALIGNMENT_STALE_MS} 无心跳（按收到帧时刻计，不看 `ready`）后，
 *   不同实例均可接管，含同毫秒启动且字典序较小者；同实例 `seq` 单调与未来偏差校验不因过期放宽；
 * - 自报启动时间超前宿主时钟超过 {@link SIDEBAR_START_SKEW_MS} 的帧拒收，防止未来时间锁死来源；
 * - `ready=false` 帧表示基线未就绪：清空计数，不把空数据解释为空闲或已读；
 * - 超过存活窗口未收到心跳由渲染层按 `receivedAtMs` 隐藏对齐计数。
 * @module @tensuuai/dsh-tensuu-pet/host/session/sidebar-alignment
 */
import {
  countSidebarSessions,
  emptySidebarAlignmentCounts,
  initialSidebarAlignmentSnapshot,
  SIDEBAR_ALIGNMENT_STALE_MS,
  SIDEBAR_START_SKEW_MS,
  type SidebarAlignmentFrame,
  type SidebarAlignmentSnapshot,
} from '../../shared/sidebar-alignment.ts';

/** 已接受帧的元数据；`startedAtMs` 已按宿主时钟钳制。 */
interface AcceptedFrame {
  readonly instanceId: string;
  readonly seq: number;
  readonly startedAtMs: number;
  /** 该帧被宿主接收的时刻；存活窗口按此计算，与 `ready` 无关。 */
  readonly receivedAtMs: number;
  readonly ready: boolean;
  readonly sessions: SidebarAlignmentFrame['sessions'];
}

/** 投影接收结果。 */
export interface SidebarAlignmentApplyResult {
  readonly accepted: boolean;
  readonly snapshot: SidebarAlignmentSnapshot | null;
}

/** 当前来源和最新投影的最小存储。 */
export class SidebarAlignmentStore {
  private frame: AcceptedFrame | null = null;
  private generation = 0;
  private snapshotValue: SidebarAlignmentSnapshot | null = null;

  /** 是否曾有已认证主界面接入：决定是否启用严格对齐口径（不再本地标读）。 */
  hasSource(): boolean {
    return this.frame !== null;
  }

  /** 当前生效投影（可能过期；过期由渲染层按 `receivedAtMs` 判定）。 */
  snapshot(): SidebarAlignmentSnapshot | null {
    return this.snapshotValue;
  }

  /**
   * 接收一帧完整投影。
   *
   * @param frame - 经路由校验的完整帧。
   * @param nowMs - 宿主接收时间。
   * @returns 是否接受及最新快照。
   */
  apply(frame: SidebarAlignmentFrame, nowMs: number): SidebarAlignmentApplyResult {
    if (frame.startedAtMs > nowMs + SIDEBAR_START_SKEW_MS) {
      return { accepted: false, snapshot: this.snapshotValue };
    }
    const effectiveStart = Math.min(frame.startedAtMs, nowMs);
    const current = this.frame;
    if (current !== null && !this.acceptable(frame, effectiveStart, current, nowMs)) {
      return { accepted: false, snapshot: this.snapshotValue };
    }
    const instanceChanged = current === null || current.instanceId !== frame.instanceId;
    this.frame = {
      instanceId: frame.instanceId,
      seq: frame.seq,
      startedAtMs: effectiveStart,
      receivedAtMs: nowMs,
      ready: frame.ready === true,
      sessions: frame.ready ? frame.sessions : [],
    };
    if (instanceChanged) this.generation += 1;
    this.snapshotValue = {
      ready: this.frame.ready,
      generation: this.generation,
      receivedAtMs: nowMs,
      sessions: this.frame.sessions,
      counts: this.frame.ready ? countSidebarSessions(this.frame.sessions) : emptySidebarAlignmentCounts(),
    };
    return { accepted: true, snapshot: this.snapshotValue };
  }

  private acceptable(
    frame: SidebarAlignmentFrame,
    effectiveStart: number,
    current: AcceptedFrame,
    nowMs: number,
  ): boolean {
    if (current.instanceId === frame.instanceId) return frame.seq > current.seq;
    if (nowMs - current.receivedAtMs > SIDEBAR_ALIGNMENT_STALE_MS) return true;
    if (effectiveStart > current.startedAtMs) return true;
    if (effectiveStart < current.startedAtMs) return false;
    return frame.instanceId > current.instanceId;
  }
}

/** 宿主侧能力探测的最小视图。 */
export interface StrictCapabilityContext {
  get?(name: string): unknown;
}

/**
 * 宿主是否具备严格对齐能力：DSH web-app 的客户端插件图包含 0.4 的会话状态插件。
 *
 * 探测使用公开的 `clientModules.clientPath(entryId)`；旧宿主没有该客户端插件时返回 false，
 * 插件保持旧事件链口径。只读取宿主组合图，不读取浏览器页面自报信息。
 */
export function strictAlignmentCapable(ctx: StrictCapabilityContext): boolean {
  let modules: { clientPath?: (id: string) => unknown } | undefined;
  try {
    modules = ctx.get?.('clientModules') as { clientPath?: (id: string) => unknown } | undefined;
  } catch {
    return false;
  }
  if (typeof modules?.clientPath !== 'function') return false;
  try {
    return typeof modules.clientPath('@deepseek-ai/dsh-client-ui-session-status') === 'string';
  } catch {
    return false;
  }
}

export { initialSidebarAlignmentSnapshot };
