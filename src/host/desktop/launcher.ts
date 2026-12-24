/**
 * 桌面 Electron 宠物窗口启动器：负责拉起、崩溃限流自愈、配置切换启停与干净退出。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/launcher
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HostLogger } from '../context.ts';
import { helperRuntimeDir, PACKAGE_ROOT } from '../paths.ts';
import type { RouteResult } from '../routes/router.ts';
import { resolveElectronBinary } from './electron.ts';
import { HelperChild } from './helper-child.ts';
import { HelperRestartPolicy } from './helper-restart.ts';

/** 启动器依赖。 */
export interface DesktopLauncherDeps {
  readonly logger: HostLogger;
  readonly handleRoute: (url: string, method: string, body?: string, signal?: AbortSignal) => Promise<RouteResult>;
  readonly packageRoot?: string;
}

/** 负责管理桌面 Electron 桌宠子进程的整个生命周期。 */
export class DesktopPetLauncher {
  declare private readonly logger: HostLogger;
  declare private readonly handleRoute: DesktopLauncherDeps['handleRoute'];
  declare private readonly packageRoot: string;
  declare private readonly restartPolicy: HelperRestartPolicy;
  declare private child: HelperChild | null;
  declare private restartTimer: NodeJS.Timeout | null;
  declare private enabled: boolean;

  constructor(deps: DesktopLauncherDeps) {
    this.logger = deps.logger;
    this.handleRoute = deps.handleRoute;
    this.packageRoot = deps.packageRoot ?? PACKAGE_ROOT;
    this.restartPolicy = new HelperRestartPolicy();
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
    return this.child?.isAlive() === true;
  }

  private spawnIfNeeded(): void {
    if (!this.enabled || this.child?.isAlive()) return;
    const electronBin = resolveElectronBinary(this.packageRoot);
    if (!electronBin) {
      this.logger.info?.('[tensuu-pet] Electron binary not found; running in headless host mode');
      return;
    }
    const helperDir = helperRuntimeDir(this.packageRoot);
    if (!existsSync(join(helperDir, 'main.js'))) {
      this.logger.warn?.(`[tensuu-pet] Electron helper entrypoint missing at ${helperDir}`);
      return;
    }
    this.logger.info?.('[tensuu-pet] starting Electron desktop pet helper');
    this.child = new HelperChild({
      electronBin,
      helperDir,
      logger: this.logger,
      handleRoute: this.handleRoute,
      onUnexpectedExit: (code, signal) => {
        this.child = null;
        if (!this.enabled) return;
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
