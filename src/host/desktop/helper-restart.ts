/**
 * Electron 桌宠子进程异常退出后的重启限流策略，防止崩溃死循环。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/helper-restart
 */

/** 重启限流参数。 */
export interface HelperRestartOptions {
  /** 统计窗口内允许的最大自动重启次数。 */
  readonly maxRestarts?: number;
  /** 滑动统计窗口（毫秒）。 */
  readonly windowMs?: number;
  /** 重启前的冷静等待（毫秒）。 */
  readonly delayMs?: number;
  /** 当前时间提供函数（便于测试注入）。 */
  readonly nowMs?: () => number;
}

/** 追踪异常退出次数并决定是否允许下一次自动重启。 */
export class HelperRestartPolicy {
  declare private readonly maxRestarts: number;
  declare private readonly windowMs: number;
  declare private readonly delayMs: number;
  declare private readonly nowMs: () => number;
  declare private timestamps: number[];

  constructor(options: HelperRestartOptions = {}) {
    this.maxRestarts = options.maxRestarts ?? 3;
    this.windowMs = options.windowMs ?? 30_000;
    this.delayMs = options.delayMs ?? 2_000;
    this.nowMs = options.nowMs ?? Date.now;
    this.timestamps = [];
  }

  /** 记录一次异常退出；若允许重启则返回等待毫秒数，否则返回 null。 */
  recordCrash(): number | null {
    const now = this.nowMs();
    this.timestamps = this.timestamps.filter((t) => now - t <= this.windowMs);
    if (this.timestamps.length >= this.maxRestarts) return null;
    this.timestamps.push(now);
    return this.delayMs;
  }

  /** 重置历史计数（例如手工重新启动后）。 */
  reset(): void {
    this.timestamps = [];
  }
}
