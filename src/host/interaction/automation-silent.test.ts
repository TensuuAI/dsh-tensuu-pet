/**
 * 自动化静默回合集成测试：用真实 Cordis `Context` 在插件 fiber 内装配生产桥接与会话观察器，
 * 经真实 `ctx.events.waterfall` 与 `session/event` 驱动，验证定时回合的提问与审批
 * 透传到网页端且不入队、不通知，回合解除后恢复桌面直答路径。
 * 静默状态只来自 session-watch 的唯一集合；本文件不提供任何宿主会话注册表，
 * 以此断言静默路径不读取宿主服务。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/automation-silent
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session/types';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
} from '@deepseek-ai/dsh-user-questions/types';
import type { Session } from '@deepseek-ai/dsh-session';
import type { HostContext } from '../context.ts';
import { registerApprovalBridge } from './approval-bridge.ts';
import { InteractionQueue } from './queue.ts';
import { registerQuestionsBridge, type QuestionsBridge } from './questions-bridge.ts';
import { RootWorkflowStore } from '../session/root-workflow-store.ts';
import { registerSessionWatch, type SessionWatchHandle } from '../session/session-watch.ts';

/** 定时静默回合的根会话头（仅用于事件驱动，不进入宿主注册表）。 */
const ROOT_HEADER: SessionHeader = {
  version: 4,
  id: 'sess-auto' as unknown as SessionId,
  createdAt: 0,
  isSeeded: false,
};

/** 解析到静默根的子代理会话头。 */
function subagentHeader(id: string): SessionHeader {
  return {
    version: 4,
    id: id as unknown as SessionId,
    createdAt: 0,
    isSeeded: false,
    origin: 'subagent',
    parentSession: ROOT_HEADER.id,
    delegationDepth: 1,
  };
}

/** 插件 fiber 的真实 Context 桥接为宿主最小视图；字段语义经运行时脚本核对。 */
function hostViewOf(scope: Context): HostContext {
  return scope as unknown as HostContext;
}

/** 会话事件首参桥接：生产代码只读 `session.header`，完整 Session 类型来自宿主包。 */
function sessionOf(header: SessionHeader): Session {
  return { header } as unknown as Session;
}

/** 根会话装配：桥接、观察器、工作流与队列共享一套真实 Cordis 上下文。 */
interface RootHarness {
  readonly ctx: Context;
  readonly fiber: ReturnType<Context['registry']['plugin']>;
  readonly queue: InteractionQueue;
  readonly workflow: RootWorkflowStore;
  readonly questions: QuestionsBridge;
  readonly watch: SessionWatchHandle;
  readonly notified: string[];
}

/** 在真实插件 fiber 内按生产入口装配；await fiber 后监听器才可用。 */
async function makeRootHarness(): Promise<RootHarness> {
  const ctx = new Context();
  const notified: string[] = [];
  const queue = new InteractionQueue(() => undefined);
  const workflow = new RootWorkflowStore({ settleMs: 50, flashMs: 20 });
  const questionsRef: { current: QuestionsBridge | null } = { current: null };
  const watchRef: { current: SessionWatchHandle | null } = { current: null };
  // 桥接注册必须先于观察器：经装配闭包回填委托，请求运行时才解引用，与生产装配同构。
  let isSilentDelegate: ((sessionId: string) => boolean) | null = null;
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-automation-silent-under-test',
    inject: [],
    apply: (scope) => {
      const hostScope = hostViewOf(scope);
      const questionsBridge = registerQuestionsBridge({
        ctx: hostScope,
        queue,
        logger: scope.logger('automation-silent-test'),
        onNotify: (frame) => notified.push(frame.kind),
        isSessionSilent: (sessionId) => isSilentDelegate?.(sessionId) ?? false,
      });
      questionsRef.current = questionsBridge;
      registerApprovalBridge({
        ctx: hostScope,
        queue,
        logger: scope.logger('automation-silent-test'),
        onNotify: (frame) => notified.push(frame.kind),
        isSessionSilent: (sessionId) => isSilentDelegate?.(sessionId) ?? false,
      });
      watchRef.current = registerSessionWatch({
        ctx: hostScope,
        workflow,
        queue,
        questionsBridge,
        isAutomationSilent: () => true,
        onWorkStatusChange: () => undefined,
        onNotify: () => undefined,
      });
      isSilentDelegate = watchRef.current?.isSilentSession ?? null;
    },
  });
  await fiber;
  const questions = questionsRef.current;
  assert.ok(questions, '提问桥接应在 fiber 激活后可用');
  const watch = watchRef.current;
  assert.ok(watch, '会话观察器句柄应在 fiber 激活后可用');
  return { ctx, fiber, queue, workflow, questions, watch, notified };
}

/** 卸载 fiber 并释放队列与工作流定时器，保证测试进程可退出。 */
async function teardownHarness(harness: RootHarness): Promise<void> {
  await harness.fiber.dispose();
  harness.queue.dispose();
  harness.workflow.dispose();
}

/** 驱动一次定时回合标记：turn/start 加 schedule 来源 user/message。 */
function scheduleTurn(harness: RootHarness, header: SessionHeader): void {
  harness.ctx.events.emit('session/event', sessionOf(header), {
    type: 'turn/start',
    seq: 1,
    time: 0,
    data: { turn: 1 },
  } as never);
  harness.ctx.events.emit('session/event', sessionOf(header), {
    type: 'user/message',
    seq: 2,
    time: 0,
    data: {
      id: 'm-schedule',
      content: [{ type: 'text', text: '定时任务' }],
      source: { kind: 'schedule' },
    },
  } as never);
}

/** 根回合结束事件。 */
function endRootTurn(harness: RootHarness, header: SessionHeader): void {
  harness.ctx.events.emit('session/event', sessionOf(header), {
    type: 'turn/end',
    seq: 9,
    time: 0,
    data: { turn: 1, reason: { kind: 'completed' } },
  } as never);
}

/** 定时静默回合内的提问请求。 */
function silentQuestionRequest(
  header: SessionHeader,
  questions: readonly AskUserQuestionItem[],
  signal: AbortSignal,
): AskUserQuestionRequestEvent {
  return {
    agent: { session: sessionOf(header) } as unknown as AskUserQuestionRequestEvent['agent'],
    questions: [...questions],
    signal,
  };
}

/** 定时静默回合内的审批请求。 */
function silentApprovalRequest(header: SessionHeader, signal: AbortSignal): ApprovalRequestEvent {
  return {
    agent: { session: sessionOf(header) } as unknown as ApprovalRequestEvent['agent'],
    toolName: 'write',
    reason: '写入文件',
    signal,
  };
}

describe('自动化静默回合的提问与审批透传', () => {
  it('静默定时回合：提问在 downstream 挂起时队列为 0、通知为 0，结果只由 downstream 提供', async () => {
    const harness = await makeRootHarness();
    try {
      scheduleTurn(harness, ROOT_HEADER);
      assert.equal(harness.watch.isSilentSession(ROOT_HEADER.id), true);

      const answer: AskUserQuestionAnswer = { answers: [{ id: 'q1', selected: ['继续'] }] };
      let resolveDownstream: ((value: AskUserQuestionAnswer) => void) | null = null;
      const downstream = new Promise<AskUserQuestionAnswer>((resolve) => {
        resolveDownstream = resolve;
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        silentQuestionRequest(
          ROOT_HEADER,
          [{ id: 'q1', question: '继续吗？', options: [{ label: '继续' }] }],
          new AbortController().signal,
        ),
        () => downstream,
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 0, '静默提问不得进入桌面队列');
      assert.equal(harness.notified.length, 0, '静默提问不得发出通知');
      resolveDownstream!(answer);
      assert.deepEqual(await outcomePromise, answer, '结果只由网页端 downstream 提供');
      assert.equal(harness.queue.list().length, 0);
    } finally {
      await teardownHarness(harness);
    }
  });

  it('静默定时回合：审批透传且结果等于 downstream Outcome', async () => {
    const harness = await makeRootHarness();
    try {
      scheduleTurn(harness, ROOT_HEADER);

      const outcomePromise = harness.ctx.events.waterfall(
        'approval/request',
        silentApprovalRequest(ROOT_HEADER, new AbortController().signal),
        async () => 'rejected' as const,
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 0, '静默审批不得进入桌面队列');
      assert.equal(harness.notified.length, 0, '静默审批不得发出通知');
      assert.equal(await outcomePromise, 'rejected', '结果应等于 downstream Outcome');
    } finally {
      await teardownHarness(harness);
    }
  });

  it('静默根回合解除：后续提问与审批恢复由桌面桥接入队并可提交收敛', async () => {
    const harness = await makeRootHarness();
    try {
      scheduleTurn(harness, ROOT_HEADER);
      endRootTurn(harness, ROOT_HEADER);
      assert.equal(harness.watch.isSilentSession(ROOT_HEADER.id), false, 'turn/end 解除后不再命中静默');

      const answer: AskUserQuestionAnswer = { answers: [{ id: 'q1', selected: ['同意'] }] };
      const questionOutcome = harness.ctx.events.waterfall(
        'user-questions/request',
        silentQuestionRequest(
          ROOT_HEADER,
          [{ id: 'q1', question: '同意方案吗？', options: [{ label: '同意' }] }],
          new AbortController().signal,
        ),
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1, '解除后提问应回到桌面队列');
      assert.deepEqual(harness.notified, ['question']);
      const questionId = harness.queue.list()[0]!.id;
      assert.deepEqual(await harness.queue.submitAnswer(questionId, answer), { ok: true, id: questionId });
      assert.deepEqual(await questionOutcome, answer);
      assert.equal(harness.queue.list().length, 0);

      const approvalOutcome = harness.ctx.events.waterfall(
        'approval/request',
        silentApprovalRequest(ROOT_HEADER, new AbortController().signal),
        () => new Promise<ApprovalOutcome>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1, '解除后审批应回到桌面队列');
      assert.deepEqual(harness.notified, ['question', 'approval']);
      const approvalId = harness.queue.list()[0]!.id;
      assert.deepEqual(await harness.queue.submitApproval(approvalId, 'allowed-once'), {
        ok: true,
        id: approvalId,
      });
      assert.equal(await approvalOutcome, 'allowed-once');
      assert.equal(harness.queue.list().length, 0);
    } finally {
      await teardownHarness(harness);
    }
  });

  it('子代理会话解析到静默根：提问同样透传', async () => {
    const harness = await makeRootHarness();
    try {
      scheduleTurn(harness, ROOT_HEADER);
      const child = subagentHeader('sess-auto-child');
      // 子代理头经真实 session/event 进入会话树后，resolveRootId 才能解析到静默根。
      harness.ctx.events.emit('session/event', sessionOf(child), {
        type: 'turn/start',
        seq: 1,
        time: 0,
        data: { turn: 1 },
      } as never);
      assert.equal(harness.watch.isSilentSession(child.id), true, '子代理会话应随根命中静默');

      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        silentQuestionRequest(
          child,
          [{ id: 'q1', question: '继续吗？', options: [{ label: '继续' }] }],
          new AbortController().signal,
        ),
        async () => ({ answers: [{ id: 'q1', selected: ['继续'] }] }),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 0);
      assert.equal(harness.notified.length, 0);
      assert.deepEqual(await outcomePromise, { answers: [{ id: 'q1', selected: ['继续'] }] });
    } finally {
      await teardownHarness(harness);
    }
  });

  it('automationSilent 为真：普通真人回合提问不受静默影响，仍正常入队并桌面作答', async () => {
    const harness = await makeRootHarness();
    try {
      harness.ctx.events.emit('session/event', sessionOf(ROOT_HEADER), {
        type: 'user/message',
        seq: 1,
        time: 0,
        data: {
          id: 'm-human',
          content: [{ type: 'text', text: '帮我看一下' }],
          source: { kind: 'user' },
        },
      } as never);
      assert.equal(harness.watch.isSilentSession(ROOT_HEADER.id), false, '真人消息不进入静默集合');

      const answer: AskUserQuestionAnswer = { answers: [{ id: 'q1', selected: ['继续'] }] };
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        silentQuestionRequest(
          ROOT_HEADER,
          [{ id: 'q1', question: '继续吗？', options: [{ label: '继续' }] }],
          new AbortController().signal,
        ),
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1, '普通回合提问应照常入队');
      assert.deepEqual(harness.notified, ['question']);
      const id = harness.queue.list()[0]!.id;
      assert.deepEqual(await harness.queue.submitAnswer(id, answer), { ok: true, id });
      assert.deepEqual(await outcomePromise, answer);
      assert.equal(harness.queue.list().length, 0);
    } finally {
      await teardownHarness(harness);
    }
  });
});
