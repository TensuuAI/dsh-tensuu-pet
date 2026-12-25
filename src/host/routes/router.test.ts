import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CORE_ANIMATIONS, ROUTE_PREFIX } from '../../shared/constants.ts';
import { ConfigStore } from '../config-store.ts';
import type { HostLogger } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { StateHub } from '../state-hub.ts';
import { createRouteHandler } from './router.ts';

const noopLogger: HostLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

const tempDirs: string[] = [];

function makeRouter() {
  const dir = mkdtempSync(join(tmpdir(), 'tensuu-pet-router-'));
  tempDirs.push(dir);
  const configStore = new ConfigStore(join(dir, 'config.json'), noopLogger);
  const stateHub = new StateHub(configStore.get());
  const queue = new InteractionQueue((items) => stateHub.publishPendingQueue(items));
  let revealCount = 0;
  const handle = createRouteHandler({
    configStore,
    stateHub,
    queue,
    onRevealHost: () => {
      revealCount += 1;
    },
  });
  return { handle, stateHub, queue, getRevealCount: () => revealCount };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('createRouteHandler', () => {
  it('lists all 115 webm animations and resolves assets safely while blocking traversal', async () => {
    const { handle } = makeRouter();
    const animRes = await handle(`${ROUTE_PREFIX}/animations`, 'GET');
    assert.equal(animRes.status, 200);
    const parsed = JSON.parse(animRes.body ?? '{}') as { all: string[] };
    assert.equal(parsed.all.length, 115);
    assert.ok(parsed.all.includes(CORE_ANIMATIONS.idle));

    const okAsset = await handle(`${ROUTE_PREFIX}/assets/webm/${encodeURIComponent(CORE_ANIMATIONS.idle)}.webm`, 'GET');
    assert.equal(okAsset.status, 200);
    assert.ok(okAsset.file?.endsWith('.webm'));

    const traversal = await handle(`${ROUTE_PREFIX}/assets/webm/..%2F..%2Fpackage.json`, 'GET');
    assert.equal(traversal.status, 404);
  });

  it('supports config update, focus-session signal, and long-polling /state', async () => {
    const { handle, stateHub, getRevealCount } = makeRouter();
    const initial = stateHub.snapshot();
    const longPoll = handle(`${ROUTE_PREFIX}/state?since=${initial.counter}&timeout=3000`, 'GET');

    const putRes = await handle(`${ROUTE_PREFIX}/config`, 'PUT', JSON.stringify({ autoExpandCard: true }));
    assert.equal(putRes.status, 200);

    const waited = await longPoll;
    assert.equal(waited.status, 200);
    const nextState = JSON.parse(waited.body ?? '{}') as {
      counter: number;
      sections: { config: { data: { autoExpandCard: boolean } } };
    };
    assert.ok(nextState.counter > initial.counter);
    assert.equal(nextState.sections.config.data.autoExpandCard, true);

    const seeded = await handle(
      `${ROUTE_PREFIX}/config`,
      'PUT',
      JSON.stringify({ sizePx: 440, clickSoundEnabled: false, idleRandomAnimations: false, badgeAlign: 'left' }),
    );
    assert.equal(seeded.status, 200);
    const patched = await handle(`${ROUTE_PREFIX}/config`, 'PUT', JSON.stringify({ autoExpandCard: false }));
    assert.equal(patched.status, 200);
    const afterPatch = JSON.parse(patched.body ?? '{}') as {
      ok: boolean;
      config: {
        autoExpandCard: boolean;
        sizePx: number;
        clickSoundEnabled: boolean;
        idleRandomAnimations: boolean;
        badgeAlign: string;
      };
    };
    assert.equal(afterPatch.ok, true);
    assert.equal(afterPatch.config.autoExpandCard, false);
    assert.equal(afterPatch.config.sizePx, 440);
    assert.equal(afterPatch.config.clickSoundEnabled, false);
    assert.equal(afterPatch.config.idleRandomAnimations, false);
    assert.equal(afterPatch.config.badgeAlign, 'left');
    const liveAlign = await handle(`${ROUTE_PREFIX}/config`, 'PUT', JSON.stringify({ badgeAlign: 'center' }));
    assert.equal(liveAlign.status, 200);
    assert.equal(stateHub.snapshot().sections.config.data.badgeAlign, 'center');
    const badAlign = await handle(`${ROUTE_PREFIX}/config`, 'PUT', JSON.stringify({ badgeAlign: 'top' }));
    assert.equal(badAlign.status, 400);

    const focusRes = await handle(`${ROUTE_PREFIX}/focus-session`, 'POST', JSON.stringify({ sessionId: 'sess-42' }));
    assert.equal(focusRes.status, 200);
    assert.equal(getRevealCount(), 1);
    assert.equal(stateHub.snapshot().sections.focusSession.data?.sessionId, 'sess-42');

    const marked: string[] = [];
    const active: Array<string | null> = [];
    const markDir = mkdtempSync(join(tmpdir(), 'tensuu-pet-router-mark-'));
    tempDirs.push(markDir);
    const handleMarked = createRouteHandler({
      configStore: new ConfigStore(join(markDir, 'config.json'), noopLogger),
      stateHub,
      queue: new InteractionQueue(() => undefined),
      onRevealHost: () => undefined,
      onMarkRead: (sessionId) => marked.push(sessionId),
      onActiveSession: (sessionId) => active.push(sessionId),
    });
    const markRes = await handleMarked(`${ROUTE_PREFIX}/mark-read`, 'POST', JSON.stringify({ sessionId: 'sess-42' }));
    assert.equal(markRes.status, 200);
    assert.deepEqual(marked, ['sess-42']);
    const activeRes = await handleMarked(
      `${ROUTE_PREFIX}/active-session`,
      'POST',
      JSON.stringify({ sessionId: 'root-1' }),
    );
    assert.equal(activeRes.status, 200);
    assert.deepEqual(active, ['root-1']);
  });

  it('handles approval decision route end-to-end', async () => {
    const { handle, queue } = makeRouter();
    let decided = '';
    queue.enqueueApproval({
      id: 'apr_test',
      sessionId: 's1',
      sessionTitle: '测试会话',
      toolName: 'bash',
      reason: '运行单测',
      onSubmit: (decision) => {
        decided = decision;
        return { ok: true, id: 'apr_test' };
      },
    });

    const res = await handle(
      `${ROUTE_PREFIX}/interactions/apr_test/approve`,
      'POST',
      JSON.stringify({ decision: 'allowed-once' }),
    );
    assert.equal(res.status, 200);
    assert.equal(decided, 'allowed-once');
    assert.equal(queue.list().length, 0);
  });
});
