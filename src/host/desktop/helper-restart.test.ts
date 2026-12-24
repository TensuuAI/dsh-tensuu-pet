import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HelperRestartPolicy } from './helper-restart.ts';

describe('HelperRestartPolicy', () => {
  it('allows up to maxRestarts inside window and blocks further crashes until window slides', () => {
    let now = 1_000;
    const policy = new HelperRestartPolicy({
      maxRestarts: 3,
      windowMs: 10_000,
      delayMs: 2_000,
      nowMs: () => now,
    });

    assert.equal(policy.recordCrash(), 2_000);
    now += 1_000;
    assert.equal(policy.recordCrash(), 2_000);
    now += 1_000;
    assert.equal(policy.recordCrash(), 2_000);
    now += 1_000;
    assert.equal(policy.recordCrash(), null);

    now += 11_000;
    assert.equal(policy.recordCrash(), 2_000);
  });
});
