/**
 * 桌面 Electron 宠物窗口启动器：负责拉起、崩溃限流自愈、配置切换启停与干净退出。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/launcher
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HostLogger } from '../context.ts';
import { helperRuntimeDir, PACKAGE_ROOT } from '../paths.ts';
import type { RouteResult } from '../routes/router.ts';
import { ensureElectron } from './electron-download.ts';
import { HelperChild, type HelperControlResult } from './helper-child.ts';
import { HelperRestartPolicy } from './helper-restart.ts';

/** 启动器依赖。 */
export interface DesktopLauncherDeps {
  readonly logger: HostLogger;
  readonly handleRoute: (url: string, method: string, body?: string, signal?: AbortSignal) => Promise<RouteResult>;
  readonly packageRoot?: string;
  readonly resolveHostOrigin?: () => string;
  readonly handshakeTimeoutMs?: number;
  readonly windowTimeoutMs?: number;
}

/** 负责管理桌面 Electron 桌宠子进程的整个生命周期。 */
export class DesktopPetLauncher {
  declare private readonly logger: HostLogger;
  declare private readonly handleRoute: DesktopLauncherDeps['handleRoute'];
  declare private readonly packageRoot: string;
  declare private readonly resolveHostOrigin: () => string;
  declare private readonly restartPolicy: HelperRestartPolicy;
  declare private readonly handshakeTimeoutMs: number | undefined;
  declare private readonly windowTimeoutMs: number | undefined;
  declare private child: HelperChild | null;
  declare private restartTimer: NodeJS.Timeout | null;
  private generation = 0;
  private failure = '';

  status() {
    if (!this.enabled) return '已停用';
    if (this.failure) return this.failure;
    if (this.isRunning()) return '运行中';
    if (this.child?.loaded) return '已隐藏';
    return this.child ? '窗口启动中' : '正在准备 Electron';
  }

  /** 执行控制动作；show/reset/card 经鉴权回环桥发给已就绪 helper，失败返回明确错误。 */
  async control(action: string, signal?: AbortSignal): Promise<HelperControlResult> {
    if (!this.enabled) return { ok: false, error: { code: 'launcher-disabled', message: '桌宠未启用' } };
    if (action === 'show' || action === 'reset' || action === 'card') {
      if (!this.child) return { ok: false, error: { code: 'helper-unavailable', message: '桌宠尚未启动' } };
      return this.child.control(action, signal);
    }
    if (action !== 'restart') return { ok: false, error: { code: 'invalid-action', message: '不支持的控制动作' } };
    const stopped = this.stop();
    const generation = this.generation;
    await stopped;
    if (this.generation === generation) this.start();
    return { ok: true, delivery: 'applied' };
  }
  declare private enabled: boolean;

  constructor(deps: DesktopLauncherDeps) {
    this.logger = deps.logger;
    this.handleRoute = deps.handleRoute;
    this.packageRoot = deps.packageRoot ?? PACKAGE_ROOT;
    this.resolveHostOrigin = deps.resolveHostOrigin ?? (() => '');
    this.restartPolicy = new HelperRestartPolicy();
    this.handshakeTimeoutMs = deps.handshakeTimeoutMs;
    this.windowTimeoutMs = deps.windowTimeoutMs;
    this.child = null;
    this.restartTimer = null;
    this.enabled = false;
  }

  /** 启动桌宠子进程；若环境禁用或缺少 Electron 可执行文件，则记录信息后安全跳过。 */
  start(): void {
    if (process.env.DSH_TENSUU_PET_NO_DESKTOP === '1') {
      this.logger.info?.('[tensuu-pet] desktop helper disabled via DSH_TENSUU_PET_NO_DESKTOP=1');
      return;
    }
    this.enabled = true;
    this.restartPolicy.reset();
    this.spawnIfNeeded();
  }

  /** 根据最新配置同步启停桌面窗口。 */
  syncEnabled(shouldRun: boolean): void {
    if (shouldRun && !this.enabled) {
      this.start();
    } else if (!shouldRun && this.enabled) {
      void this.stop();
    }
  }

  /** 优雅停止桌宠子进程与待执行的重启定时器。 */
  async stop(): Promise<void> {
    this.generation++;
    this.enabled = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const active = this.child;
    this.child = null;
    if (active) await active.stop();
  }

  /** 判断当前是否有活跃的桌宠子进程。 */
  isRunning(): boolean {
    return this.child?.isVisible() === true;
  }

  private spawnIfNeeded(): void {
    if (!this.enabled || this.child?.isAlive()) return;
    this.failure = '';
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      this.failure = '没有可用的图形显示环境';
      return;
    }
    const generation = ++this.generation;
    void ensureElectron()
      .then((binary) => {
        if (generation === this.generation && this.enabled && !this.child) this.launch(binary);
      })
      .catch((error: unknown) => {
        if (generation !== this.generation) return;
        this.failure = `启动失败：${String(error)}`;
        this.logger.warn?.(`[tensuu-pet] ${this.failure}`);
      });
  }

  private launch(electronBin: string): void {
    const helperDir = helperRuntimeDir(this.packageRoot);
    if (!existsSync(join(helperDir, 'main.js'))) {
      throw new Error(`缺少桌宠入口：${helperDir}`);
    }
    this.logger.info?.('[tensuu-pet] starting Electron desktop pet helper');
    const generation = this.generation;
    this.child = new HelperChild({
      electronBin,
      helperDir,
      logger: this.logger,
      handleRoute: this.handleRoute,
      hostOrigin: this.resolveHostOrigin(),
      handshakeTimeoutMs: this.handshakeTimeoutMs,
      windowTimeoutMs: this.windowTimeoutMs,
      onUnexpectedExit: (code, signal) => {
        if (generation !== this.generation) return;
        this.child = null;
        if (!this.enabled) return;
        this.failure = `桌宠已退出：${signal ?? code ?? '等待窗口超时'}`;
        if (code === 0) return;
        const delayMs = this.restartPolicy.recordCrash();
        if (delayMs === null) {
          this.logger.warn?.(
            `[tensuu-pet] Electron helper exited repeatedly (code=${String(code)}, signal=${String(signal)}); pausing auto-restart`,
          );
          return;
        }
        this.logger.warn?.(
          `[tensuu-pet] Electron helper exited unexpectedly (code=${String(code)}, signal=${String(signal)}); restarting in ${delayMs}ms`,
        );
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this.spawnIfNeeded();
        }, delayMs);
        this.restartTimer.unref?.();
      },
    });
  }
}
