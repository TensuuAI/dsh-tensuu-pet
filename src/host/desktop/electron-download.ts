import { once } from 'node:events';
import { existsSync, statSync, type Stats } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { electronExecutable, electronLandingDir, resolveElectronBinary } from './electron.ts';

const version = '45.5.0';
// 来自 electron@45.5.0 的 checksums.json，离线缓存和镜像使用相同的信任来源。
const hashes: Record<string, string> = {
  'darwin-arm64': '00d345b061064de7e6e2c02bec7ffa1adb7ef488fe4b673bd8ad3e059a182245',
  'darwin-x64': '9ce4b0e25ce95e743b2d8f04ebfbfd76027060ff8b47829de22334fbdbdd4cc4',
  'linux-arm64': 'f2bd21b4167dbf0d27968347127afa6703161fdb513b1f3c61da5de9289cac0a',
  'linux-x64': '36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142',
  'win32-arm64': '5b00f9a9fb4dff9ce448b7ff33eae14af9318b3207f7a66170254cd541becd48',
  'win32-x64': '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd',
};

let pending: Promise<string> | undefined;

// Electron 补丁版 fs 会把 .asar 路径虚拟化为归档目录，default_app.asar 须经 original-fs 物理校验。
let statPhysical: (path: string, options?: { throwIfNoEntry?: boolean }) => Stats | undefined = (path, options) =>
  statSync(path, options);
if (process.versions.electron) {
  try {
    const originalFs = createRequire(import.meta.url)('original-fs') as typeof import('node:fs');
    statPhysical = (path) => originalFs.statSync(path, { throwIfNoEntry: false });
  } catch {
    /* 无 original-fs 的宿主保留原判断，仅影响 .asar 校验 */
  }
}

function isPhysicalFile(path: string): boolean {
  const file = statPhysical(path, { throwIfNoEntry: false });
  return Boolean(file?.isFile() && file.size > 0);
}

export function ensureElectron(): Promise<string> {
  return (pending ??= prepare().finally(() => {
    pending = undefined;
  }));
}

async function usable(directory: string, exact: boolean): Promise<boolean> {
  const binary = electronExecutable(directory);
  const resources =
    process.platform === 'darwin'
      ? join(directory, 'Electron.app', 'Contents', 'Resources')
      : join(directory, 'resources');
  if (!isPhysicalFile(binary) || !isPhysicalFile(join(resources, 'default_app.asar'))) return false;
  if (process.platform !== 'darwin' && !isPhysicalFile(join(directory, 'icudtl.dat'))) return false;
  const installed = await readFile(join(directory, 'version'), 'utf8').catch(() => '');
  return exact ? installed.trim() === version : /^\d+\.\d+\.\d+$/.test(installed.trim());
}

async function acquireLock() {
  // 不同 DSH_HOME 仍可能共用下载缓存；只在准备阶段占用本机独占端口。
  const deadline = performance.now() + 180_000;
  for (;;) {
    const lock = createServer((socket) => socket.destroy());
    try {
      lock.listen({ host: '127.0.0.1', port: 41753, exclusive: true });
      await once(lock, 'listening');
      return lock;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      if (performance.now() >= deadline) throw new Error('等待 Electron 安装锁超时（127.0.0.1:41753）');
      await delay(250);
    }
  }
}

async function prepare(): Promise<string> {
  const selected = resolveElectronBinary();
  if (selected && (process.env.DSH_TENSUU_PET_ELECTRON?.trim() || process.env.DSH_PET_ELECTRON_PATH?.trim())) {
    return selected;
  }
  const legacy = electronLandingDir();
  const repaired = `${legacy}-tensuu-${version}-${process.platform}-${process.arch}`;
  async function installed() {
    if (await usable(legacy, false)) return electronExecutable(legacy);
    if (await usable(repaired, true)) return electronExecutable(repaired);
    return null;
  }
  const existing = await installed();
  if (existing) return existing;
  const lock = await acquireLock();
  try {
    const ready = await installed();
    if (ready) return ready;
    const target = existsSync(legacy) ? repaired : legacy;
    if (existsSync(target)) throw new Error(`Electron 修复目录不完整，请检查：${target}`);
    return await install(target);
  } finally {
    lock.close();
  }
}

async function install(target: string): Promise<string> {
  const platform = `${process.platform}-${process.arch}`;
  const digest = hashes[platform];
  if (!digest) throw new Error(`未提供 Electron ${version} 的校验值：${platform}`);
  const parent = dirname(target);
  await mkdir(parent, { recursive: true });
  const { downloadArtifact } = await import('@electron/get');
  const { default: extract } = await import('@electron-internal/extract-zip');
  const mirror = process.env.DSH_PET_ELECTRON_MIRROR?.trim() || 'https://npmmirror.com/mirrors/electron/';
  const archive = await downloadArtifact({
    artifactName: 'electron',
    version,
    arch: process.arch,
    mirrorOptions: { mirror: mirror.endsWith('/') ? mirror : `${mirror}/` },
    checksums: { [`electron-v${version}-${platform}.zip`]: digest },
    unsafelyDisableChecksums: false,
  });
  const staging = await mkdtemp(join(parent, '.electron-stage-'));
  await extract(archive, { dir: staging });
  if (!(await usable(staging, true))) throw new Error(`Electron 解压后资源或版本异常：${staging}`);
  await rename(staging, target);
  return electronExecutable(target);
}
