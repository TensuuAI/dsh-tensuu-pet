import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionNotifyTag } from './notify.ts';

describe('sessionNotifyTag', () => {
  it('returns a short stable tag and differs across sessions', () => {
    const a = sessionNotifyTag('session-alpha');
    const b = sessionNotifyTag('session-beta');
    assert.equal(a, sessionNotifyTag('session-alpha'));
    assert.match(a, /^[0-9a-z]{1,7}$/);
    assert.notEqual(a, b);
  });
});
