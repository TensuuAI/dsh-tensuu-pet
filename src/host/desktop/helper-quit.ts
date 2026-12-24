/**
 * 优雅退出桌宠 Electron 子进程：先发带令牌的本地 `/quit`，超时再逐级发送信号。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/helper-quit
 */
import type { ChildProcess } from 'node:child_process';
import http from 'node:http';

/** 优雅关闭参数。 */
export interface GracefulQuitOptions {
  readonly child: ChildProcess;
  readonly port: number | null;
  readonly token: string;
  readonly httpTimeoutMs?: number;
  readonly termWaitMs?: number;
}

function sendQuitHttp(port: number, token: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/quit',
        method: 'POST',
        headers: { 'x-pet-token': token, 'content-length': '0' },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        res.once('end', resolve);
      },
    );
    req.on('error', () => resolve());
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
    req.end();
  });
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', onExit);
  });
}

/** 按 `/quit` → `SIGTERM` → `SIGKILL` 顺序关闭子进程，确保宿主卸载后不留孤儿窗口。 */
export async function gracefulQuitHelper(options: GracefulQuitOptions): Promise<void> {
  const { child, port, token } = options;
  const httpTimeoutMs = options.httpTimeoutMs ?? 900;
  const termWaitMs = options.termWaitMs ?? 1200;

  if (child.exitCode !== null || child.signalCode !== null) return;

  if (port !== null) {
    await sendQuitHttp(port, token, httpTimeoutMs);
    if (await waitForExit(child, 600)) return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    /* 进程可能已退出 */
  }
  if (await waitForExit(child, termWaitMs)) return;

  try {
    child.kill('SIGKILL');
  } catch {
    /* 忽略 */
  }
}
