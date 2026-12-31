/**
 * 发布前包清单与构建产物自检脚本。
 *
 * 确认 `lib/`、`locale/`、`cordis.patch.yml`、`runtime/electron-helper/` 与 `assets/webm/` 完整就绪，
 * 且 `package.json` 满足 DSH 0.3.x 插件规范。
 */
import { createHash } from 'node:crypto';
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

const footIndexDir = join(root, 'assets', 'foot-index');
if (!existsSync(footIndexDir)) {
  errors.push('Missing required directory: assets/foot-index');
} else {
  const indexFiles = readdirSync(footIndexDir).filter((f) => f.endsWith('.json'));
  if (indexFiles.length === 0) errors.push('assets/foot-index has no index files');
  if (!pkg.files?.includes('assets/foot-index'))
    errors.push('package.json files whitelist must include assets/foot-index');
  for (const file of indexFiles) {
    const rel = `assets/foot-index/${file}`;
    let index;
    try {
      index = JSON.parse(readFileSync(join(root, rel), 'utf8'));
    } catch (error) {
      errors.push(`${rel}: invalid JSON (${error.message})`);
      continue;
    }
    const assetName = file.slice(0, -'.json'.length);
    if (index?.version !== 1) errors.push(`${rel}: version must be 1`);
    if (index?.asset !== assetName) errors.push(`${rel}: asset field must equal ${assetName}`);
    if (!Array.isArray(index?.frames) || index.frames.length === 0) errors.push(`${rel}: frames missing`);
    if (index?.source?.file !== `${assetName}.webm`) errors.push(`${rel}: source.file mismatch`);
    const webmPath = join(root, 'assets', 'webm', `${assetName}.webm`);
    if (!existsSync(webmPath)) {
      errors.push(`${rel}: source webm missing`);
      continue;
    }
    const bytes = readFileSync(webmPath);
    if (Number(index?.source?.bytes) !== bytes.length) errors.push(`${rel}: source.bytes mismatch`);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (String(index?.source?.sha256 || '').toLowerCase() !== digest) errors.push(`${rel}: source.sha256 mismatch`);
  }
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
