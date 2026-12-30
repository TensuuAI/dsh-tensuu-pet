/**
 * 宿主侧栏投影存储与路由集成测试：使用真实 StateHub、ConfigStore、InteractionQueue 与路由处理器，
 * 覆盖原子替换、旧帧隔离、同刻来源确定的单向优先、未来时间偏差拒收、基线未就绪、
 * 认证 web 通道门控与宿主能力探测。
 * @module @tensuuai/dsh-tensuu-pet/host/session/sidebar-alignment.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ROUTE_PREFIX } from '../../shared/constants.ts';
import {
  initialSidebarAlignmentSnapshot,
  isSidebarAlignmentFresh,
  SIDEBAR_ALIGNMENT_STALE_MS,
  SIDEBAR_START_SKEW_MS,
  SIDEBAR_TITLE_MAX_LENGTH,
  type SidebarAlignmentFrame,
} from '../../shared/sidebar-alignment.ts';
import { ConfigStore } from '../config-store.ts';
import type { HostLogger } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { StateHub } from '../state-hub.ts';
import { createRouteHandler } from '../routes/router.ts';
import { SidebarAlignmentStore, strictAlignmentCapable } from './sidebar-alignment.ts';

const noopLogger: HostLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

const tempDirs: string[] = [];
const AUTHENTICATED_WEB = { channel: 'web', authenticated: true } as const;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function frame(overrides: Partial<SidebarAlignmentFrame> = {}): SidebarAlignmentFrame {
  return {
    ready: true,
    surface: 'web-client',
    instanceId: 'instance-a',
    startedAtMs: 1000,
    seq: 1,
    sessions: [
      { sessionId: 's-running', title: '运行中', bucket: 'running', runningSubagentCount: 1 },
      { sessionId: 's-unread', title: '未读', bucket: 'completed_unread', runningSubagentCount: 0 },
    ],
    ...overrides,
  };
}

function makeRouter() {
  const dir = mkdtempSync(join(tmpdir(), 'tensuu-pet-sidebar-'));
  tempDirs.push(dir);
  const configStore = new ConfigStore(join(dir, 'config.json'), noopLogger);
  const stateHub = new StateHub(configStore.get());
  const queue = new InteractionQueue((items) => stateHub.publishPendingQueue(items));
  const alignment = new SidebarAlignmentStore();
  const handleRoute = createRouteHandler({
    configStore,
    stateHub,
    queue,
    onRevealHost: () => undefined,
    onSidebarProjection: (received) => {
      const outcome = alignment.apply(received, Date.now());
      if (outcome.accepted) stateHub.publishSidebarAlignment(outcome.snapshot);
      return outcome;
    },
  });
  const post = (body: unknown, headers?: { readonly channel?: 'web' | 'bridge'; readonly authenticated?: boolean }) =>
    handleRoute(`${ROUTE_PREFIX}/sidebar-projection`, 'POST', JSON.stringify(body), undefined, headers);
  return { handleRoute, stateHub, alignment, post };
}

describe('SidebarAlignmentStore', () => {
  it('replaces atomically and derives counts from the complete session list', () => {
    const store = new SidebarAlignmentStore();
    const first = store.apply(
      frame({
        sessions: [
          { sessionId: 'a', title: 'A', bucket: 'waiting', runningSubagentCount: 0 },
          { sessionId: 'b', title: 'B', bucket: 'waiting', runningSubagentCount: 0 },
        ],
      }),
      100,
    );
    assert.equal(first.accepted, true);
    assert.deepEqual(first.snapshot?.counts, { waiting: 2, running: 0, errorUnread: 0, completedUnread: 0 });
    assert.equal(first.snapshot?.generation, 1);

    const second = store.apply(frame({ seq: 2, sessions: [frame().sessions[1]!] }), 200);
    assert.equal(second.accepted, true);
    assert.equal(second.snapshot?.sessions.length, 1);
    assert.equal(second.snapshot?.sessions[0]?.sessionId, 's-unread');
    assert.deepEqual(second.snapshot?.counts, { waiting: 0, running: 0, errorUnread: 0, completedUnread: 1 });
    assert.equal(second.snapshot?.generation, 1);
    assert.equal(store.hasSource(), true);
  });

  it('rejects stale frames from the same page instance', () => {
    const store = new SidebarAlignmentStore();
    store.apply(frame({ seq: 5 }), 100);
    const stale = store.apply(frame({ seq: 5, sessions: [] }), 150);
    assert.equal(stale.accepted, false);
    assert.equal(stale.snapshot?.sessions.length, 2);
    const replay = store.apply(frame({ seq: 4, sessions: [] }), 160);
    assert.equal(replay.accepted, false);
    assert.equal(store.apply(frame({ seq: 6, sessions: [] }), 170).accepted, true);
  });

  it('lets a newer page instance take over and rejects older instance frames afterwards', () => {
    const store = new SidebarAlignmentStore();
    store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 9 }), 10_000);
    const replacement = store.apply(
      frame({ instanceId: 'b', startedAtMs: 2000, seq: 1, sessions: [frame().sessions[0]!] }),
      10_100,
    );
    assert.equal(replacement.accepted, true);
    assert.equal(replacement.snapshot?.generation, 2);
    assert.deepEqual(replacement.snapshot?.counts, { waiting: 0, running: 1, errorUnread: 0, completedUnread: 0 });
    const late = store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 10, sessions: [] }), 10_150);
    assert.equal(late.accepted, false);
    assert.equal(late.snapshot?.sessions[0]?.sessionId, 's-running');
  });

  it('hands over to an earlier instance only after the current source exceeds the heartbeat window', () => {
    const store = new SidebarAlignmentStore();
    const now = 100_000;
    store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 1 }), now);
    const b = store.apply(
      frame({ instanceId: 'b', startedAtMs: 2000, seq: 1, sessions: [frame().sessions[0]!] }),
      now + 100,
    );
    assert.equal(b.accepted, true);
    assert.equal(b.snapshot?.generation, 2);
    const atBoundary = store.apply(
      frame({ instanceId: 'a', startedAtMs: 1000, seq: 2, sessions: [] }),
      now + 100 + SIDEBAR_ALIGNMENT_STALE_MS,
    );
    assert.equal(atBoundary.accepted, false, '存活窗口边界内较早实例不能接管');
    const takeover = store.apply(
      frame({ instanceId: 'a', startedAtMs: 1000, seq: 3, sessions: [frame().sessions[1]!] }),
      now + 100 + SIDEBAR_ALIGNMENT_STALE_MS + 1,
    );
    assert.equal(takeover.accepted, true, '当前来源过期后较早实例接管');
    assert.equal(takeover.snapshot?.generation, 3);
    assert.deepEqual(takeover.snapshot?.counts, { waiting: 0, running: 0, errorUnread: 0, completedUnread: 1 });
  });

  it('keeps the same-instance monotonic seq rule while the current source is stale', () => {
    const store = new SidebarAlignmentStore();
    const now = 50_000;
    store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 1 }), now);
    store.apply(frame({ instanceId: 'b', startedAtMs: 2000, seq: 1, sessions: [frame().sessions[0]!] }), now + 100);
    store.apply(frame({ instanceId: 'b', startedAtMs: 2000, seq: 2 }), now + 200);
    const staleAt = now + 200 + SIDEBAR_ALIGNMENT_STALE_MS + 1;
    const replay = store.apply(frame({ instanceId: 'b', startedAtMs: 2000, seq: 2 }), staleAt);
    assert.equal(replay.accepted, false, '过期状态下同实例重复/回退 seq 仍拒绝');
    const rollback = store.apply(frame({ instanceId: 'b', startedAtMs: 2000, seq: 1 }), staleAt);
    assert.equal(rollback.accepted, false, '过期状态下同实例 seq 回退仍拒绝');
    const heartbeat = store.apply(frame({ instanceId: 'b', startedAtMs: 2000, seq: 3 }), staleAt);
    assert.equal(heartbeat.accepted, true, '过期来源自身单调新帧仍可恢复');
    const takeover = store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 2 }), staleAt);
    assert.equal(takeover.accepted, false, 'B 恢复心跳后 A 不再接管');
  });

  it('treats a not-ready frame as liveness so takeover waits from the arrival instant', () => {
    const store = new SidebarAlignmentStore();
    const now = 10_000;
    store.apply(frame({ instanceId: 'a', startedAtMs: 1000, seq: 1 }), now);
    const bNotReady = store.apply(
      frame({ instanceId: 'b', startedAtMs: 2000, seq: 1, ready: false, sessions: [] }),
      now + 100,
    );
    assert.equal(bNotReady.accepted, true);
    assert.equal(bNotReady.snapshot?.ready, false);
    const atBoundary = store.apply(
      frame({ instanceId: 'a', startedAtMs: 1000, seq: 2 }),
      now + 100 + SIDEBAR_ALIGNMENT_STALE_MS,
    );
    assert.equal(atBoundary.accepted, false, '存活窗口按未就绪帧的收到时刻起算');
    const afterBoundary = store.apply(
      frame({ instanceId: 'a', startedAtMs: 1000, seq: 3 }),
      now + 100 + SIDEBAR_ALIGNMENT_STALE_MS + 1,
    );
    assert.equal(afterBoundary.accepted, true, '窗口后接管；ready=false 不作为存活判据');
  });

  it('lets a lexicographically smaller same-millisecond instance take over only after the window', () => {
    const store = new SidebarAlignmentStore();
    const now = 70_000;
    store.apply(frame({ instanceId: 'inst-b', startedAtMs: now, seq: 1 }), now);
    const atBoundary = store.apply(
      frame({ instanceId: 'inst-a', startedAtMs: now, seq: 1, sessions: [] }),
      now + SIDEBAR_ALIGNMENT_STALE_MS,
    );
    assert.equal(atBoundary.accepted, false, '临界点仍按字典序拒绝较小实例');
    const takeover = store.apply(
      frame({ instanceId: 'inst-a', startedAtMs: now, seq: 1, sessions: [frame().sessions[0]!] }),
      now + SIDEBAR_ALIGNMENT_STALE_MS + 1,
    );
    assert.equal(takeover.accepted, true, '过期后同毫秒字典序较小实例接管');
    assert.equal(takeover.snapshot?.generation, 2);
    assert.deepEqual(takeover.snapshot?.counts, { waiting: 0, running: 1, errorUnread: 0, completedUnread: 0 });
  });

  it('breaks equal startup timestamps deterministically in one direction', () => {
    const store = new SidebarAlignmentStore();
    const now = 50_000;
    assert.equal(store.apply(frame({ instanceId: 'inst-a', startedAtMs: now, seq: 1 }), now).accepted, true);
    const b = store.apply(
      frame({ instanceId: 'inst-b', startedAtMs: now, seq: 1, sessions: [frame().sessions[0]!] }),
      now,
    );
    assert.equal(b.accepted, true, '同刻启动时字典序更大的实例单向接管');
    assert.equal(b.snapshot?.generation, 2);
    const aAgain = store.apply(frame({ instanceId: 'inst-a', startedAtMs: now, seq: 2, sessions: [] }), now);
    assert.equal(aAgain.accepted, false, '旧实例迟到帧不能覆盖');
    const bNext = store.apply(frame({ instanceId: 'inst-b', startedAtMs: now, seq: 2 }), now + 10);
    assert.equal(bNext.accepted, true);
    const bHeartbeat = store.apply(frame({ instanceId: 'inst-b', startedAtMs: now, seq: 3 }), now + 20);
    assert.equal(bHeartbeat.accepted, true);
    assert.equal(store.snapshot()?.counts.completedUnread, 1);
  });

  it('rejects frames claiming a startup time too far in the future and clamps accepted skew', () => {
    const store = new SidebarAlignmentStore();
    const now = 100_000;
    const tooFar = store.apply(frame({ instanceId: 'future', startedAtMs: now + SIDEBAR_START_SKEW_MS + 1 }), now);
    assert.equal(tooFar.accepted, false);
    assert.equal(store.hasSource(), false);
    const within = store.apply(frame({ instanceId: 'future-ok', startedAtMs: now + SIDEBAR_START_SKEW_MS }), now);
    assert.equal(within.accepted, true);
    // 被钳制到接收时刻：随后真实启动的实例（即使时钟只晚 1ms）仍可接管，不会被未来时间锁死。
    const next = store.apply(
      frame({ instanceId: 'next', startedAtMs: now + 1, seq: 1, sessions: [frame().sessions[0]!] }),
      now + 10,
    );
    assert.equal(next.accepted, true);
    assert.equal(next.snapshot?.sessions[0]?.sessionId, 's-running');
  });

  it('clears counts for a not-ready baseline without treating it as idle', () => {
    const store = new SidebarAlignmentStore();
    store.apply(frame(), 100);
    const notReady = store.apply(frame({ seq: 2, ready: false, sessions: [] }), 200);
    assert.equal(notReady.accepted, true);
    assert.equal(notReady.snapshot?.ready, false);
    assert.deepEqual(notReady.snapshot?.counts, { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 });
    assert.equal(isSidebarAlignmentFresh(notReady.snapshot, 200), false);
    assert.equal(store.snapshot()?.generation, 1);
  });

  it('marks the projection stale after the heartbeat window', () => {
    const store = new SidebarAlignmentStore();
    const applied = store.apply(frame(), 1000);
    assert.equal(isSidebarAlignmentFresh(applied.snapshot, 1000 + 24_000), true);
    assert.equal(isSidebarAlignmentFresh(applied.snapshot, 1000 + 24_001), false);
  });

  it('publishes a hidden initial snapshot for capable hosts', () => {
    const initial = initialSidebarAlignmentSnapshot();
    assert.equal(initial.ready, false);
    assert.equal(initial.receivedAtMs, 0);
    assert.deepEqual(initial.sessions, []);
    assert.equal(isSidebarAlignmentFresh(initial, 24_001), false);
  });
});

describe('strictAlignmentCapable', () => {
  it('detects the 0.4 session-status client plugin through the public clientModules graph', () => {
    assert.equal(
      strictAlignmentCapable({
        get: (name: string) =>
          name === 'clientModules'
            ? {
                clientPath: (id: string) =>
                  id === '@deepseek-ai/dsh-client-ui-session-status'
                    ? '/dsh/node_modules/@deepseek-ai/dsh-client-ui-session-status/lib/client.js'
                    : undefined,
              }
            : undefined,
      }),
      true,
    );
  });

  it('stays in legacy mode for old hosts without the client status plugin', () => {
    assert.equal(strictAlignmentCapable({ get: () => undefined }), false);
    assert.equal(strictAlignmentCapable({ get: () => ({ clientPath: () => undefined }) }), false);
    assert.equal(
      strictAlignmentCapable({
        get: () => {
          throw new Error('service unavailable');
        },
      }),
      false,
    );
  });
});

describe('POST /sidebar-projection', () => {
  it('accepts a projection from the authenticated DSH web Peer and publishes the same snapshot', async () => {
    const { post, stateHub } = makeRouter();
    const res = await post(frame(), AUTHENTICATED_WEB);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body ?? '{}'), { ok: true, accepted: true });
    const published = stateHub.snapshot().sections.sidebarAlignment.data;
    assert.ok(published);
    assert.equal(published.ready, true);
    assert.deepEqual(published.counts, { waiting: 0, running: 1, errorUnread: 0, completedUnread: 1 });
    assert.equal(published.sessions[0]?.sessionId, 's-running');
  });

  it('treats the self-reported surface as informational only, without giving it priority', async () => {
    const { post, stateHub } = makeRouter();
    const web = await post(
      frame({ surface: 'web-client', instanceId: 'inst-a', startedAtMs: 1000 }),
      AUTHENTICATED_WEB,
    );
    assert.equal(web.status, 200);
    const desktop = await post(
      frame({ surface: 'desktop-main', instanceId: 'inst-b', startedAtMs: 900, sessions: [] }),
      AUTHENTICATED_WEB,
    );
    assert.equal(desktop.status, 200);
    assert.deepEqual(JSON.parse(desktop.body ?? '{}'), { ok: true, accepted: false });
    assert.equal(stateHub.snapshot().sections.sidebarAlignment.data?.sessions.length, 2);
  });

  it('rejects requests that did not pass the authenticated web server channel', async () => {
    const { post, stateHub } = makeRouter();
    const missing = await post(frame());
    assert.equal(missing.status, 403);
    const unauthenticated = await post(frame(), { channel: 'web', authenticated: false });
    assert.equal(unauthenticated.status, 403);
    const bridge = await post(frame(), { channel: 'bridge', authenticated: true });
    assert.equal(bridge.status, 403);
    assert.equal(stateHub.snapshot().sections.sidebarAlignment.data, null);
  });

  it('rejects malformed projection payloads on the authenticated channel', async () => {
    const { post, stateHub } = makeRouter();
    const headers = AUTHENTICATED_WEB;
    const badBucket = await post(frame({ sessions: [{ ...frame().sessions[0]!, bucket: 'done' as never }] }), headers);
    assert.equal(badBucket.status, 400);
    const unknownField = await post({ ...frame(), extra: true }, headers);
    assert.equal(unknownField.status, 400);
    const badJson = await post(undefined, headers);
    assert.equal(badJson.status, 400);
    assert.equal(stateHub.snapshot().sections.sidebarAlignment.data, null);
  });

  it('enforces the shared title limit at the route and accepts titles truncated by the client', async () => {
    const { post, stateHub } = makeRouter();
    const session = frame().sessions[0]!;
    const overlong = await post(
      frame({ sessions: [{ ...session, title: '测'.repeat(SIDEBAR_TITLE_MAX_LENGTH + 1) }] }),
      AUTHENTICATED_WEB,
    );
    assert.equal(overlong.status, 400);
    assert.equal(stateHub.snapshot().sections.sidebarAlignment.data, null, '超限帧整帧拒绝且不落快照');
    const boundary = await post(
      frame({ seq: 2, sessions: [{ ...session, title: '测'.repeat(SIDEBAR_TITLE_MAX_LENGTH) }] }),
      AUTHENTICATED_WEB,
    );
    assert.equal(boundary.status, 200);
    const emojiPairLimit = await post(
      frame({ seq: 3, sessions: [{ ...session, title: '👍'.repeat(SIDEBAR_TITLE_MAX_LENGTH / 2) }] }),
      AUTHENTICATED_WEB,
    );
    assert.equal(emojiPairLimit.status, 200, '客户端按码元截断后的代理对标题整帧可入');
    const published = stateHub.snapshot().sections.sidebarAlignment.data;
    assert.equal(published?.sessions.length, 1);
  });

  it('answers stale frames as not accepted without overwriting the snapshot', async () => {
    const { post, stateHub } = makeRouter();
    assert.equal((await post(frame({ seq: 3 }), AUTHENTICATED_WEB)).status, 200);
    const stale = await post(frame({ seq: 2, sessions: [] }), AUTHENTICATED_WEB);
    assert.equal(stale.status, 200);
    assert.deepEqual(JSON.parse(stale.body ?? '{}'), { ok: true, accepted: false });
    const published = stateHub.snapshot().sections.sidebarAlignment.data;
    assert.equal(published?.sessions.length, 2);
  });
});
