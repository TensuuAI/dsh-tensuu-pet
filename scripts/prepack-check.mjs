/**
 * 发布前包清单与构建产物自检脚本。
 *
 * 确认 `lib/`、`locale/`、`cordis.patch.yml`、`runtime/electron-helper/` 与 `assets/webm/` 完整就绪，
 * 且 `package.json` 满足 DSH 0.3.x 插件规范。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const errors = [];

const requiredFiles = [
  'lib/index.js',
  'lib/types/index.d.ts',
  'lib/client.js',
  'cordis.patch.yml',
  'locale/zh.json',
  'locale/en.json',
  'runtime/electron-helper/main.js',
  'runtime/electron-helper/preload.js',
  'runtime/electron-helper/renderer/index.html',
  'assets/logo.png',
  'assets/sound/click-duck.wav',
];

for (const rel of requiredFiles) {
  if (!existsSync(join(root, rel))) {
    errors.push(`Missing required package file: ${rel}`);
  }
}

const webmDir = join(root, 'assets', 'webm');
const webmCount = existsSync(webmDir) ? readdirSync(webmDir).filter((f) => f.endsWith('.webm')).length : 0;
if (webmCount < 115) {
  errors.push(`Expected full webm animation catalog (115), found ${webmCount}`);
}

if (!pkg.engines?.dsh) errors.push('package.json missing engines.dsh');
if (!pkg.dsh?.bundle?.patch) errors.push('package.json missing dsh.bundle.patch');
if (!Array.isArray(pkg.files) || !pkg.files.includes('lib/index.js')) {
  errors.push('package.json files whitelist must include lib/index.js');
}

if (errors.length > 0) {
  for (const err of errors) process.stderr.write(`[prepack-check] FAIL: ${err}\n`);
  process.exit(1);
}

process.stdout.write(`[prepack-check] OK (${webmCount} webm animations, all required build outputs present)\n`);
