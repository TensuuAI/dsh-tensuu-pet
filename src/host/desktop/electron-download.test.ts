import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { electronExecutable } from './electron.ts';

const run = promisify(execFile);
const entry = new URL('./electron-download.ts', import.meta.url).href;

async function prepare(env: NodeJS.ProcessEnv) {
  const { stdout } = await run(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `import { ensureElectron } from ${JSON.stringify(entry)}; console.log(await ensureElectron());`,
    ],
    { env, timeout: 240_000 },
  );
  return stdout.trim();
}

test('显式无效路径直接失败，不下载或复用默认运行时', async () => {
  await assert.rejects(
    prepare({ ...process.env, DSH_TENSUU_PET_ELECTRON: './missing' }),
    /指定的 Electron 可执行文件无效/,
  );
});

const root = process.env.TENSUU_ELECTRON_TEST_ROOT;
// 默认跳过：该用例会下载 Electron 压缩包，并拉起 3 个准备进程；需要可写目录与外网或本地镜像缓存。
test(
  '多进程并发修复不完整的旧版目录，保留原件并可离线复用',
  {
    skip: root ? false : '需要 TENSUU_ELECTRON_TEST_ROOT；会下载 Electron 并做三进程并发修复',
  },
  async () => {
    assert.ok(root);
    const home = await mkdtemp(join(root, '.electron-integration-'));
    const legacy = join(home, 'electron');
    await mkdir(legacy);
    const env = { ...process.env, DSH_HOME: home, DSH_TENSUU_PET_ELECTRON: '', DSH_PET_ELECTRON_PATH: '' };
    const outcomes = await Promise.allSettled([prepare(env), prepare(env), prepare(env)]);
    const directory = `electron-tensuu-45.5.0-${process.platform}-${process.arch}`;
    const expected = electronExecutable(join(home, directory));
    for (const result of outcomes) {
      if (result.status === 'rejected') throw result.reason;
      assert.equal(result.value, expected);
    }
    assert.ok((await stat(expected)).size > 0);
    assert.deepEqual(await readdir(legacy), []);
    assert.deepEqual((await readdir(home)).sort(), ['electron', directory]);
    assert.equal(await prepare({ ...env, DSH_PET_ELECTRON_MIRROR: 'http://127.0.0.1:1/' }), expected);
  },
);
