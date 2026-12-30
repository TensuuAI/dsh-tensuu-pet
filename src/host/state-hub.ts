/**
 * 版本化状态中枢与长轮询等待器：所有桌面渲染端与客户端桥接共享同一份权威快照。
 * @module @tensuuai/dsh-tensuu-pet/host/state-hub
 */
import { STATE_POLL_MAX_WAIT_MS } from '../shared/constants.ts';
import type { PetConfig } from '../shared/config.ts';
import type { PendingInteraction } from '../shared/interaction.ts';
import type { DesktopNotificationPayload } from '../shared/notify.ts';
import { emptyWorkStatusSnapshot, type WorkStatusSnapshot } from '../shared/work-status.ts';
import type { SidebarAlignmentSnapshot } from '../shared/sidebar-alignment.ts';

/** 单个状态段：每次写入递增 counter，消费端只按 counter 判定是否变化。 */
export interface StateLeaf<T> {
  readonly counter: number;
  readonly data: T;
}

/** 会话跳转信号。 */
export interface FocusSessionSignal {
  readonly sessionId: string;
  readonly requestedAtMs: number;
}

/** `GET /state` 返回的完整版本化快照。 */
export interface HubStateSnapshot {
  readonly counter: number;
  readonly sections: {
    readonly config: StateLeaf<PetConfig>;
    readonly workStatus: StateLeaf<WorkStatusSnapshot>;
    readonly pendingQueue: StateLeaf<readonly PendingInteraction[]>;
    readonly notify: StateLeaf<DesktopNotificationPayload | null>;
    readonly focusSession: StateLeaf<FocusSessionSignal | null>;
    readonly sidebarAlignment: StateLeaf<SidebarAlignmentSnapshot | null>;
  };
}

/** 长轮询挂起等待项。 */
interface PollWaiter {
  readonly since: number;
  readonly resolve: (snapshot: HubStateSnapshot) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanup: () => void;
}

/** 宿主状态中枢：按段写入并即时唤醒所有挂起的长轮询。 */
export class StateHub {
  declare private version: number;
  declare private configLeaf: StateLeaf<PetConfig>;
  declare private workStatusLeaf: StateLeaf<WorkStatusSnapshot>;
  declare private pendingQueueLeaf: StateLeaf<readonly PendingInteraction[]>;
  declare private notifyLeaf: StateLeaf<DesktopNotificationPayload | null>;
  declare private focusSessionLeaf: StateLeaf<FocusSessionSignal | null>;
  declare private sidebarAlignmentLeaf: StateLeaf<SidebarAlignmentSnapshot | null>;
  declare private readonly waiters: Set<PollWaiter>;
  declare private flushScheduled: boolean;
  declare private disposed: boolean;

  constructor(initialConfig: PetConfig) {
    this.version = 1;
    this.configLeaf = { counter: 1, data: initialConfig };
    this.workStatusLeaf = {
      counter: 1,
      data: emptyWorkStatusSnapshot(),
    };
    this.pendingQueueLeaf = { counter: 1, data: [] };
    this.notifyLeaf = { counter: 0, data: null };
    this.focusSessionLeaf = { counter: 0, data: null };
    this.sidebarAlignmentLeaf = { counter: 0, data: null };
    this.waiters = new Set();
    this.flushScheduled = false;
    this.disposed = false;
  }

  /** 返回当前全量状态快照。 */
  snapshot(): HubStateSnapshot {
    return {
      counter: this.version,
      sections: {
        config: this.configLeaf,
        workStatus: this.workStatusLeaf,
        pendingQueue: this.pendingQueueLeaf,
        notify: this.notifyLeaf,
        focusSession: this.focusSessionLeaf,
        sidebarAlignment: this.sidebarAlignmentLeaf,
      },
    };
  }

  /** 发布新配置。 */
  publishConfig(config: PetConfig): void {
    this.configLeaf = { counter: this.bump(), data: config };
    this.scheduleFlush();
  }

  /** 发布工作状态快照（内容未变时不递增版本号）。 */
  publishWorkStatus(next: WorkStatusSnapshot): void {
    const prev = this.workStatusLeaf.data;
    if (
      prev.state === next.state &&
      prev.task === next.task &&
      prev.sessionId === next.sessionId &&
      prev.sessionTitle === next.sessionTitle &&
      prev.waitingCount === next.waitingCount &&
      prev.runningCount === next.runningCount &&
      prev.errorUnreadCount === next.errorUnreadCount &&
      prev.completedUnreadCount === next.completedUnreadCount &&
      JSON.stringify(prev.roots) === JSON.stringify(next.roots)
    ) {
      return;
    }
    this.workStatusLeaf = { counter: this.bump(), data: next };
    this.scheduleFlush();
  }

  /** 发布多会话待处理队列。 */
  publishPendingQueue(items: readonly PendingInteraction[]): void {
    this.pendingQueueLeaf = { counter: this.bump(), data: items };
    this.scheduleFlush();
  }

  /** 发布一条系统通知。 */
  publishNotify(notification: DesktopNotificationPayload): void {
    this.notifyLeaf = { counter: this.bump(), data: notification };
    this.scheduleFlush();
  }

  /** 发布跳转指定 DSH 会话的请求。 */
  publishFocusSession(sessionId: string, nowMs = Date.now()): void {
    this.focusSessionLeaf = { counter: this.bump(), data: { sessionId, requestedAtMs: nowMs } };
    this.scheduleFlush();
  }

  /** 发布侧栏对齐投影（null 表示尚未有桌面主窗口接入）。 */
  publishSidebarAlignment(snapshot: SidebarAlignmentSnapshot | null): void {
    this.sidebarAlignmentLeaf = { counter: this.bump(), data: snapshot };
    this.scheduleFlush();
  }

  /**
   * 长轮询等待：若当前版本号已大于 `since` 则立即返回，否则最多挂起 `timeoutMs`。
   *
   * @param since - 客户端上次收到的顶层版本号。
   * @param timeoutMs - 最长等待毫秒数，将被夹取到 `[0, STATE_POLL_MAX_WAIT_MS]`。
   * @param signal - 可选取消信号（客户端断连时立即释放）。
   */
  waitSince(since: number, timeoutMs: number, signal?: AbortSignal): Promise<HubStateSnapshot> {
    if (this.disposed || this.version > since || timeoutMs <= 0 || signal?.aborted) {
      return Promise.resolve(this.snapshot());
    }
    const clampedMs = Math.min(Math.max(0, Math.floor(timeoutMs)), STATE_POLL_MAX_WAIT_MS);
    return new Promise((resolve) => {
      const finish = (): void => {
        waiter.cleanup();
        resolve(this.snapshot());
      };
      const onAbort = (): void => finish();
      const timer = setTimeout(finish, clampedMs);
      timer.unref?.();
      const waiter: PollWaiter = {
        since,
        resolve,
        timer,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          this.waiters.delete(waiter);
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.add(waiter);
    });
  }

  /** 卸载时立即唤醒并释放所有挂起中的长轮询。 */
  dispose(): void {
    this.disposed = true;
    const snap = this.snapshot();
    for (const waiter of [...this.waiters]) {
      waiter.cleanup();
      waiter.resolve(snap);
    }
  }

  private bump(): number {
    this.version += 1;
    return this.version;
  }

  /** 同一同步流程内的多次发布合并到微任务末尾唤醒，避免长轮询拿到跨 section 的中间态。 */
  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      if (!this.disposed) this.flushWaiters();
    });
  }

  private flushWaiters(): void {
    if (this.waiters.size === 0) return;
    const snap = this.snapshot();
    for (const waiter of [...this.waiters]) {
      if (snap.counter > waiter.since) {
        waiter.cleanup();
        waiter.resolve(snap);
      }
    }
  }
}
