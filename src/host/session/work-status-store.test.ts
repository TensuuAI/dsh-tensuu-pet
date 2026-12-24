import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WorkStatusStore } from './work-status-store.ts';

describe('WorkStatusStore watchdog', () => {
  it('expires stale non-terminal sessions and keeps protected ones', () => {
    let now = 1_000;
    const store = new WorkStatusStore(() => now);
    store.setState('stale', 'working', 1, '旧会话');
    store.setState('busy', 'working', 2, '仍在跑');
    store.setState('fresh', 'thinking', 3, '刚更新');

    now = 1_000 + 5_000;
    store.touch('fresh');
    const expired = store.expireStale(now, 4_000, (sessionId) => sessionId === 'busy');
    assert.deepEqual(expired, ['stale']);
    assert.equal(store.has('stale'), false);
    assert.equal(store.has('busy'), true);
    assert.equal(store.has('fresh'), true);
    assert.equal(store.snapshot().sessionId, 'busy');
  });
});
