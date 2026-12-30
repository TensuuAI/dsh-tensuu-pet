/**
 * 按可见根会话聚合工作流状态：子代理、Job、工作流存活期间保持处理中，
 * 整棵树静止并经过统一宽限后才进入未读完成或异常未读。
 * @module @tensuuai/dsh-tensuu-pet/host/session/root-workflow-store
 */
import { SUBAGENT_ERROR_FLASH_MS, WORKFLOW_SETTLE_MS } from '../../shared/constants.ts';
import {
  emptyWorkStatusSnapshot,
  type RootBucket,
  type RootSessionView,
  type WorkStatusSnapshot,
  type WorkStatusState,
} from '../../shared/work-status.ts';

/** 根会话在宽限结束后的终态种类。 */
export type RootOutcome = 'completed' | 'error' | 'truncated';

interface RootRecord {
  sessionId: string;
  title: string | null;
  transient: WorkStatusState;
  task: string | null;
  /** 最近一次工具进度；人工待办展示期间先记下，待办结束后再回到气泡。 */
  progressTask: string | null;
  generation: number;
  notifiedGeneration: number;
  reactivated: boolean;
  outcome: RootOutcome | null;
  unread: boolean;
  waiting: boolean;
  rootTurnOpen: boolean;
  readonly openTurns: Set<string>;
  readonly runningAgents: Set<string>;
  readonly inflight: Map<string, number>;
  readonly jobs: Set<string>;
  readonly workflows: Set<string>;
  readonly subagentRuns: Set<string>;
  readonly inbox: Set<string>;
  flashUntilMs: number;
  flashTimer: NodeJS.Timeout | null;
  updatedAtMs: number;
  settleTimer: NodeJS.Timeout | null;
  settling: boolean;
  holdRunning: boolean;
}

/** 根会话聚合器对外回调。 */
export interface RootWorkflowStoreOptions {
  readonly nowMs?: () => number;
  readonly settleMs?: number;
  readonly flashMs?: number;
  readonly onChange?: () => void;
  readonly onSettled?: (event: RootSettledEvent) => void;
}

/** 宽限结束后的一次根会话收束。 */
export interface RootSettledEvent {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly outcome: RootOutcome;
  readonly generation: number;
  readonly replyText: string;
  readonly viewed: boolean;
}

/** 内存态根会话工作流存储。 */
export class RootWorkflowStore {
  private readonly roots = new Map<string, RootRecord>();
  private readonly replies = new Map<string, string>();
  private readonly nowMs: () => number;
  private readonly settleMs: number;
  private readonly flashMs: number;
  private readonly onChange: (() => void) | undefined;
  private readonly onSettled: ((event: RootSettledEvent) => void) | undefined;
  private viewedRootId: string | null = null;
  private current: WorkStatusSnapshot = emptyWorkStatusSnapshot();

  constructor(options: RootWorkflowStoreOptions = {}) {
    this.nowMs = options.nowMs ?? Date.now;
    this.settleMs = options.settleMs ?? WORKFLOW_SETTLE_MS;
    this.flashMs = options.flashMs ?? SUBAGENT_ERROR_FLASH_MS;
    this.onChange = options.onChange;
    this.onSettled = options.onSettled;
  }

  /** 当前展示快照。 */
  snapshot(): WorkStatusSnapshot {
    return this.current;
  }

  /** 记录当前用户正在看的可见根；可见且聚焦时由客户端上报。 */
  setViewedRoot(sessionId: string | null): boolean {
    const next = sessionId && sessionId.trim() ? sessionId.trim() : null;
    this.viewedRootId = next;
    if (!next) return false;
    return this.markRead(next);
  }

  /** 用户已查看该根会话：清除未读完成/异常，不打断仍在处理中的树。 */
  markRead(sessionId: string): boolean {
    const root = this.roots.get(sessionId);
    if (!root || !root.unread) return false;
    root.unread = false;
    if (!this.isLive(root) && !root.waiting && !root.settling) {
      this.cancelFlash(root);
      this.roots.delete(sessionId);
    }
    this.recompute();
    this.onChange?.();
    return true;
  }

  /** 真人用户消息：清除未读并开启新一代工作。 */
  noteRealUserTurn(sessionId: string, title?: string | null): void {
    const root = this.ensure(sessionId, title);
    this.withdrawUnread(root);
    root.outcome = null;
    this.bump(root);
  }

  /** 更新根会话标题。 */
  setTitle(sessionId: string, title: string): void {
    const root = this.roots.get(sessionId);
    if (!root || root.title === title) return;
    root.title = title;
    this.recompute();
    this.onChange?.();
  }

  migrateRoot(fromRootId: string, toRootId: string): boolean {
    if (fromRootId === toRootId) return false;
    const source = this.roots.get(fromRootId);
    if (!source) return false;
    const target = this.roots.get(toRootId);
    if (!target) {
      this.cancelSettle(source);
      this.roots.delete(fromRootId);
      source.sessionId = toRootId;
      source.rootTurnOpen = false;
      source.title = null;
      source.outcome = null;
      source.unread = false;
      source.reactivated = false;
      source.generation = 1;
      source.notifiedGeneration = 0;
      this.roots.set(toRootId, source);
      this.afterLivenessChange(source);
      return true;
    }
    this.mergeRoot(target, source);
    this.cancelSettle(source);
    this.cancelFlash(source);
    this.roots.delete(fromRootId);
    this.afterLivenessChange(target);
    return true;
  }

  /** 缓存根会话最近一段助手回复，供完成通知摘要。 */
  setReply(sessionId: string, text: string): void {
    this.replies.set(sessionId, text);
  }

  /** 标记提问/审批等待；waiting 桶优先于处理中。 */
  setWaiting(sessionId: string, waiting: boolean, title?: string | null, task?: string | null): void {
    const prev = this.roots.get(sessionId);
    const prevTitle = prev?.title ?? null;
    const root = this.ensure(sessionId, title);
    const titleChanged = prev !== undefined && prevTitle !== root.title;
    if (root.waiting === waiting && (!waiting || !task || root.task === task)) {
      // waiting 与任务都未变时标题仍可能已刷新：把新标题落进展示快照。
      if (titleChanged) {
        this.recompute();
        this.onChange?.();
      }
      return;
    }
    root.waiting = waiting;
    if (waiting) {
      this.cancelSettle(root);
      root.transient = 'waiting';
      if (task) root.task = task;
      this.withdrawUnread(root);
    } else {
      root.task = root.progressTask;
      if (!this.isLive(root) && root.outcome) {
        this.armSettle(root);
      } else if (root.transient === 'waiting') {
        root.transient = this.isLive(root) ? 'working' : 'result';
      }
    }
    this.bump(root);
  }

  /** 根或子孙开始活动：撤回未读完成并回到处理中。 */
  markRunning(sessionId: string, title: string | null, transient: WorkStatusState, task?: string | null): void {
    const root = this.ensure(sessionId, title);
    this.noteActivity(root, transient, task);
  }

  /** 打开一回合。 */
  openTurn(rootId: string, actorId: string, title?: string | null): void {
    const root = this.ensure(rootId, title);
    root.openTurns.add(actorId);
    if (actorId === rootId) root.rootTurnOpen = true;
    this.noteActivity(root, 'thinking', root.task);
  }

  /** 关闭一回合；根回合结束时记录终态，但仍要等整棵树静止。 */
  closeTurn(rootId: string, actorId: string, outcome: RootOutcome | 'idle' | null): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    root.openTurns.delete(actorId);
    if (actorId === rootId) {
      root.rootTurnOpen = false;
      root.holdRunning = false;
      if (outcome === 'idle') {
        if (!this.isLive(root) && !root.waiting) {
          this.cancelSettle(root);
          this.cancelFlash(root);
          this.roots.delete(rootId);
          this.recompute();
          this.onChange?.();
          return;
        }
      } else if (outcome) {
        root.outcome = outcome;
      }
    }
    this.afterLivenessChange(root);
  }

  /** 记录代理 running / idle。 */
  setAgentRunning(rootId: string, actorId: string, running: boolean, title?: string | null): void {
    if (running) {
      const root = this.ensure(rootId, title);
      root.runningAgents.add(actorId);
      this.noteActivity(root, root.transient === 'waiting' ? 'waiting' : 'working', root.task);
      return;
    }
    const root = this.roots.get(rootId);
    if (!root) return;
    const removed = root.runningAgents.delete(actorId);
    const clearedHold = root.runningAgents.size === 0 && root.holdRunning;
    if (clearedHold) root.holdRunning = false;
    if (!removed && !clearedHold) return;
    this.afterLivenessChange(root);
  }

  /** 在途工具计数。 */
  addInflight(rootId: string, actorId: string, title?: string | null, task?: string | null): void {
    const root = this.ensure(rootId, title);
    root.inflight.set(actorId, (root.inflight.get(actorId) ?? 0) + 1);
    if (task !== undefined) root.progressTask = task;
    if (root.waiting) {
      this.bump(root);
      return;
    }
    this.noteActivity(root, 'working', task ?? root.task);
  }

  /** 工具结束。 */
  removeInflight(rootId: string, actorId: string, task?: string | null): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    const next = (root.inflight.get(actorId) ?? 1) - 1;
    if (next <= 0) root.inflight.delete(actorId);
    else root.inflight.set(actorId, next);
    if (task !== undefined) root.progressTask = task;
    else if (this.inflightTotal(root) === 0) root.progressTask = null;
    if (root.waiting) {
      this.bump(root);
      return;
    }
    root.transient = this.inflightTotal(root) > 0 ? 'working' : 'result';
    if (task !== undefined) root.task = task;
    this.afterLivenessChange(root);
  }

  /** 子代理 / Job / 工作流开始。 */
  beginHandle(rootId: string, kind: 'job' | 'workflow' | 'subagent', handleId: string, title?: string | null): void {
    const root = this.ensure(rootId, title);
    this.handleSet(root, kind).add(handleId);
    this.noteActivity(root, 'working', root.task);
  }

  /** 子代理 / Job / 工作流结束。 */
  endHandle(rootId: string, kind: 'job' | 'workflow' | 'subagent', handleId: string): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    this.handleSet(root, kind).delete(handleId);
    this.afterLivenessChange(root);
  }

  /** 收件箱出现待领取消息：视为即将唤醒，保持处理中。 */
  noteInbox(rootId: string, token: string, pending: boolean, title?: string | null): void {
    if (pending) {
      const root = this.ensure(rootId, title);
      root.inbox.add(token);
      this.noteActivity(root, root.transient === 'waiting' ? 'waiting' : 'thinking', root.task, false);
      return;
    }
    const root = this.roots.get(rootId);
    if (!root || !root.inbox.delete(token)) return;
    this.afterLivenessChange(root);
  }

  clearInbox(rootId: string, actorId: string): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    const prefix = `${actorId}:`;
    let removed = false;
    for (const token of [...root.inbox]) {
      if (!token.startsWith(prefix)) continue;
      root.inbox.delete(token);
      removed = true;
    }
    if (removed) this.afterLivenessChange(root);
  }

  /** 子代理异常只做短暂视觉提示，不进入异常未读。 */
  flashSubagentError(rootId: string, title?: string | null): void {
    const root = this.ensure(rootId, title);
    this.cancelFlash(root);
    root.flashUntilMs = this.nowMs() + this.flashMs;
    root.transient = 'error';
    root.task = '子任务异常，主会话仍在处理';
    this.noteActivity(root, 'error', root.task);
    const timer = setTimeout(() => {
      root.flashTimer = null;
      this.endFlash(root.sessionId);
    }, this.flashMs);
    timer.unref?.();
    root.flashTimer = timer;
  }

  /** 刷新根会话活动时间，避免看门狗误回收。 */
  touch(rootId: string): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    root.updatedAtMs = this.nowMs();
  }

  /** 该根是否仍有子孙、Job、工作流或未关闭回合。 */
  isRootLive(rootId: string): boolean {
    const root = this.roots.get(rootId);
    return root ? this.isLive(root) || root.settling || root.waiting : false;
  }

  /**
   * 回收长时间无事件且已无存活信号的处理中根会话。
   * 未读完成/异常不按空闲超时清除。
   */
  expireStale(nowMs: number, staleMs: number): string[] {
    const expired: string[] = [];
    for (const root of this.roots.values()) {
      if (root.holdRunning && nowMs - root.updatedAtMs >= staleMs) root.holdRunning = false;
      if (root.unread || root.waiting || this.isLive(root) || root.settling) continue;
      if (nowMs - root.updatedAtMs < staleMs) continue;
      expired.push(root.sessionId);
    }
    for (const sessionId of expired) {
      const root = this.roots.get(sessionId);
      if (root) {
        this.cancelSettle(root);
        this.cancelFlash(root);
      }
      this.roots.delete(sessionId);
    }
    if (expired.length > 0) {
      this.recompute();
      this.onChange?.();
    }
    return expired;
  }

  /** 释放全部定时器。 */
  dispose(): void {
    for (const root of this.roots.values()) {
      this.cancelSettle(root);
      this.cancelFlash(root);
    }
    this.roots.clear();
  }

  private ensure(sessionId: string, title?: string | null): RootRecord {
    const prev = this.roots.get(sessionId);
    if (prev) {
      if (title) prev.title = title;
      return prev;
    }
    const created: RootRecord = {
      sessionId,
      title: title ?? null,
      transient: 'thinking',
      task: null,
      progressTask: null,
      generation: 1,
      notifiedGeneration: 0,
      reactivated: false,
      outcome: null,
      unread: false,
      waiting: false,
      rootTurnOpen: false,
      openTurns: new Set(),
      runningAgents: new Set(),
      inflight: new Map(),
      jobs: new Set(),
      workflows: new Set(),
      subagentRuns: new Set(),
      inbox: new Set(),
      flashUntilMs: 0,
      flashTimer: null,
      updatedAtMs: this.nowMs(),
      settleTimer: null,
      settling: false,
      holdRunning: false,
    };
    this.roots.set(sessionId, created);
    return created;
  }

  private handleSet(root: RootRecord, kind: 'job' | 'workflow' | 'subagent'): Set<string> {
    if (kind === 'job') return root.jobs;
    if (kind === 'workflow') return root.workflows;
    return root.subagentRuns;
  }

  private inflightTotal(root: RootRecord): number {
    let total = 0;
    for (const count of root.inflight.values()) total += count;
    return total;
  }

  private mergeRoot(target: RootRecord, source: RootRecord): void {
    if (target.task === null) target.task = source.task;
    if (target.progressTask === null) target.progressTask = source.progressTask;
    for (const actor of source.openTurns) target.openTurns.add(actor);
    for (const actor of source.runningAgents) target.runningAgents.add(actor);
    for (const [actor, count] of source.inflight) {
      target.inflight.set(actor, (target.inflight.get(actor) ?? 0) + count);
    }
    for (const jobId of source.jobs) target.jobs.add(jobId);
    for (const workflowId of source.workflows) target.workflows.add(workflowId);
    for (const runId of source.subagentRuns) target.subagentRuns.add(runId);
    for (const token of source.inbox) target.inbox.add(token);
    target.waiting = target.waiting || source.waiting;
    target.updatedAtMs = Math.max(target.updatedAtMs, source.updatedAtMs);
    target.holdRunning = target.holdRunning || source.holdRunning;
    if (source.flashUntilMs > target.flashUntilMs) {
      this.cancelFlash(target);
      target.flashUntilMs = source.flashUntilMs;
    }
    if (source.waiting) target.transient = 'waiting';
    else if (target.transient === 'thinking' && source.transient !== 'thinking') target.transient = source.transient;
    this.armFlashTimer(target);
  }

  private armFlashTimer(root: RootRecord): void {
    if (root.flashTimer || root.flashUntilMs <= this.nowMs()) return;
    const timer = setTimeout(() => {
      root.flashTimer = null;
      this.endFlash(root.sessionId);
    }, root.flashUntilMs - this.nowMs());
    timer.unref?.();
    root.flashTimer = timer;
  }

  private isLive(root: RootRecord): boolean {
    return (
      root.openTurns.size > 0 ||
      root.runningAgents.size > 0 ||
      this.inflightTotal(root) > 0 ||
      root.jobs.size > 0 ||
      root.workflows.size > 0 ||
      root.subagentRuns.size > 0 ||
      root.inbox.size > 0 ||
      root.holdRunning
    );
  }

  private noteActivity(root: RootRecord, transient: WorkStatusState, task?: string | null, hold = true): void {
    this.cancelSettle(root);
    if (root.unread) {
      this.withdrawUnread(root);
      root.reactivated = true;
    }
    if (hold) root.holdRunning = true;
    if (root.waiting) {
      root.transient = 'waiting';
      this.bump(root);
      return;
    }
    root.transient = transient;
    if (task !== undefined) {
      root.task = task;
      root.progressTask = task;
    }
    this.bump(root);
  }

  private withdrawUnread(root: RootRecord): void {
    if (!root.unread && root.outcome === null) return;
    root.unread = false;
    root.outcome = null;
    root.generation += 1;
    root.reactivated = true;
  }

  private afterLivenessChange(root: RootRecord): void {
    if (root.waiting) {
      this.bump(root);
      return;
    }
    if (this.isLive(root)) {
      root.transient = root.transient === 'waiting' ? 'working' : root.transient;
      this.bump(root);
      return;
    }
    if (root.outcome) {
      if (!root.unread) this.armSettle(root);
      this.bump(root);
      return;
    }
    if (!root.unread) {
      this.cancelSettle(root);
      this.cancelFlash(root);
      this.roots.delete(root.sessionId);
    }
    this.recompute();
    this.onChange?.();
  }

  private armSettle(root: RootRecord): void {
    this.cancelSettle(root);
    root.settling = true;
    root.transient = root.outcome === 'completed' ? 'result' : 'error';
    const timer = setTimeout(() => {
      root.settleTimer = null;
      root.settling = false;
      this.finishSettle(root.sessionId);
    }, this.settleMs);
    timer.unref?.();
    root.settleTimer = timer;
  }

  private finishSettle(rootId: string): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    if (root.waiting || this.isLive(root)) {
      root.transient = root.waiting ? 'waiting' : 'working';
      this.bump(root);
      return;
    }
    if (!root.outcome) {
      this.cancelFlash(root);
      this.roots.delete(rootId);
      this.recompute();
      this.onChange?.();
      return;
    }
    const viewed = this.viewedRootId === rootId;
    root.unread = !viewed;
    root.transient = root.outcome === 'completed' ? 'success' : 'error';
    root.task = null;
    root.reactivated = false;
    const shouldNotify = !viewed && root.notifiedGeneration !== root.generation;
    if (shouldNotify) root.notifiedGeneration = root.generation;
    this.bump(root);
    if (shouldNotify) {
      this.onSettled?.({
        sessionId: root.sessionId,
        sessionTitle: root.title,
        outcome: root.outcome,
        generation: root.generation,
        replyText: this.replies.get(rootId) ?? '',
        viewed,
      });
    }
    if (viewed) {
      root.unread = false;
      this.cancelFlash(root);
      this.roots.delete(rootId);
      this.recompute();
      this.onChange?.();
    }
  }

  private cancelSettle(root: RootRecord): void {
    if (root.settleTimer) {
      clearTimeout(root.settleTimer);
      root.settleTimer = null;
    }
    root.settling = false;
  }

  private cancelFlash(root: RootRecord): void {
    if (root.flashTimer) {
      clearTimeout(root.flashTimer);
      root.flashTimer = null;
    }
  }

  /** 闪示到期后恢复处理中外观，并清掉短暂异常文案。 */
  private endFlash(rootId: string): void {
    const root = this.roots.get(rootId);
    if (!root) return;
    root.flashUntilMs = 0;
    if (root.task === '子任务异常，主会话仍在处理') root.task = null;
    if (root.transient === 'error' && this.bucketOf(root) === 'running') {
      root.transient = this.isLive(root) || root.rootTurnOpen ? 'working' : 'thinking';
    }
    this.recompute();
    this.onChange?.();
  }

  private bump(root: RootRecord): void {
    root.updatedAtMs = this.nowMs();
    this.recompute();
    this.onChange?.();
  }

  private bucketOf(root: RootRecord): RootBucket | null {
    if (root.waiting) return 'waiting';
    if (this.isLive(root) || root.settling || root.rootTurnOpen) return 'running';
    if (root.unread && (root.outcome === 'error' || root.outcome === 'truncated')) return 'error_unread';
    if (root.unread && root.outcome === 'completed') return 'completed_unread';
    return null;
  }

  private recompute(): void {
    const roots: RootSessionView[] = [];
    let waitingCount = 0;
    let runningCount = 0;
    let errorUnreadCount = 0;
    let completedUnreadCount = 0;
    let best: RootRecord | undefined;
    let bestBucket: RootBucket | null = null;
    const rank: Record<RootBucket, number> = {
      waiting: 4,
      running: 3,
      error_unread: 2,
      completed_unread: 1,
    };

    for (const root of this.roots.values()) {
      const bucket = this.bucketOf(root);
      if (!bucket) continue;
      if (bucket === 'waiting') waitingCount += 1;
      else if (bucket === 'running') runningCount += 1;
      else if (bucket === 'error_unread') errorUnreadCount += 1;
      else completedUnreadCount += 1;
      const flash = root.flashUntilMs > this.nowMs();
      roots.push({
        sessionId: root.sessionId,
        sessionTitle: root.title,
        bucket,
        state: flash ? 'error' : this.displayState(root, bucket),
        task: root.task,
        reactivated: root.reactivated,
      });
      if (!bestBucket || rank[bucket] > rank[bestBucket]) {
        best = root;
        bestBucket = bucket;
      }
    }

    const state = best && bestBucket ? this.displayState(best, bestBucket) : null;
    const next: WorkStatusSnapshot = {
      state,
      task: best?.task ?? null,
      sessionId: best?.sessionId ?? null,
      sessionTitle: best?.title ?? null,
      updatedAtMs: this.nowMs(),
      waitingCount,
      runningCount,
      errorUnreadCount,
      completedUnreadCount,
      roots,
    };
    if (snapshotEquals(this.current, next)) return;
    this.current = next;
  }

  private displayState(root: RootRecord, bucket: RootBucket): WorkStatusState {
    if (bucket === 'waiting') return 'waiting';
    if (bucket === 'error_unread') return 'error';
    if (bucket === 'completed_unread') return 'success';
    if (root.flashUntilMs > this.nowMs()) return 'error';
    if (root.settling) return root.outcome === 'completed' ? 'result' : 'error';
    return root.transient === 'success' ? 'working' : root.transient;
  }
}

function snapshotEquals(prev: WorkStatusSnapshot, next: WorkStatusSnapshot): boolean {
  return (
    prev.state === next.state &&
    prev.task === next.task &&
    prev.sessionId === next.sessionId &&
    prev.sessionTitle === next.sessionTitle &&
    prev.waitingCount === next.waitingCount &&
    prev.runningCount === next.runningCount &&
    prev.errorUnreadCount === next.errorUnreadCount &&
    prev.completedUnreadCount === next.completedUnreadCount &&
    JSON.stringify(prev.roots) === JSON.stringify(next.roots)
  );
}
