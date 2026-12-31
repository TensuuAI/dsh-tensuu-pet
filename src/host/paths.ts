/**
 * 包根、用户数据目录与静态素材路径解析（含路径穿越前缀校验）。
 * @module @tensuuai/dsh-tensuu-pet/host/paths
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR_NAME } from '../shared/constants.ts';

/** 从当前模块位置向上定位包含 package.json 的插件包根目录。 */
function locatePackageRoot(): string {
  let cursor = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(cursor, 'package.json'))) return cursor;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** 插件包绝对根目录（源码运行与 lib/ 打包产物共用同一锚点）。 */
export const PACKAGE_ROOT = locatePackageRoot();

/** 返回 DSH 主目录（$DSH_HOME 优先，否则 ~/.dsh）。 */
export function dshHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.USERPROFILE || env.HOME || '';
  return env.DSH_HOME || join(home, '.dsh');
}

/** 返回本插件在 DSH 主目录下的配置与运行数据目录。 */
export function pluginDataDir(home = dshHomeDir()): string {
  return join(home, DATA_DIR_NAME);
}

/** 返回用户层配置文件绝对路径。 */
export function userConfigPath(home = dshHomeDir()): string {
  return join(pluginDataDir(home), 'config.json');
}

/** 返回包内 assets 目录绝对路径。 */
export function packageAssetsDir(root = PACKAGE_ROOT): string {
  return join(root, 'assets');
}

/** 返回包内 Electron Helper 运行时目录绝对路径。 */
export function helperRuntimeDir(root = PACKAGE_ROOT): string {
  return join(root, 'runtime', 'electron-helper');
}

/** 允许通过路由访问的静态素材子目录白名单。 */
export type AssetBucket = 'webm' | 'pic' | 'sound' | 'root' | 'foot-index';

/**
 * 在白名单素材子目录下解析绝对路径，并严格阻断路径穿越。
 *
 * @param bucket - 素材分类目录。
 * @param fileName - 单个文件名（禁止包含路径分隔符或 ..）。
 * @param root - 包根目录，测试可注入临时目录。
 * @returns 合法且存在的文件绝对路径；非法或不存在返回 null。
 */
export function resolveAssetPath(bucket: AssetBucket, fileName: string, root = PACKAGE_ROOT): string | null {
  if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('\0')) return null;
  if (fileName === '.' || fileName === '..') return null;
  const baseDir = bucket === 'root' ? packageAssetsDir(root) : join(packageAssetsDir(root), bucket);
  const resolvedBase = resolve(baseDir);
  const target = resolve(resolvedBase, fileName);
  if (target !== resolvedBase && !target.startsWith(`${resolvedBase}${sep}`)) return null;
  return existsSync(target) ? target : null;
}

/** 列出包内全部可用 `.webm` 动画名（不含扩展名，已排序）。 */
export function listWebmAnimations(root = PACKAGE_ROOT): readonly string[] {
  const webmDir = join(packageAssetsDir(root), 'webm');
  if (!existsSync(webmDir)) return [];
  return readdirSync(webmDir)
    .filter((name) => name.endsWith('.webm'))
    .map((name) => name.slice(0, -'.webm'.length))
    .sort((left, right) => left.localeCompare(right, 'zh-CN'));
}
