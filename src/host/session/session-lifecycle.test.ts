/**
 * 对话代理生命周期集成测试：真实 Cordis Context 装配生产会话观察器与工作流存储，
 * 以宿主事件驱动四类状态计数，覆盖创建、空闲/释放、迟到父子归属与收件箱逐条计数。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-lifecycle
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type { SessionHeader } from '@deepseek-ai/dsh-session/types';
import type { Session } from '@deepseek-ai/dsh-session';
import type { HostContext } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { registerQuestionsBridge } from '../interaction/questions-bridge.ts';
import { RootWorkflowStore } from './root-workflow-store.ts';
import { registerSessionWatch, type SessionWatchHandle } from './session-watch.ts';

interface LifecycleHarness {
  readonly ctx: Context;
  readonly queue: InteractionQueue;
  readonly workflow: RootWorkflowStore;
  readonly watch: SessionWatchHandle;
  readonly fiber: ReturnType<Context['registry']['plugin']>;
}

async function makeLifecycleHarness(options: { readonly settleMs?: number } = {}): Promise<LifecycleHarness> {
  const ctx = new Context();
  const queue = new InteractionQueue(() => undefined);
  const workflow = new RootWorkflowStore({ settleMs: options.settleMs ?? 25, flashMs: 20 });
  let watch: SessionWatchHandle | null = null;
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-lifecycle-under-test',
    inject: [],
    apply: (scope) => {
      const questions = registerQuestionsBridge({
        ctx: scope as unknown as HostContext,
        queue,
        logger: scope.logger('lifecycle-test'),
        onNotify: () => undefined,
        isSessionSilent: () => false,
      });
      watch = registerSessionWatch({
        ctx: scope as unknown as HostContext,
        workflow,
        queue,
        questionsBridge: questions,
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

async function teardown(harness: LifecycleHarness): Promise<void> {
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

function emitSession(harness: LifecycleHarness, header: SessionHeader, event: Record<string, unknown>): void {
  harness.ctx.events.emit('session/event', sessionOf(header), event as never);
}

describe('会话生命周期与四类计数', () => {
  it('agent/created 只代表初始化：source=resume 时不产生处理中根会话', async () => {
    const harness = await makeLifecycleHarness();
    try {
      await harness.ctx.events.emit('agent/created', {
        agent: { id: 's-resume' },
        source: 'resume',
      } as never);
      const created = harness.workflow.snapshot();
      assert.equal(created.runningCount, 0, 'created 只是初始化，不应计入处理中');
      assert.deepEqual(created.roots, []);

      await harness.ctx.events.emit('agent/status', { agent: { id: 's-resume' }, status: 'running' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '对账：真正的 agent/status running 仍应计入');
    } finally {
      await teardown(harness);
    }
  });

  it('agent/status idle 清除无效 hold：没有其他活跃依据时退出处理中', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-idle' };
      await harness.ctx.events.emit('agent/status', { agent, status: 'running' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1);

      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, 'idle 后没有活跃依据，根会话应退出处理中');
      assert.deepEqual(harness.workflow.snapshot().roots, []);
    } finally {
      await teardown(harness);
    }
  });

  it('agent/status idle 保留未结束回合，回合结束后再走宽限收尾', async () => {
    const harness = await makeLifecycleHarness({ settleMs: 30 });
    try {
      const agent = { id: 's-settle' };
      const header = headerOf('s-settle');
      await harness.ctx.events.emit('agent/status', { agent, status: 'running' } as never);
      emitSession(harness, header, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '未结束的回合仍是活跃依据');

      emitSession(harness, header, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'completed' } },
      });
      const settling = harness.workflow.snapshot();
      assert.equal(settling.runningCount, 1, '宽限期内仍处于处理中');
      assert.equal(settling.completedUnreadCount, 0, '宽限期未满不得提前计入已完成未读');

      await new Promise((resolve) => setTimeout(resolve, 80));
      const settled = harness.workflow.snapshot();
      assert.equal(settled.runningCount, 0);
      assert.equal(settled.completedUnreadCount, 1, '宽限结束后进入已完成未读');
      assert.deepEqual(
        settled.roots.map((root) => [root.sessionId, root.bucket]),
        [['s-settle', 'completed_unread']],
      );
    } finally {
      await teardown(harness);
    }
  });

  it('agent/disposed 释放时清除无效 hold', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-disposed' };
      await harness.ctx.events.emit('agent/status', { agent, status: 'running' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1);

      await harness.ctx.events.emit('agent/disposed', { agent } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, '释放后没有活跃依据，根会话应退出处理中');
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：子会话先运行，subagent/start 到达后迁移活跃状态到真实根', async () => {
    const harness = await makeLifecycleHarness();
    try {
      emitSession(harness, headerOf('child-late-run'), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      assert.deepEqual(
        harness.workflow.snapshot().roots.map((root) => [root.sessionId, root.bucket]),
        [['child-late-run', 'running']],
      );

      await harness.ctx.events.emit('subagent/start', {
        runId: 'run-late',
        provider: 'in-process',
        parentSessionId: 'root-late',
        id: 'child-late-run',
        local: true,
      } as never);
      const migrated = harness.workflow.snapshot();
      assert.equal(migrated.runningCount, 1, '迁移后同一棵子树只计一个处理中根');
      assert.deepEqual(
        migrated.roots.map((root) => [root.sessionId, root.bucket]),
        [['root-late', 'running']],
      );

      const childWithParent = headerOf('child-late-run', {
        origin: 'subagent',
        parentSession: 'root-late',
        delegationDepth: 1,
      });
      emitSession(harness, childWithParent, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'completed' } },
      });
      await harness.ctx.events.emit('subagent/end', {
        runId: 'run-late',
        parentSessionId: 'root-late',
        id: 'child-late-run',
        stopReason: 'completed',
      } as never);
      await harness.ctx.events.emit('agent/status', {
        agent: { id: 'child-late-run' },
        status: 'idle',
      } as never);
      const finished = harness.workflow.snapshot();
      assert.equal(finished.runningCount, 0, '子回合、子运行与代理都结束后不应残留伪根');
      assert.deepEqual(finished.roots, []);
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：真实根已存在时把临时根活跃状态并入同一个根', async () => {
    const harness = await makeLifecycleHarness();
    try {
      emitSession(harness, headerOf('root-merge'), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('child-merge'), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      assert.equal(harness.workflow.snapshot().runningCount, 2);

      emitSession(
        harness,
        headerOf('child-merge', { origin: 'subagent', parentSession: 'root-merge', delegationDepth: 1 }),
        { type: 'tool/call', seq: 2, time: 0, data: { name: 'read', callId: 'c1', arguments: '{}' } },
      );
      const merged = harness.workflow.snapshot();
      assert.equal(merged.runningCount, 1, '子会话状态应并入已存在的真实根');
      assert.deepEqual(
        merged.roots.map((root) => [root.sessionId, root.bucket]),
        [['root-merge', 'running']],
      );
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：side 与 rewind 保留独立可见根，不并入父会话', async () => {
    const harness = await makeLifecycleHarness();
    try {
      emitSession(harness, headerOf('root-side'), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('side-root', { origin: 'side', parentSession: 'root-side' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      emitSession(harness, headerOf('rewind-root', { origin: 'rewind', parentSession: 'root-side' }), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      });
      const snapshot = harness.workflow.snapshot();
      assert.equal(snapshot.runningCount, 3);
      assert.deepEqual(snapshot.roots.map((root) => root.sessionId).sort(), ['rewind-root', 'root-side', 'side-root']);
    } finally {
      await teardown(harness);
    }
  });

  it('收件箱逐条计数：同一 actor 两条消息，一次 claimed 不会清空剩余消息', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-inbox' };
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm1' } } as never);
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm2' } } as never);
      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '两条待领取消息保持处理中');

      await harness.ctx.events.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '领走一条后另一条仍保持处理中');

      await harness.ctx.events.emit('agent/inbox/claimed', { agent, message: { id: 'm2' }, turn: 1 } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, '全部领走后退出处理中');
    } finally {
      await teardown(harness);
    }
  });

  it('收件箱逐条计数：discarded 逐条移除，仍有剩余消息时保持处理中', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-discard' };
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm1' } } as never);
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm2' } } as never);
      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);

      await harness.ctx.events.emit('agent/inbox/discarded', { agent, message: { id: 'm1' } } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '丢弃一条后另一条仍保持处理中');

      await harness.ctx.events.emit('agent/inbox/discarded', { agent, message: { id: 'm2' } } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0);
    } finally {
      await teardown(harness);
    }
  });

  it('收件箱逐条计数：agent/disposed 释放时清除该 actor 全部消息', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-inbox-dispose' };
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm1' } } as never);
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm2' } } as never);
      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1);

      await harness.ctx.events.emit('agent/disposed', { agent } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, '释放后该 actor 的待领取消息全部清除');
    } finally {
      await teardown(harness);
    }
  });

  it('收件箱逐条计数：spliced 与 inserted 报告同一次入库时不重复计数', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-splice' };
      const header = headerOf('s-splice');
      emitSession(harness, header, {
        type: 'agent/inbox/spliced',
        seq: 1,
        time: 0,
        data: { target: 'next-turn', start: 0, inserted: [{ id: 'm1' }] },
      });
      await harness.ctx.events.emit('agent/inbox/inserted', {
        agent,
        message: { id: 'm1' },
      } as never);
      emitSession(harness, header, {
        type: 'agent/inbox/spliced',
        seq: 2,
        time: 0,
        data: { target: 'next-turn', start: 1, inserted: [{ id: 'm2' }] },
      });
      await harness.ctx.events.emit('agent/inbox/inserted', {
        agent,
        message: { id: 'm2' },
      } as never);
      await harness.ctx.events.emit('agent/status', { agent, status: 'idle' } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1);

      await harness.ctx.events.emit('agent/inbox/claimed', {
        agent,
        message: { id: 'm1' },
        turn: 1,
      } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '同一入库只计一条，剩余一条仍活跃');

      await harness.ctx.events.emit('agent/inbox/claimed', {
        agent,
        message: { id: 'm2' },
        turn: 1,
      } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, '两次入库各自领取后不再有残留令牌');
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：子会话先收尾时其终态与未读不迁入父根', async () => {
    const harness = await makeLifecycleHarness({ settleMs: 30 });
    try {
      const child = headerOf('child-finished', { title: '子会话' });
      emitSession(harness, child, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(harness, child, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'completed' } },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(harness.workflow.snapshot().completedUnreadCount, 1);

      emitSession(
        harness,
        headerOf('child-finished', {
          title: '子会话',
          origin: 'subagent',
          parentSession: 'root-finished',
          delegationDepth: 1,
        }),
        {
          type: 'assistant/message',
          seq: 3,
          time: 0,
          data: { message: { content: [{ type: 'text', text: '完成' }] } },
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      const after = harness.workflow.snapshot();
      assert.equal(after.completedUnreadCount, 0, '子会话收尾的未读不得归到父根');
      assert.equal(after.errorUnreadCount, 0);
      assert.equal(after.runningCount, 0);
      assert.deepEqual(after.roots, []);
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属（合并）：子会话终态不覆盖父根，独立根状态不被吞', async () => {
    const harness = await makeLifecycleHarness({ settleMs: 30 });
    try {
      const own = headerOf('root-own', { title: '独立根标题' });
      emitSession(harness, own, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(harness, own, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'completed' } },
      });
      const side = headerOf('side-own', { title: '侧枝标题', origin: 'side', parentSession: 'root-own' });
      emitSession(harness, side, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(harness, side, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'completed' } },
      });
      const child = headerOf('child-err', { title: '子会话标题' });
      emitSession(harness, child, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(harness, child, {
        type: 'turn/end',
        seq: 2,
        time: 0,
        data: { reason: { kind: 'error', error: { message: 'boom' } } },
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      const before = harness.workflow.snapshot();
      assert.equal(before.completedUnreadCount, 2);
      assert.equal(before.errorUnreadCount, 1);

      emitSession(
        harness,
        headerOf('child-err', {
          title: '子会话标题',
          origin: 'subagent',
          parentSession: 'root-own',
          delegationDepth: 1,
        }),
        {
          type: 'assistant/message',
          seq: 3,
          time: 0,
          data: { message: { content: [{ type: 'text', text: 'failed' }] } },
        },
      );
      const after = harness.workflow.snapshot();
      assert.equal(after.runningCount, 0, '合并已收尾子会话不应让已收尾父根回到处理中');
      assert.equal(after.completedUnreadCount, 2, '父根与独立 side 根的已完成未读保持不变');
      assert.equal(after.errorUnreadCount, 0, '子会话异常终态不得归到父根');
      assert.deepEqual(after.roots.map((root) => [root.sessionId, root.bucket, root.sessionTitle]).sort(), [
        ['root-own', 'completed_unread', '独立根标题'],
        ['side-own', 'completed_unread', '侧枝标题'],
      ]);
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：已有根没有标题时不借用子会话标题', async () => {
    const harness = await makeLifecycleHarness();
    try {
      emitSession(harness, headerOf('root-untitled'), { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      const child = headerOf('child-titled', { title: '子会话标题' });
      emitSession(harness, child, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(
        harness,
        headerOf('child-titled', {
          title: '子会话标题',
          origin: 'subagent',
          parentSession: 'root-untitled',
          delegationDepth: 1,
        }),
        {
          type: 'assistant/message',
          seq: 2,
          time: 0,
          data: { message: { content: [{ type: 'text', text: 'x' }] } },
        },
      );
      const snapshot = harness.workflow.snapshot();
      assert.equal(snapshot.roots.length, 1);
      assert.equal(snapshot.roots[0]!.sessionId, 'root-untitled');
      assert.equal(snapshot.roots[0]!.sessionTitle, null, '父根无标题时不得借用子会话标题');
    } finally {
      await teardown(harness);
    }
  });

  it('迟到父子归属：迁移到新父根时不把子会话标题赋给父根', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const child = headerOf('child-rekey-title', { title: '子标题二' });
      emitSession(harness, child, { type: 'turn/start', seq: 1, time: 0, data: { turn: 1 } });
      emitSession(
        harness,
        headerOf('child-rekey-title', {
          title: '子标题二',
          origin: 'subagent',
          parentSession: 'root-rekey',
          delegationDepth: 1,
        }),
        {
          type: 'assistant/message',
          seq: 2,
          time: 0,
          data: { message: { content: [{ type: 'text', text: 'y' }] } },
        },
      );
      const snapshot = harness.workflow.snapshot();
      assert.equal(snapshot.roots.length, 1);
      assert.equal(snapshot.roots[0]!.sessionId, 'root-rekey');
      assert.equal(snapshot.roots[0]!.sessionTitle, null, '新父根标题不得取子会话标题');
    } finally {
      await teardown(harness);
    }
  });

  it('收件箱逐条计数：宿主空闲时最后一条 discarded 无需 idle 即退出处理中', async () => {
    const harness = await makeLifecycleHarness();
    try {
      const agent = { id: 's-inbox-idle' };
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm1' } } as never);
      await harness.ctx.events.emit('agent/inbox/inserted', { agent, message: { id: 'm2' } } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1, '待领取消息本身是活跃依据');
      await harness.ctx.events.emit('agent/inbox/discarded', { agent, message: { id: 'm1' } } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 1);
      await harness.ctx.events.emit('agent/inbox/discarded', { agent, message: { id: 'm2' } } as never);
      assert.equal(harness.workflow.snapshot().runningCount, 0, '最后一条丢弃后无需宿主再发 idle');
    } finally {
      await teardown(harness);
    }
  });
});
