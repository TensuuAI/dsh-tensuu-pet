import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export function electronLandingDir(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  if (!isAbsolute(home)) throw new Error('DSH_HOME 必须为绝对路径');
  return join(home, 'electron');
}

export function electronExecutable(directory: string): string {
  if (process.platform === 'darwin') return join(directory, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return join(directory, process.platform === 'win32' ? 'electron.exe' : 'electron');
}

export function isElectronFile(path: string): boolean {
  const file = statSync(path, { throwIfNoEntry: false });
  return Boolean(file?.isFile() && file.size > 0);
}

export function resolveElectronBinary(_packageRoot?: string): string | null {
  const explicit = process.env.DSH_TENSUU_PET_ELECTRON?.trim() || process.env.DSH_PET_ELECTRON_PATH?.trim();
  if (explicit) {
    if (!isAbsolute(explicit) || !isElectronFile(explicit)) {
      throw new Error(`指定的 Electron 可执行文件无效：${explicit}`);
    }
    return explicit;
  }
  const binary = electronExecutable(electronLandingDir());
  return isElectronFile(binary) ? binary : null;
}
