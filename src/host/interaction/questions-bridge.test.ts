/**
 * 提问直连桥接集成测试：用真实 Cordis `Context` 在插件 fiber 内装配生产桥接，
 * 经真实 `ctx.events.waterfall` 驱动：桥接 prepend 在前，模拟网页端/网关的下游
 * 监听器经 `ctx.on` 注册在后（waterfall 的最末参数只是 NO_PROVIDER 兜底）。
 * 验证桌宠直答、网页端先答、外部取消与 NO_PROVIDER 四条收敛路径，重点覆盖
 * 接力取消（relay abort）：桌宠提交后下游监听器持有的请求 `signal` 必须取消，
 * 宿主必须收到原始协议答案。同时用 `ctx.provide` 注册 `userQuestions` / `agents`
 * 服务，验证 holdTimeout 转发与 `continued` 后台续答的真实调用链。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/questions-bridge
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
  QuestionTimeoutId,
} from '@deepseek-ai/dsh-user-questions/types';
import type { HostAgentLike, HostContext } from '../context.ts';
import { InteractionQueue } from './queue.ts';
import { registerQuestionsBridge, type QuestionsBridge } from './questions-bridge.ts';

/** DSH plan-mode `exit_plan_mode` 发出的原始英文题目（字段与生产一致，detail 正文缩短）。 */
function planReviewEnglishQuestions(): AskUserQuestionItem[] {
  return [
    {
      id: 'approve-plan',
      question: 'Approve this plan and leave plan mode?',
      header: 'Plan review',
      detail: '# Plan\n\n1. step one\n2. step two',
      options: [
        { label: 'Approve', description: 'Leave plan mode; the plan is carried out from the next step.' },
        { label: 'Keep planning', description: 'Stay in plan mode; feedback goes back to the model.' },
      ],
      intent: { kind: 'plan-review', approve: 'Approve' },
    },
  ];
}

/** 普通提问题目。 */
function plainQuestions(): AskUserQuestionItem[] {
  return [{ id: 'q1', question: '确认继续？', options: [{ label: '继续' }, { label: '取消' }] }];
}

/** 真实 Cordis 桥接装配句柄。 */
interface BridgeHarness {
  readonly ctx: Context;
  readonly fiber: ReturnType<Context['registry']['plugin']>;
  readonly queue: InteractionQueue;
  readonly questions: QuestionsBridge;
  readonly notified: string[];
  readonly holdCalls: Array<{ agent: unknown; id: QuestionTimeoutId }>;
  readonly answerCalls: Array<{ agent: unknown; callId: string; answer: AskUserQuestionAnswer }>;
}

/** 在真实插件 fiber 内按生产入口装配；await fiber 后监听器与服务才可用。 */
async function makeBridgeHarness(liveAgents: Map<string, HostAgentLike> = new Map()): Promise<BridgeHarness> {
  const ctx = new Context();
  const notified: string[] = [];
  const queue = new InteractionQueue(() => undefined);
  const holdCalls: Array<{ agent: unknown; id: QuestionTimeoutId }> = [];
  const answerCalls: Array<{ agent: unknown; callId: string; answer: AskUserQuestionAnswer }> = [];
  const questionsRef: { current: QuestionsBridge | null } = { current: null };
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-questions-bridge-under-test',
    inject: [],
    apply: (scope) => {
      scope.provide('userQuestions', {
        holdTimeout: (agent: unknown, id: QuestionTimeoutId) => {
          holdCalls.push({ agent, id });
          return true;
        },
        answer: (agent: unknown, callId: string, answer: AskUserQuestionAnswer) => {
          answerCalls.push({ agent, callId, answer });
          return true;
        },
      });
      scope.provide('agents', { get: (sessionId: string) => liveAgents.get(sessionId) });
      questionsRef.current = registerQuestionsBridge({
        ctx: scope as unknown as HostContext,
        queue,
        logger: scope.logger('questions-bridge-test'),
        onNotify: (frame) => notified.push(frame.kind),
      });
    },
  });
  await fiber;
  const questions = questionsRef.current;
  assert.ok(questions, '提问桥接应在 fiber 激活后可用');
  return { ctx, fiber, queue, questions, notified, holdCalls, answerCalls };
}

/**
 * 注册模拟网页端/网关的下游监听器：桥接已 prepend，此处追加注册保证顺序在后。
 * 下游通过闭包容器把收到的请求交给测试断言。
 */
function registerDownstream(
  harness: BridgeHarness,
  listener: (
    request: AskUserQuestionRequestEvent,
    next: () => Promise<AskUserQuestionAnswer>,
  ) => Promise<AskUserQuestionAnswer>,
): void {
  harness.ctx.on('user-questions/request', listener as never);
}

/** 卸载 fiber 并释放队列定时器，保证测试进程可退出。 */
async function teardownHarness(harness: BridgeHarness): Promise<void> {
  await harness.fiber.dispose();
  harness.queue.dispose();
}

describe('QuestionsBridge（真实 Cordis 瀑布流）', () => {
  it('桌宠提交 plan-review 展示选项后，下游请求 signal 立即取消，宿主收到原始协议答案', async () => {
    const harness = await makeBridgeHarness();
    try {
      const controller = new AbortController();
      const request = {
        questions: planReviewEnglishQuestions(),
        signal: controller.signal,
      } as AskUserQuestionRequestEvent;
      const downstream: { seen: AskUserQuestionRequestEvent | null } = { seen: null };
      registerDownstream(harness, (seen, _next) => {
        downstream.seen = seen;
        return new Promise<AskUserQuestionAnswer>(() => undefined);
      });
      const outcomePromise = harness.ctx.events.waterfall('user-questions/request', request, () =>
        Promise.reject(new Error('unreachable: inner fallback')),
      );
      await Promise.resolve();

      const card = harness.queue.list()[0];
      assert.ok(card, '提问应已入队');
      assert.equal(card.kind, 'question');
      if (card.kind !== 'question') return;
      assert.ok(downstream.seen, '下游监听器应已收到请求');
      assert.strictEqual(downstream.seen, request, 'waterfall 下游收到的是同一请求对象');

      const submit = await harness.queue.submitAnswer(card.id, {
        answers: [{ id: 'approve-plan', selected: ['同意执行'] }],
      });
      assert.deepEqual(submit, { ok: true, id: card.id });
      assert.equal(downstream.seen.signal?.aborted, true, '下游持有的接力 signal 应在桌宠提交后取消');
      assert.notStrictEqual(downstream.seen.signal, controller.signal, '下游 signal 应为合成的接力 signal');
      assert.equal(controller.signal.aborted, false, '宿主外部 controller 不应被桌宠提交取消');
      assert.deepEqual(
        await outcomePromise,
        { answers: [{ id: 'approve-plan', selected: ['Approve'] }] },
        '宿主应收到还原后的原始协议值 Approve',
      );
      assert.equal(harness.queue.list().length, 0);
      assert.deepEqual(harness.notified, ['question']);
    } finally {
      await teardownHarness(harness);
    }
  });

  it('网页端先答：竞速收敛为网页端答案，接力 signal 不因桌宠逻辑被取消', async () => {
    const harness = await makeBridgeHarness();
    try {
      const controller = new AbortController();
      const downstream: { seen: AskUserQuestionRequestEvent | null } = { seen: null };
      let resolveDownstream!: (value: AskUserQuestionAnswer) => void;
      registerDownstream(harness, (seen, _next) => {
        downstream.seen = seen;
        return new Promise<AskUserQuestionAnswer>((resolve) => {
          resolveDownstream = resolve;
        });
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        { questions: planReviewEnglishQuestions(), signal: controller.signal } as AskUserQuestionRequestEvent,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1);
      const relaySignal = downstream.seen?.signal;
      assert.ok(relaySignal, '下游应持有接力 signal');
      assert.equal(relaySignal.aborted, false, '网页端作答前接力 signal 应保持未取消');

      resolveDownstream({ answers: [{ id: 'approve-plan', selected: ['Keep planning'] }] });
      assert.deepEqual(await outcomePromise, {
        answers: [{ id: 'approve-plan', selected: ['Keep planning'] }],
      });
      assert.equal(relaySignal.aborted, false, '网页端正常作答不应触发接力取消');
      assert.equal(controller.signal.aborted, false);
      assert.equal(harness.queue.list().length, 0, '网页端先答后桌宠条目应移除');
    } finally {
      await teardownHarness(harness);
    }
  });

  it('网关模拟：读 request.signal 的下游监听器在桌宠提交后按取消移除卡片', async () => {
    const harness = await makeBridgeHarness();
    try {
      const request = {
        questions: planReviewEnglishQuestions(),
        signal: new AbortController().signal,
      } as AskUserQuestionRequestEvent;
      let cardRemoved = false;
      registerDownstream(harness, (seen, _next) => {
        const signal = seen.signal;
        assert.ok(signal, '网关读取的 signal 必须存在');
        return new Promise<AskUserQuestionAnswer>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              cardRemoved = true;
              resolve({ answers: [] });
            },
            { once: true },
          );
        });
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        request,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      const id = harness.queue.list()[0]!.id;
      await harness.queue.submitAnswer(id, { answers: [{ id: 'approve-plan', selected: ['同意执行'] }] });
      assert.equal(cardRemoved, true, '接力取消应让网关侧卡片移除');
      assert.deepEqual(await outcomePromise, { answers: [{ id: 'approve-plan', selected: ['Approve'] }] });
    } finally {
      await teardownHarness(harness);
    }
  });

  it('外部取消宿主 signal：桌宠等待按原语义 reject，接力 signal 同步取消', async () => {
    const harness = await makeBridgeHarness();
    try {
      const controller = new AbortController();
      let downstreamSawAbort = false;
      registerDownstream(harness, (seen, _next) => {
        seen.signal?.addEventListener(
          'abort',
          () => {
            downstreamSawAbort = true;
          },
          { once: true },
        );
        return new Promise<AskUserQuestionAnswer>(() => undefined);
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        { questions: plainQuestions(), signal: controller.signal } as AskUserQuestionRequestEvent,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1);

      controller.abort();
      await assert.rejects(outcomePromise);
      assert.equal(downstreamSawAbort, true, '外部取消应传播到下游接力 signal');
      assert.equal(harness.queue.list().length, 0);
    } finally {
      await teardownHarness(harness);
    }
  });

  it('请求未携带 signal：桥接原样放行同一请求对象，桌宠作答正常收敛且不产生取消', async () => {
    const harness = await makeBridgeHarness();
    try {
      const request = { questions: plainQuestions() } as AskUserQuestionRequestEvent;
      const downstream: { sameObject: boolean; signalUndefined: boolean } = {
        sameObject: false,
        signalUndefined: false,
      };
      registerDownstream(harness, (seen, _next) => {
        downstream.sameObject = seen === request;
        downstream.signalUndefined = seen.signal === undefined;
        return new Promise<AskUserQuestionAnswer>(() => undefined);
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        request,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1);
      assert.equal(downstream.sameObject, true, '无 signal 时应原样透传同一请求对象');
      assert.equal(downstream.signalUndefined, true, '无 signal 时下游仍不应收到 signal');

      const id = harness.queue.list()[0]!.id;
      assert.deepEqual(await harness.queue.submitAnswer(id, { answers: [{ id: 'q1', selected: ['继续'] }] }), {
        ok: true,
        id,
      });
      assert.deepEqual(await outcomePromise, { answers: [{ id: 'q1', selected: ['继续'] }] });
    } finally {
      await teardownHarness(harness);
    }
  });

  it('网页端未连接（NO_PROVIDER）：桌宠作答收敛且接力 signal 正常取消', async () => {
    const harness = await makeBridgeHarness();
    try {
      const controller = new AbortController();
      const downstream: { seen: AskUserQuestionRequestEvent | null } = { seen: null };
      registerDownstream(harness, (seen, next) => {
        downstream.seen = seen;
        return next();
      });
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        { questions: plainQuestions(), signal: controller.signal } as AskUserQuestionRequestEvent,
        () =>
          Promise.reject(
            Object.assign(new Error('no user-questions answerer accepted the request'), { code: 'NO_PROVIDER' }),
          ),
      );
      await Promise.resolve();
      assert.equal(harness.queue.list().length, 1, 'NO_PROVIDER 时桌宠条目应保留');

      const id = harness.queue.list()[0]!.id;
      await harness.queue.submitAnswer(id, { answers: [{ id: 'q1', selected: ['继续'] }] });
      assert.deepEqual(await outcomePromise, { answers: [{ id: 'q1', selected: ['继续'] }] });
      assert.equal(downstream.seen?.signal?.aborted, true, '桌宠作答后接力 signal 应取消');
      assert.equal(controller.signal.aborted, false);
    } finally {
      await teardownHarness(harness);
    }
  });

  it('阻塞超时提问：holdTimeout 经提供的 userQuestions 服务转发，外部取消后 continued 续答走真实服务', async () => {
    const agent: HostAgentLike = { id: 'agent-live', session: { header: { id: 'sess-4', title: '长任务' } } };
    const harness = await makeBridgeHarness(new Map([['sess-4', agent]]));
    try {
      const ac = new AbortController();
      const request = {
        agent,
        questions: plainQuestions(),
        signal: ac.signal,
        timeout: { id: 'to-1' },
      } as unknown as AskUserQuestionRequestEvent;
      const outcomePromise = harness.ctx.events.waterfall(
        'user-questions/request',
        request,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      const blockingId = harness.queue.list()[0]!.id;
      assert.equal(harness.queue.holdTimeout(blockingId), true, 'holdTimeout 应转发到提供的 userQuestions 服务');
      assert.equal(harness.holdCalls.length, 1);
      assert.equal(harness.holdCalls[0]!.id, 'to-1');
      const heldItem = harness.queue.list()[0];
      assert.ok(heldItem && heldItem.kind === 'question' && heldItem.timeoutHeld, '队列条目应记录 timeoutHeld');

      ac.abort();
      await assert.rejects(outcomePromise);
      assert.equal(harness.queue.list().length, 0);

      harness.questions.registerContinued('sess-4', 'call-99', plainQuestions());
      assert.equal(harness.queue.list().length, 1);
      const continuedItem = harness.queue.list()[0]!;
      assert.equal(continuedItem.kind, 'question');
      if (continuedItem.kind === 'question') assert.equal(continuedItem.mode, 'continued');
      const res = await harness.queue.submitAnswer(continuedItem.id, {
        answers: [{ id: 'q1', selected: ['继续'] }],
      });
      assert.equal(res.ok, true);
      assert.equal(harness.answerCalls.length, 1);
      assert.equal(harness.answerCalls[0]!.callId, 'call-99');
      assert.deepEqual(harness.answerCalls[0]!.answer, { answers: [{ id: 'q1', selected: ['继续'] }] });
      assert.equal(harness.queue.list().length, 0);
    } finally {
      await teardownHarness(harness);
    }
  });
});
