/**
 * 探测可用于启动桌宠子进程的 Electron 可执行文件路径。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/electron
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** 查找可用的 Electron 二进制路径；无法找到时返回 null（例如无头 CLI / CI 环境）。 */
export function resolveElectronBinary(packageRoot?: string): string | null {
  const fromEnv = process.env.DSH_TENSUU_PET_ELECTRON?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  // DSH Desktop 本身运行在 Electron 主进程中，可直接复用其可执行文件（需清除 ELECTRON_RUN_AS_NODE）
  if (typeof process.versions.electron === 'string' && process.versions.electron.length > 0) {
    return process.execPath;
  }

  // 回退查找环境变量或包目录下的独立 electron 可执行文件
  const binName = process.platform === 'win32' ? 'electron.cmd' : 'electron';
  const candidates: string[] = [];
  if (packageRoot) {
    candidates.push(join(packageRoot, 'node_modules', '.bin', binName));
    candidates.push(join(packageRoot, 'runtime', 'electron-helper', 'node_modules', '.bin', binName));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
