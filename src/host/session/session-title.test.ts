/**
 * 会话标题来源集成测试：真实 Cordis `Context` 装配生产会话观察器与工作流存储，
 * 以真实 `session/event` 事件链驱动 `session/title`、`header.title`、可选
 * `sessionTitle` 服务、改名与迟到标题场景，验证根标题同步与子标题隔离。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-title
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type { SessionHeader } from '@deepseek-ai/dsh-session/types';
import type { Session } from '@deepseek-ai/dsh-session';
import type { HostContext, HostSessionLike, HostSessionTitleService } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { RootWorkflowStore } from './root-workflow-store.ts';
import { registerSessionWatch, type SessionWatchHandle } from './session-watch.ts';
import { resolvedSessionTitleOf, sessionTitleEventOf, sessionTitleOf } from './filters.ts';

/** 真实装配句柄：可选 `sessionTitle` 服务按场景经 `ctx.provide` 提供。 */
interface TitleHarness {
  readonly ctx: Context;
  readonly queue: InteractionQueue;
  readonly workflow: RootWorkflowStore;
  readonly watch: SessionWatchHandle;
  readonly fiber: ReturnType<Context['registry']['plugin']>;
}

async function makeTitleHarness(sessionTitle: HostSessionTitleService | null = null): Promise<TitleHarness> {
  const ctx = new Context();
  if (sessionTitle) {
    ctx.provide('sessionTitle', sessionTitle as never);
  }
  const queue = new InteractionQueue(() => undefined);
  const workflow = new RootWorkflowStore({ settleMs: 25, flashMs: 20 });
  let watch: SessionWatchHandle | null = null;
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-title-under-test',
    inject: [],
    apply: (scope) => {
      watch = registerSessionWatch({
        ctx: scope as unknown as HostContext,
        workflow,
        queue,
        questionsBridge: {
          registerContinued: () => undefined,
          settleContinued: () => undefined,
        },
        isAutomationSilent: () => false,
        onWorkStatusChange: () => undefined,
        onNotify: () => undefined,
      });
    },
  });
  await fiber;
  assert.ok(watch, '会话观察器应在 fiber 激活后可用');
  return { ctx, queue, workflow, watch, fiber };
}

async function teardown(harness: TitleHarness): Promise<void> {
  await harness.fiber.dispose();
  harness.queue.dispose();
  harness.workflow.dispose();
}

function headerOf(id: string, extra: Record<string, unknown> = {}): SessionHeader {
  return { version: 4, id: id as never, createdAt: 0, isSeeded: false, ...extra } as unknown as SessionHeader;
}

function sessionOf(header: SessionHeader): Session {
  return { header } as unknown as Session;
}

function emitSession(harness: TitleHarness, header: SessionHeader, event: Record<string, unknown>): void {
  harness.ctx.events.emit('session/event', sessionOf(header), event as never);
}

function rootView(harness: TitleHarness, sessionId: string) {
  const snapshot = harness.workflow.snapshot();
  const root = snapshot.roots.find((item) => item.sessionId === sessionId);
  assert.ok(root, `工作状态应包含根会话 ${sessionId}`);
  return root;
}

describe('session/title 与可选标题服务（真实 Cordis 事件链）', () => {
  it('首次标题：session/title 落在回合开始前，工作状态与队列直接带标题', async () => {
    const harness = await makeTitleHarness();
    try {
      emitSession(harness, headerOf('t-first'), {
        type: 'session/title',
        seq: 1,
        time: 0,
        data: { title: '发布说明' },
      });
      emitSession(harness, headerOf('t-first'), { type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } });
      const view = rootView(harness, 't-first');
      assert.equal(view.sessionTitle, '发布说明');
      assert.equal(harness.queue.sessionTitleOf('t-first'), '发布说明');
      assert.deepEqual(harness.watch.resolveRoot('t-first'), { sessionId: 't-first', title: '发布说明' });
    } finally {
      await teardown(harness);
    }
  });

  it('改名：session/title 最新一条生效，覆盖 header.title 与更早的标题', async () => {
    const harness = await makeTitleHarness();
    try {
      const header = headerOf('t-rename', { title: '自动标题一' });
      emitSession(harness, header, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      assert.equal(rootView(harness, 't-rename').sessionTitle, '自动标题一');

      emitSession(harness, header, { type: 'session/title', seq: 2, time: 0, data: { title: '自动标题二' } });
      emitSession(harness, header, { type: 'session/title', seq: 3, time: 0, data: { title: '手动改名' } });
      assert.equal(rootView(harness, 't-rename').sessionTitle, '手动改名');
      assert.equal(harness.queue.sessionTitleOf('t-rename'), '手动改名');
      assert.deepEqual(harness.watch.resolveRoot('t-rename'), { sessionId: 't-rename', title: '手动改名' });
    } finally {
      await teardown(harness);
    }
  });

  it('迟到标题：回合已开始后 session/title 到达，快照在事件到达后刷新标题且计数不变', async () => {
    const harness = await makeTitleHarness({} as HostSessionTitleService);
    try {
      const header = headerOf('t-late');
      emitSession(harness, header, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      const before = harness.workflow.snapshot();
      assert.equal(before.runningCount, 1);
      const beforeTitle = rootView(harness, 't-late').sessionTitle;
      assert.equal(beforeTitle, null);

      emitSession(harness, header, { type: 'session/title', seq: 2, time: 0, data: { title: '迟到的标题' } });
      const after = harness.workflow.snapshot();
      assert.equal(after.runningCount, before.runningCount, '标题同步不改变运行计数');
      assert.equal(after.waitingCount, before.waitingCount);
      assert.equal(after.completedUnreadCount, before.completedUnreadCount);
      assert.equal(rootView(harness, 't-late').sessionTitle, '迟到的标题');
      assert.equal(harness.queue.sessionTitleOf('t-late'), '迟到的标题');
    } finally {
      await teardown(harness);
    }
  });

  it('子代理 session/title 不把子标题借给无标题根，也不清掉已有根标题', async () => {
    const harness = await makeTitleHarness();
    try {
      emitSession(harness, headerOf('t-root', { title: '根标题' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('t-child', { origin: 'subagent', parentSession: 't-root', delegationDepth: 1 }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(
        harness,
        headerOf('t-child', { origin: 'subagent', parentSession: 't-root', delegationDepth: 1, title: '子标题' }),
        { type: 'session/title', seq: 2, time: 0, data: { title: '子标题' } },
      );
      const snapshot = harness.workflow.snapshot();
      assert.equal(snapshot.roots.length, 1);
      assert.equal(rootView(harness, 't-root').sessionTitle, '根标题', '已有根标题不被子标题清除');

      emitSession(harness, headerOf('t-root2'), { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(harness, headerOf('t-child2', { origin: 'subagent', parentSession: 't-root2', delegationDepth: 1 }), {
        type: 'session/title',
        seq: 2,
        time: 0,
        data: { title: '子标题二' },
      });
      const snapshot2 = harness.workflow.snapshot();
      assert.equal(snapshot2.roots.filter((item) => item.sessionId === 't-root2').length, 1);
      assert.equal(rootView(harness, 't-root2').sessionTitle, null, '无标题根不借用子代理标题');
      assert.equal(harness.queue.sessionTitleOf('t-root2'), null);
    } finally {
      await teardown(harness);
    }
  });

  it('同名根：两个根同名时各自保留自己的标题，跳转仍按各自会话 ID', async () => {
    const harness = await makeTitleHarness();
    try {
      emitSession(harness, headerOf('t-same-a', { title: '同名会话' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('t-same-b', { title: '同名会话' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('t-same-a', { title: '同名会话' }), {
        type: 'session/title',
        seq: 2,
        time: 0,
        data: { title: '同名会话' },
      });
      emitSession(harness, headerOf('t-same-b', { title: '同名会话' }), {
        type: 'session/title',
        seq: 2,
        time: 0,
        data: { title: '同名会话' },
      });
      const snapshot = harness.workflow.snapshot();
      assert.deepEqual(snapshot.roots.map((item) => [item.sessionId, item.sessionTitle]).sort(), [
        ['t-same-a', '同名会话'],
        ['t-same-b', '同名会话'],
      ]);
      assert.deepEqual(harness.watch.resolveRoot('t-same-a'), { sessionId: 't-same-a', title: '同名会话' });
      assert.deepEqual(harness.watch.resolveRoot('t-same-b'), { sessionId: 't-same-b', title: '同名会话' });
    } finally {
      await teardown(harness);
    }
  });

  it('可选 sessionTitle 服务存在时其快照优先，header.title 旧值不再生效', async () => {
    const readonlyView = () => ({ seq: 0, isEmpty: true, header: null, inheritedEventCount: 0 });
    const header = headerOf('t-svc', { title: '旧 header 标题' });
    const session = { ...sessionOf(header), readonlyView } as unknown as HostSessionLike;
    const ctx = new Context();
    ctx.provide('sessionTitle', {
      get: (_target: HostSessionLike) => ({ title: '服务标题' }),
    } as never);
    const scope = ctx.registry.plugin({
      name: 'tensuu-pet-title-svc-under-test',
      inject: [],
      apply: () => undefined,
    });
    await scope;
    const inner = ctx as unknown as HostContext;
    assert.equal(resolvedSessionTitleOf(inner, session), '服务标题');

    const ctx2 = new Context();
    const scope2 = ctx2.registry.plugin({
      name: 'tensuu-pet-title-svc-absent',
      inject: [],
      apply: () => undefined,
    });
    await scope2;
    const inner2 = ctx2 as unknown as HostContext;
    assert.equal(resolvedSessionTitleOf(inner2, session), '旧 header 标题', '旧版宿主无该服务时保持 header 行为');

    const plainSession = sessionOf(header) as unknown as HostSessionLike;
    assert.equal(
      resolvedSessionTitleOf(inner, plainSession),
      '旧 header 标题',
      '无日志视图的会话对象跳过服务读取，回退 header',
    );
  });

  it('同名同事件序号的 session/title 重放不改变既有快照', async () => {
    const harness = await makeTitleHarness();
    try {
      emitSession(harness, headerOf('t-replay', { title: '重放标题' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      const before = harness.workflow.snapshot();
      emitSession(harness, headerOf('t-replay', { title: '重放标题' }), {
        type: 'session/title',
        seq: 2,
        time: 0,
        data: { title: '重放标题' },
      });
      const after = harness.workflow.snapshot();
      assert.deepEqual(after, before, '同名重放不产生可观察变化');
      assert.equal(rootView(harness, 't-replay').sessionTitle, '重放标题');
    } finally {
      await teardown(harness);
    }
  });

  it('filters：session/title 事件解析仅接受该类型且忽略空白', async () => {
    assert.equal(sessionTitleEventOf({ type: 'session/title', data: { title: '  标题  ' } }), '标题');
    assert.equal(sessionTitleEventOf({ type: 'session/title', data: { title: '   ' } }), null);
    assert.equal(sessionTitleEventOf({ type: 'turn/start', data: { title: '伪标题' } }), null);
    assert.equal(sessionTitleOf({ header: { title: '  ' } }), null);
  });
});
