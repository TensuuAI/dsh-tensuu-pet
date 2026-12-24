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

/** 桌宠子进程启动参数。 */
export interface HelperChildOptions {
  readonly electronBin: string;
  readonly helperDir: string;
  readonly logger: HostLogger;
  readonly handleRoute: (url: string, method: string, body?: string, signal?: AbortSignal) => Promise<RouteResult>;
  readonly onUnexpectedExit: (code: number | null, signal: NodeJS.Signals | null) => void;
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
  declare private readonly child: ChildProcess;
  declare private readonly token: string;
  declare private readonly logger: HostLogger;
  declare private readonly handleRoute: HelperChildOptions['handleRoute'];
  declare private readonly inFlight: Set<AbortController>;
  declare private port: number | null;
  declare private stopping: boolean;

  constructor(options: HelperChildOptions) {
    this.token = randomBytes(16).toString('hex');
    this.logger = options.logger;
    this.handleRoute = options.handleRoute;
    this.inFlight = new Set();
    this.port = null;
    this.stopping = false;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DSH_TENSUU_PET_BRIDGE_TOKEN: this.token,
      DSH_TENSUU_PET_HOST_PID: String(process.pid),
    };
    // 必须移除 ELECTRON_RUN_AS_NODE，否则 Electron 会退化成普通 Node 进程而无法创建窗口
    delete env.ELECTRON_RUN_AS_NODE;

    this.child = spawn(options.electronBin, [join(options.helperDir, 'main.js')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: false,
    });

    this.attachStreams(options.onUnexpectedExit);
  }

  /** 判断子进程是否仍在存活。 */
  isAlive(): boolean {
    return !this.stopping && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** 优雅停止子进程并取消全部进行中的长轮询。 */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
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

    this.child.once('exit', (code, signal) => {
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

  private postResponse(id: number, result: RouteResult): void {
    if (this.port === null) return;
    const payload = JSON.stringify({
      id,
      status: result.status,
      contentType: result.contentType ?? 'application/json; charset=utf-8',
      ...(result.file ? { file: result.file } : { body: result.body ?? '' }),
    });
    const bodyBuffer = Buffer.from(payload, 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port: this.port,
      path: '/respond',
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(bodyBuffer.byteLength),
        'x-pet-token': this.token,
      },
      timeout: 5000,
    });
    req.on('error', () => {
      /* helper 退出瞬间可忽略 */
    });
    req.on('timeout', () => req.destroy());
    req.end(bodyBuffer);
  }
}
