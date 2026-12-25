import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RootWorkflowStore } from './root-workflow-store.ts';

describe('RootWorkflowStore watchdog', () => {
  it('expires stale running roots that are no longer live', () => {
    let now = 1_000;
    const store = new RootWorkflowStore({ nowMs: () => now, settleMs: 10_000 });
    store.markRunning('stale', '旧会话', 'working', '旧任务');
    store.openTurn('busy', 'child', '仍在跑');
    store.markRunning('fresh', '刚更新', 'thinking', null);

    now = 1_000 + 5_000;
    store.touch('fresh');
    const expired = store.expireStale(now, 4_000);
    assert.deepEqual(expired, ['stale']);
    assert.equal(store.isRootLive('busy'), true);
    assert.equal(store.snapshot().sessionId, 'busy');
  });
});
