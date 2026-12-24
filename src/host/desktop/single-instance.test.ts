import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { createSingleInstance } = require('../../../runtime/electron-helper/platform/single-instance.js') as {
  createSingleInstance: (options: { lockDir: string; pid?: number }) => {
    tryAcquire: () => 'primary' | 'standby';
    release: () => void;
  };
};

describe('desktop single instance lock', () => {
  it('lets the first helper become primary and keeps the second on standby', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tensuu-pet-lock-'));
    const first = createSingleInstance({ lockDir: dir, pid: process.pid });
    const second = createSingleInstance({ lockDir: dir, pid: process.pid + 1 });
    try {
      assert.equal(first.tryAcquire(), 'primary');
      assert.equal(second.tryAcquire(), 'standby');
      first.release();
      assert.equal(second.tryAcquire(), 'primary');
    } finally {
      first.release();
      second.release();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
