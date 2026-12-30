/**
 * 桌宠渲染层对齐视图测试：用真实 status-view/card-view 渲染模块验证
 * 徽章、卡片根分组与气泡红点消费同一份侧栏投影，以及断线/未就绪时的隐藏与旧版回退。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/sidebar-alignment-view.test.ts
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

interface StatusBadge {
  readonly key: string;
  readonly bucket: string;
  readonly label: string;
  readonly count: number;
  readonly text: string;
  readonly flashError: boolean;
}

interface StatusView {
  readonly showBubble: boolean;
  readonly badges: readonly StatusBadge[];
  readonly bubble: {
    readonly waiting: boolean;
    readonly dotState: string;
    readonly text: string;
    readonly badgeCount: number;
    readonly badgeVisible: boolean;
    readonly attentionRing: boolean;
  };
  readonly menuPendingCount: number;
}

interface RootView {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly bucket: string;
  readonly state: string | null;
  readonly task: string | null;
  readonly reactivated: boolean;
}

interface EffectiveWorkStatus {
  readonly state: string | null;
  readonly waitingCount: number;
  readonly runningCount: number;
  readonly errorUnreadCount: number;
  readonly completedUnreadCount: number;
  readonly roots: readonly RootView[];
  readonly aligned?: boolean;
}

const require = createRequire(import.meta.url);
const { statusViewOf, effectiveWorkStatus, alignmentExpiryDelayOf } =
  require('../../../runtime/electron-helper/renderer/status-view.js') as {
    statusViewOf: (state: unknown) => StatusView;
    effectiveWorkStatus: (state: unknown) => EffectiveWorkStatus;
    alignmentExpiryDelayOf: (snapshot: unknown, nowMs: number) => number | null;
  };

const NOW = 1_700_000_000_000;

function legacyWorkStatus(overrides: Record<string, unknown> = {}) {
  return {
    state: 'thinking',
    task: null,
    sessionId: 'legacy-root',
    sessionTitle: '旧口径',
    updatedAtMs: NOW,
    waitingCount: 1,
    runningCount: 2,
    errorUnreadCount: 1,
    completedUnreadCount: 3,
    roots: [
      {
        sessionId: 'legacy-root',
        sessionTitle: '旧口径',
        bucket: 'running',
        state: 'error',
        task: '子任务异常，主会话仍在处理',
        reactivated: false,
      },
    ],
    ...overrides,
  };
}

function alignedSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    ready: true,
    generation: 1,
    receivedAtMs: NOW,
    counts: { waiting: 1, running: 2, errorUnread: 1, completedUnread: 4 },
    sessions: [
      { sessionId: 's-wait', title: '待确认', bucket: 'waiting', runningSubagentCount: 0 },
      { sessionId: 's-run', title: '运行中', bucket: 'running', runningSubagentCount: 1 },
      { sessionId: 's-unread', title: '普通未读', bucket: 'completed_unread', runningSubagentCount: 0 },
      { sessionId: 's-error', title: '异常未读', bucket: 'error_unread', runningSubagentCount: 0 },
    ],
    ...overrides,
  };
}

function alignedState(snapshot: unknown = alignedSnapshot(), nowMs = NOW + 500) {
  return {
    nowMs,
    config: { petBubbleMode: false, petName: '蓝毛小助手' },
    workStatus: legacyWorkStatus(),
    pendingQueue: [],
    sidebarAlignment: snapshot,
  };
}

describe('renderer sidebar alignment view', () => {
  it('shows aligned badge counts and card roots from the same projection', () => {
    const state = alignedState();
    const view = statusViewOf(state);
    assert.deepEqual(
      view.badges.map((badge) => [badge.text, badge.bucket, badge.flashError]),
      [
        ['1 待处理', 'waiting', false],
        ['2 处理中', 'running', false],
        ['4 未读', 'completed_unread', false],
        ['1 有异常', 'error_unread', false],
      ],
    );
    assert.equal(view.bubble.badgeCount, 1);
    assert.equal(view.bubble.badgeVisible, true);
    assert.equal(view.bubble.attentionRing, true);
    assert.equal(view.bubble.waiting, true);
    assert.equal(view.bubble.dotState, 'waiting');

    const effective = effectiveWorkStatus(state);
    assert.equal(effective.aligned, true);
    assert.equal(effective.waitingCount, 1);
    assert.equal(effective.runningCount, 2);
    assert.equal(effective.errorUnreadCount, 1);
    assert.equal(effective.completedUnreadCount, 4);
    assert.equal(effective.state, 'thinking');
    assert.deepEqual(
      effective.roots.map((root) => [root.sessionId, root.sessionTitle, root.bucket]),
      [
        ['s-wait', '待确认', 'waiting'],
        ['s-run', '运行中', 'running'],
        ['s-unread', '普通未读', 'completed_unread'],
        ['s-error', '异常未读', 'error_unread'],
      ],
    );
  });

  it('hides aligned counts when the desktop main window is stale or not ready, keeping animations', () => {
    for (const state of [
      alignedState(alignedSnapshot(), NOW + 24_001),
      alignedState(alignedSnapshot({ ready: false })),
      alignedState(alignedSnapshot({ receivedAtMs: Number.NaN })),
    ]) {
      const view = statusViewOf(state);
      assert.deepEqual(view.badges, []);
      assert.equal(view.bubble.badgeVisible, false);
      assert.equal(view.bubble.attentionRing, false);
      assert.equal(view.bubble.text, '思考中…');
      const effective = effectiveWorkStatus(state);
      assert.equal(effective.aligned, true);
      assert.deepEqual(effective.roots, []);
      assert.equal(effective.waitingCount, 0);
    }
  });

  it('stays hidden for the initial not-ready snapshot published by a capable host', () => {
    const state = alignedState({
      ready: false,
      generation: 0,
      receivedAtMs: 0,
      sessions: [],
      counts: { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 },
    });
    const view = statusViewOf(state);
    assert.deepEqual(view.badges, []);
    assert.equal(view.bubble.badgeVisible, false);
    assert.equal(effectiveWorkStatus(state).aligned, true);
    assert.deepEqual(effectiveWorkStatus(state).roots, []);
  });

  it('computes the expiry delay so the renderer hides stale aligned counts without another snapshot', () => {
    const snapshot = alignedSnapshot();
    assert.equal(alignmentExpiryDelayOf(snapshot, NOW + 100), 23_900);
    assert.equal(alignmentExpiryDelayOf(snapshot, NOW + 24_000), null);
    assert.equal(alignmentExpiryDelayOf(alignedSnapshot({ ready: false }), NOW), null);
    assert.equal(alignmentExpiryDelayOf(null, NOW), null);
  });

  it('keeps the legacy event-chain labels when no projection section exists (old host)', () => {
    const state = {
      nowMs: NOW,
      config: { petBubbleMode: false, petName: '蓝毛小助手' },
      workStatus: legacyWorkStatus(),
      pendingQueue: [],
    };
    const effective = effectiveWorkStatus(state);
    assert.equal(effective.aligned, undefined);
    assert.equal(effective.roots[0]?.sessionId, 'legacy-root');
    const view = statusViewOf(state);
    assert.deepEqual(
      view.badges.map((badge) => badge.label),
      ['待处理', '已完成', '有异常', '处理中'],
    );
    assert.equal(view.badges[0]?.flashError, false);
    assert.equal(view.menuPendingCount, 1);
  });
});
