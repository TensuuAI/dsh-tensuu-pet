/**
 * 按会话聚合六档工作状态的纯内存存储：优先级最高的活跃会话决定桌宠当前动画与气泡。
 * @module @tensuuai/dsh-tensuu-pet/host/session/work-status-store
 */
import { WORK_STATUS_PRIORITY, type WorkStatusSnapshot, type WorkStatusState } from '../../shared/work-status.ts';

/** 单个会话的活动工作条目。 */
export interface SessionWorkEntry {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly state: WorkStatusState;
  readonly seq: number;
  readonly task: string | null;
  /** 该会话最近一次工作状态写入时间（毫秒）。 */
  readonly updatedAtMs: number;
}

/** 从全部活跃会话条目中选出展示优先级最高（同档按 seq 更大）的一条。 */
export function pickDisplayedWorkEntry(entries: Iterable<SessionWorkEntry>): SessionWorkEntry | undefined {
  let best: SessionWorkEntry | undefined;
  for (const entry of entries) {
    if (
      !best ||
      WORK_STATUS_PRIORITY[entry.state] > WORK_STATUS_PRIORITY[best.state] ||
      (WORK_STATUS_PRIORITY[entry.state] === WORK_STATUS_PRIORITY[best.state] && entry.seq >= best.seq)
    ) {
      best = entry;
    }
  }
  return best;
}

/** 多会话工作状态聚合器。 */
export class WorkStatusStore {
  declare private readonly sessions: Map<string, SessionWorkEntry>;
  declare private readonly nowMs: () => number;
  declare private current: WorkStatusSnapshot;

  constructor(nowMs: () => number = Date.now) {
    this.sessions = new Map();
    this.nowMs = nowMs;
    this.current = { state: null, task: null, sessionId: null, sessionTitle: null, updatedAtMs: 0 };
  }

  /** 返回当前展示快照。 */
  snapshot(): WorkStatusSnapshot {
    return this.current;
  }

  /** 判断某会话当前是否存在活动工作条目。 */
  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** 写入会话工作档位；同档且序号不递增时返回 false。 */
  setState(sessionId: string, state: WorkStatusState, seq: number, sessionTitle?: string | null): boolean {
    const prev = this.sessions.get(sessionId);
    if (prev?.state === state && prev.seq >= seq) return false;
    this.sessions.set(sessionId, {
      sessionId,
      sessionTitle: sessionTitle ?? prev?.sessionTitle ?? null,
      state,
      seq,
      task: prev?.task ?? null,
      updatedAtMs: this.nowMs(),
    });
    this.recompute();
    return true;
  }

  /** 更新会话当前的工具/待办进度文案。 */
  setTask(sessionId: string, task: string | null): boolean {
    const prev = this.sessions.get(sessionId);
    if (!prev || prev.task === task) return false;
    this.sessions.set(sessionId, { ...prev, task, updatedAtMs: this.nowMs() });
    this.recompute();
    return true;
  }

  /** 刷新会话条目的活动时间，避免长回合被看门狗误回收。 */
  touch(sessionId: string): boolean {
    const prev = this.sessions.get(sessionId);
    if (!prev) return false;
    this.sessions.set(sessionId, { ...prev, updatedAtMs: this.nowMs() });
    return true;
  }

  /**
   * 回收超过时限且未被保护的会话条目。
   *
   * @returns 被清除的会话 ID 列表。
   */
  expireStale(nowMs: number, staleMs: number, keepSession: (sessionId: string) => boolean): string[] {
    const expired: string[] = [];
    for (const entry of this.sessions.values()) {
      if (keepSession(entry.sessionId)) continue;
      if (nowMs - entry.updatedAtMs < staleMs) continue;
      expired.push(entry.sessionId);
    }
    for (const sessionId of expired) this.sessions.delete(sessionId);
    if (expired.length > 0) this.recompute();
    return expired;
  }

  /** 同步刷新已有条目的会话标题。 */
  setSessionTitle(sessionId: string, title: string): void {
    const prev = this.sessions.get(sessionId);
    if (!prev || prev.sessionTitle === title) return;
    this.sessions.set(sessionId, { ...prev, sessionTitle: title });
    this.recompute();
  }

  /** 移除已完成或已中止的会话条目。 */
  clear(sessionId: string): boolean {
    if (!this.sessions.delete(sessionId)) return false;
    this.recompute();
    return true;
  }

  /** 清空全部会话状态。 */
  clearAll(): void {
    if (this.sessions.size === 0) return;
    this.sessions.clear();
    this.recompute();
  }

  private recompute(): void {
    const best = pickDisplayedWorkEntry(this.sessions.values());
    const nextState = best?.state ?? null;
    const nextTask = best?.task ?? null;
    const nextSessionId = best?.sessionId ?? null;
    const nextSessionTitle = best?.sessionTitle ?? null;
    if (
      this.current.state === nextState &&
      this.current.task === nextTask &&
      this.current.sessionId === nextSessionId &&
      this.current.sessionTitle === nextSessionTitle
    ) {
      return;
    }
    this.current = {
      state: nextState,
      task: nextTask,
      sessionId: nextSessionId,
      sessionTitle: nextSessionTitle,
      updatedAtMs: this.nowMs(),
    };
  }
}
