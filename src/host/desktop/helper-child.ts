/**
 * 管理单个 Electron 桌宠子进程及其双向通信桥（stdout JSON 行 + loopback HTTP `/respond`）。
 *
 * DSH Desktop 的安全策略会阻止无鉴权本地直连，因此渲染进程通过 preload → Electron 主进程 →
 * stdout 协议行向宿主请求内部路由，宿主处理完毕后再 POST 到 helper 临时回环端口的 `/respond`。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/helper-child
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { BRIDGE_PREFIX } from '../../shared/constants.ts';
import type { HostLogger } from '../context.ts';
import type { RouteResult } from '../routes/router.ts';
import { gracefulQuitHelper } from './helper-quit.ts';

/** 可由宿主控制 helper 的动作。 */
export type HelperControlAction = 'show' | 'reset' | 'card';
/** 控制动作的结果语义：applied 已作用于窗口，dispatched 仅确认派发给渲染层。 */
export type HelperControlDelivery = 'applied' | 'dispatched';
/** 控制结果；失败携带稳定错误码和可展示给设置页的文案。 */
export type HelperControlResult =
  | { readonly ok: true; readonly delivery: HelperControlDelivery }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

const MAX_CONTROL_RESPONSE_BYTES = 16 * 1024;

function controlFailure(code: string, message: string): HelperControlResult {
  return { ok: false, error: { code, message } };
}

/** 桌宠子进程启动参数。 */
export interface HelperChildOptions {
  readonly electronBin: string;
  readonly helperDir: string;
  readonly logger: HostLogger;
  readonly handleRoute: (url: string, method: string, body?: string, signal?: AbortSignal) => Promise<RouteResult>;
  readonly onUnexpectedExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  readonly hostOrigin?: string;
  /** 启动后等待 bridge ready 的时限；缺省 15 秒。 */
  readonly handshakeTimeoutMs?: number;
  /** bridge ready 后等待窗口可见的时限；缺省 30 秒。 */
  readonly windowTimeoutMs?: number;
  /** 等待 helper 执行控制动作回执的时限；缺省 5 秒。 */
  readonly controlTimeoutMs?: number;
}

interface BridgeReadyMessage {
  readonly type: 'ready';
  readonly port: number;
}

interface BridgeRequestMessage {
  readonly type: 'request';
  readonly id: number;
  readonly method: string;
  readonly url: string;
  readonly body?: string;
}

type BridgeMessage = BridgeReadyMessage | BridgeRequestMessage;

/** 封装单个 Electron 桌宠子进程的运行状态与通信桥。 */
export class HelperChild {
  private visible = false;
  loaded = false;

  /** 通过已握手 helper 的鉴权回环桥执行控制动作，不重试以免重复切换。 */
  async control(action: HelperControlAction, signal?: AbortSignal): Promise<HelperControlResult> {
    if (signal?.aborted) return controlFailure('control-aborted', '控制请求已取消');
    if (this.stopping || !this.isAlive()) return controlFailure('helper-unavailable', '桌宠进程未运行');
    if (this.port === null || !this.loaded) return controlFailure('helper-not-ready', '桌宠窗口尚未就绪');
    return this.requestControl(action, this.port, signal);
  }
  private deadline: NodeJS.Timeout | undefined;

  isVisible(): boolean {
    return this.visible && this.isAlive();
  }
  declare private readonly child: ChildProcess;
  declare private readonly token: string;
  declare private readonly logger: HostLogger;
  declare private readonly handleRoute: HelperChildOptions['handleRoute'];
  declare private readonly inFlight: Set<AbortController>;
  declare private readonly handshakeTimeoutMs: number;
  declare private readonly windowTimeoutMs: number;
  declare private readonly controlTimeoutMs: number;
  declare private port: number | null;
  declare private stopping: boolean;

  constructor(options: HelperChildOptions) {
    this.token = randomBytes(16).toString('hex');
    this.logger = options.logger;
    this.handleRoute = options.handleRoute;
    this.inFlight = new Set();
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 15_000;
    this.windowTimeoutMs = options.windowTimeoutMs ?? 30_000;
    this.controlTimeoutMs = options.controlTimeoutMs ?? 5000;
    this.port = null;
    this.stopping = false;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_TENSUU_PET_BRIDGE_TOKEN: this.token,
      DSH_TENSUU_PET_HOST_PID: String(process.pid),
      ...(options.hostOrigin ? { DSH_TENSUU_PET_HOST_ORIGIN: options.hostOrigin } : {}),
    };
    // 必须移除 ELECTRON_RUN_AS_NODE，否则 Electron 会退化成普通 Node 进程而无法创建窗口
    delete env.ELECTRON_RUN_AS_NODE;

    this.child = spawn(options.electronBin, [join(options.helperDir, 'main.js')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
    });

    this.attachStreams(options.onUnexpectedExit);
    this.armTimeout(this.handshakeTimeoutMs, '通信握手', options.onUnexpectedExit);
  }

  private armTimeout(ms: number, stage: string, onExit: HelperChildOptions['onUnexpectedExit']): void {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => {
      if (!this.isAlive()) return;
      this.logger.warn?.(`[tensuu-pet] ${stage}超时`);
      void this.stop()
        .then(() => onExit(null, null))
        .catch((error: unknown) => this.logger.warn?.(String(error)));
    }, ms);
    this.deadline.unref();
  }

  /** 判断子进程是否仍在存活。 */
  isAlive(): boolean {
    return !this.stopping && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** 优雅停止子进程并取消全部进行中的长轮询。 */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    clearTimeout(this.deadline);
    for (const controller of this.inFlight) controller.abort();
    this.inFlight.clear();
    await gracefulQuitHelper({
      child: this.child,
      port: this.port,
      token: this.token,
    });
  }

  private attachStreams(onUnexpectedExit: (code: number | null, signal: NodeJS.Signals | null) => void): void {
    if (this.child.stdout) {
      const rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
      rl.on('line', (line) => {
        if (this.stopping) return;
        if (line.startsWith('TENSUU_WINDOW:')) {
          try {
            const state = JSON.parse(line.slice('TENSUU_WINDOW:'.length));
            this.loaded = state.loaded === true;
            this.visible = state.visible === true && this.loaded;
            if (state.standby === true) {
              clearTimeout(this.deadline);
              this.logger.info?.('[tensuu-pet] 桌宠 helper 正在待命，等待单实例锁');
              return;
            }
            if (state.takingOver === true) {
              // 待命进程抢到锁后重新进入启动流程，必须恢复握手时限，避免建窗前卡死却不再被回收。
              this.loaded = false;
              this.visible = false;
              this.port = null;
              this.armTimeout(this.handshakeTimeoutMs, '通信握手', onUnexpectedExit);
              this.logger.info?.('[tensuu-pet] 桌宠 helper 开始接管，重新等待通信握手');
              return;
            }
            if (this.visible && this.port !== null) clearTimeout(this.deadline);
            this.logger.info?.(`[tensuu-pet] ${line}`);
          } catch {
            this.logger.warn?.('[tensuu-pet] 窗口状态消息无效');
          }
          return;
        }
        if (!line.startsWith(BRIDGE_PREFIX)) return;
        const payload = line.slice(BRIDGE_PREFIX.length);
        let msg: BridgeMessage;
        try {
          msg = JSON.parse(payload) as BridgeMessage;
        } catch {
          return;
        }
        if (msg.type === 'ready' && typeof msg.port === 'number' && Number.isFinite(msg.port)) {
          this.port = msg.port;
          clearTimeout(this.deadline);
          if (!this.visible) this.armTimeout(this.windowTimeoutMs, '窗口显示', onUnexpectedExit);
          this.logger.debug?.(`[tensuu-pet] electron helper bridge ready on 127.0.0.1:${msg.port}`);
          return;
        }
        if (msg.type === 'request' && typeof msg.id === 'number' && typeof msg.url === 'string') {
          void this.dispatchRequest(msg);
        }
      });
    }

    if (this.child.stderr) {
      const rlErr = createInterface({ input: this.child.stderr, crlfDelay: Infinity });
      rlErr.on('line', (line) => {
        if (line.trim()) this.logger.debug?.(`[tensuu-pet:helper] ${line}`);
      });
    }

    this.child.once('close', (code, signal) => {
      clearTimeout(this.deadline);
      for (const controller of this.inFlight) controller.abort();
      this.inFlight.clear();
      if (!this.stopping) {
        onUnexpectedExit(code, signal);
      }
    });

    this.child.once('error', (error) => {
      this.logger.warn?.(`[tensuu-pet] electron helper spawn error: ${error.message}`);
    });
  }

  private async dispatchRequest(msg: BridgeRequestMessage): Promise<void> {
    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      const result = await this.handleRoute(msg.url, msg.method || 'GET', msg.body, controller.signal);
      if (this.stopping || this.port === null) return;
      this.postResponse(msg.id, result);
    } catch (error) {
      if (this.stopping || this.port === null) return;
      const message = error instanceof Error ? error.message : String(error);
      this.postResponse(msg.id, {
        status: 500,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ ok: false, error: { code: 'bridge-error', message } }),
      });
    } finally {
      this.inFlight.delete(controller);
    }
  }

  private requestControl(
    action: HelperControlAction,
    port: number,
    signal?: AbortSignal,
  ): Promise<HelperControlResult> {
    const body = Buffer.from(JSON.stringify({ action }), 'utf8');
    return new Promise((resolve) => {
      let settled = false;
      let req: http.ClientRequest | null = null;
      const finish = (result: HelperControlResult): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = (): void => {
        req?.destroy();
        finish(controlFailure('control-aborted', '控制请求已取消'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/control',
          method: 'POST',
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-length': String(body.byteLength),
            'x-pet-token': this.token,
          },
          timeout: this.controlTimeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.byteLength;
            if (size <= MAX_CONTROL_RESPONSE_BYTES) chunks.push(chunk);
          });
          res.on('end', () => {
            if (size > MAX_CONTROL_RESPONSE_BYTES) {
              finish(controlFailure('helper-invalid-response', '桌宠控制响应过大'));
              return;
            }
            let payload: { ok?: unknown; error?: { code?: unknown; message?: unknown } } | null = null;
            try {
              const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              if (parsed && typeof parsed === 'object') {
                payload = parsed as { ok?: unknown; error?: { code?: unknown; message?: unknown } };
              }
            } catch {
              /* 非 JSON 响应统一归为拒绝 */
            }
            if (res.statusCode === 200 && payload?.ok === true) {
              const delivery = (payload as { delivery?: unknown }).delivery === 'dispatched' ? 'dispatched' : 'applied';
              finish({ ok: true, delivery });
              return;
            }
            const code = typeof payload?.error?.code === 'string' ? payload.error.code : 'helper-rejected';
            const message =
              typeof payload?.error?.message === 'string'
                ? payload.error.message
                : `桌宠控制失败 (HTTP ${res.statusCode ?? 0})`;
            finish(controlFailure(code, message));
          });
        },
      );
      req.on('error', (error) => finish(controlFailure('helper-unreachable', `桌宠通信桥不可用：${error.message}`)));
      req.on('timeout', () => {
        req.destroy();
        finish(controlFailure('helper-timeout', '桌宠控制请求超时'));
      });
      req.end(body);
    });
  }

  private postResponse(id: number, result: RouteResult, attempt = 0): void {
    if (this.port === null) return;
    const payload = JSON.stringify({
      id,
      status: result.status,
      contentType: result.contentType ?? 'application/json; charset=utf-8',
      ...(result.file ? { file: result.file } : { body: result.body ?? '' }),
    });
    const bodyBuffer = Buffer.from(payload, 'utf8');
    const port = this.port;
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/respond',
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(bodyBuffer.byteLength),
        'x-pet-token': this.token,
      },
      timeout: 5000,
    });
    const retryOrWarn = (reason: string) => {
      if (attempt === 0 && !this.stopping) {
        this.postResponse(id, result, 1);
        return;
      }
      this.logger.warn?.(
        `[tensuu-pet] bridge callback to 127.0.0.1:${port}/respond failed (${reason}); helper may fall back to direct host requests`,
      );
    };
    req.on('error', (error) => retryOrWarn(error.message));
    req.on('timeout', () => {
      req.destroy();
      retryOrWarn('timeout');
    });
    req.end(bodyBuffer);
  }
}
