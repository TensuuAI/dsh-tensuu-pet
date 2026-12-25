/**
 * 真实 Cordis Context 集成验证：`inject: []` 插件在宿主服务缺失与就绪两种形态下的可选服务读取。
 *
 * 覆盖：未注入服务在插件 fiber 内属性直读必须抛错、`resolveHostService` 查不到返回 undefined；
 * 无标题提问与审批经真实事件瀑布流入队、桌面作答收敛并清空；宿主提供 sessions 后标题经
 * 注册表解析；continued 提问经真实提供的 userQuestions/agents 完成续答；已取消请求直接收敛。
 * 运行：node --experimental-strip-types --test scripts/verify-cordis-optional-services.mjs
 * @module scripts/verify-cordis-optional-services.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { registerApprovalBridge } from '../src/host/interaction/approval-bridge.ts';
import { registerQuestionsBridge } from '../src/host/interaction/questions-bridge.ts';
import { resolveHostService } from '../src/host/context.ts';
import { InteractionQueue } from '../src/host/interaction/queue.ts';

/** 宿主根上下文：内置 logger 挂一条日志 exporter；其余宿主服务按场景按需 provide。 */
function makeHostRoot() {
  const ctx = new Context();
  const logs = [];
  const disposeExporter = ctx.logger.exporter({
    export: (message) => {
      logs.push(`${message.name} ${message.type} ${message.args.join(' ')}`);
    },
  });
  return { ctx, logs, disposeExporter };
}

/** 在真实插件 fiber 内注册两座桥接；等待 fiber 激活后监听器才可用。 */
async function startBridges(ctx, queue) {
  const questions = [];
  const approvals = [];
  let questionsBridge;
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-bridges-under-test',
    inject: [],
    apply: (scope) => {
      assert.throws(
        () => scope.sessions,
        /cannot get property "sessions" without inject/,
        '插件 fiber 内未注入服务属性直读应抛错',
      );
      assert.equal(resolveHostService(scope, 'sessions'), undefined);
      const logger = scope.logger('verify-cordis-optional-services');
      questionsBridge = registerQuestionsBridge({
        ctx: scope,
        queue,
        logger,
        onNotify: (frame) => questions.push(frame),
      });
      registerApprovalBridge({
        ctx: scope,
        queue,
        logger,
        onNotify: (frame) => approvals.push(frame),
      });
    },
  });
  await fiber;
  return { questions, approvals, questionsBridge, fiber };
}

/** 卸载桥接 fiber 与日志 exporter，不留事件句柄。 */
async function teardown(ctx, fiber, disposeExporter) {
  await fiber.dispose();
  disposeExporter();
  await Promise.resolve();
}

/** 无标题会话的 user-questions/request 载荷（exit_plan_mode 同形态）。 */
function questionRequest(sessionId, questions, signal, overrides = {}) {
  return {
    agent: { session: { header: { id: sessionId } } },
    questions,
    signal,
    ...overrides,
  };
}

/** approval/request 载荷。 */
function approvalRequest(sessionId, signal) {
  return {
    agent: { session: { header: { id: sessionId } } },
    toolName: 'write',
    reason: '写入文件',
    signal,
  };
}

describe('Cordis optional service access (real runtime)', () => {
  it('untitled question rides a real waterfall, desktop answer settles it, queue drains', async () => {
    const { ctx, logs, disposeExporter } = makeHostRoot();
    const queue = new InteractionQueue(() => undefined);
    const { fiber } = await startBridges(ctx, queue);
    try {
      const outcomePromise = ctx.events.waterfall(
        'user-questions/request',
        questionRequest(
          'sess-untitled',
          [{ id: 'q1', question: '确认继续？', options: [{ label: 'Approve' }, { label: 'Keep planning' }] }],
          new AbortController().signal,
        ),
        () => new Promise(() => undefined),
      );
      assert.equal(queue.list().length, 1);
      assert.equal(queue.list()[0].sessionTitle, null);
      const id = queue.list()[0].id;
      const submit = await queue.submitAnswer(id, { answers: [{ id: 'q1', selected: ['Approve'] }] });
      assert.deepEqual(submit, { ok: true, id });
      assert.deepEqual(await outcomePromise, { answers: [{ id: 'q1', selected: ['Approve'] }] });
      assert.equal(queue.list().length, 0);
      assert.equal(
        logs.some((line) => line.includes('without inject')),
        false,
        '无标题路径不应产生 inject 错误日志',
      );
    } finally {
      await teardown(ctx, fiber, disposeExporter);
    }
  });

  it('untitled approval keeps waiting under a real waterfall and settles from the desktop', async () => {
    const { ctx, disposeExporter } = makeHostRoot();
    const queue = new InteractionQueue(() => undefined);
    const { fiber } = await startBridges(ctx, queue);
    try {
      const outcomePromise = ctx.events.waterfall(
        'approval/request',
        approvalRequest('sess-approval', new AbortController().signal),
        () => new Promise(() => undefined),
      );
      await Promise.resolve();
      assert.equal(queue.list().length, 1);
      assert.equal(queue.list()[0].sessionTitle, null);
      const id = queue.list()[0].id;
      const decided = await queue.submitApproval(id, 'allowed-once');
      assert.deepEqual(decided, { ok: true, id });
      assert.equal(await outcomePromise, 'allowed-once');
      assert.equal(queue.list().length, 0);
    } finally {
      await teardown(ctx, fiber, disposeExporter);
    }
  });

  it('resolves session titles through the registry once the host provides sessions', async () => {
    const { ctx, disposeExporter } = makeHostRoot();
    const queue = new InteractionQueue(() => undefined);
    const { fiber } = await startBridges(ctx, queue);
    try {
      ctx.provide('sessions', { get: (id) => ({ header: { id, title: `标题-${id}` } }) });
      let releaseInner;
      const outcomePromise = ctx.events.waterfall(
        'user-questions/request',
        questionRequest(
          'sess-titled',
          [{ id: 'q1', question: '继续？', options: [{ label: '是' }] }],
          new AbortController().signal,
        ),
        () =>
          new Promise((resolve) => {
            releaseInner = resolve;
          }),
      );
      await Promise.resolve();
      assert.equal(queue.list().length, 1);
      assert.equal(queue.list()[0].sessionTitle, '标题-sess-titled');
      queue.remove(queue.list()[0].id);
      releaseInner(undefined);
      assert.deepEqual(await outcomePromise, undefined);
      assert.equal(queue.list().length, 0);
    } finally {
      await teardown(ctx, fiber, disposeExporter);
    }
  });

  it('continued question answers through really provided userQuestions and agents', async () => {
    const { ctx, disposeExporter } = makeHostRoot();
    const queue = new InteractionQueue(() => undefined);
    const answerCalls = [];
    const liveAgent = { session: { header: { id: 'sess-live' } } };
    ctx.provide('agents', { get: (sid) => (sid === 'sess-live' ? liveAgent : undefined) });
    ctx.provide('userQuestions', {
      answer: (agent, callId, answer) => {
        answerCalls.push({ agent, callId, answer });
        return answer.answers[0].selected[0] === '取消';
      },
      holdTimeout: () => true,
    });
    const { questions, questionsBridge, fiber } = await startBridges(ctx, queue);
    try {
      const ac = new AbortController();
      const outcomePromise = ctx.events.waterfall(
        'user-questions/request',
        questionRequest(
          'sess-live',
          [{ id: 'q1', question: '确认继续？', options: [{ label: '继续' }, { label: '取消' }] }],
          ac.signal,
          { wait: { callId: 'call-real' }, timeout: { id: 'to-real' } },
        ),
        () => new Promise(() => undefined),
      );
      assert.equal(queue.list().length, 1);
      assert.equal(queue.holdTimeout(queue.list()[0].id), true);
      ac.abort();
      await assert.rejects(outcomePromise);
      assert.equal(queue.list().length, 0);

      questionsBridge.registerContinued('sess-live', 'call-real', [
        { id: 'q1', question: '确认继续？', options: [{ label: '继续' }, { label: '取消' }] },
      ]);
      assert.equal(queue.list().length, 1);
      const continued = queue.list()[0];
      assert.equal(continued.kind, 'question');
      assert.equal(continued.mode, 'continued');
      assert.equal(continued.sessionTitle, null);
      const result = await queue.submitAnswer(continued.id, { answers: [{ id: 'q1', selected: ['取消'] }] });
      assert.deepEqual(result, { ok: true, id: continued.id });
      assert.equal(answerCalls.length, 1);
      assert.equal(answerCalls[0].callId, 'call-real');
      assert.equal(answerCalls[0].agent, liveAgent);
      assert.equal(queue.list().length, 0);
      assert.ok(questions.length >= 1, '提问路径应发出通知帧');
    } finally {
      await teardown(ctx, fiber, disposeExporter);
    }
  });

  it('aborted requests settle immediately without touching services', async () => {
    const { ctx, disposeExporter } = makeHostRoot();
    const queue = new InteractionQueue(() => undefined);
    const { fiber } = await startBridges(ctx, queue);
    try {
      const approvalOutcome = await ctx.events.waterfall(
        'approval/request',
        approvalRequest('sess-abort', AbortSignal.abort()),
        async () => 'cancelled',
      );
      assert.equal(approvalOutcome, 'cancelled');
      assert.equal(queue.list().length, 0);

      await assert.rejects(
        ctx.events.waterfall(
          'user-questions/request',
          questionRequest(
            'sess-abort',
            [{ id: 'q1', question: '确认继续？', options: [{ label: '是' }] }],
            AbortSignal.abort(),
          ),
          async () => {
            throw new Error('next must not be reached');
          },
        ),
        /aborted/i,
      );
      assert.equal(queue.list().length, 0);
    } finally {
      await teardown(ctx, fiber, disposeExporter);
    }
  });

  it('plugin fiber reading an un-injected service rejects with the inject error', async () => {
    const { ctx, disposeExporter } = makeHostRoot();
    const rawPlugin = {
      name: 'raw-access-fixture',
      inject: [],
      apply: (scope) => {
        void scope.sessions;
      },
    };
    try {
      await assert.rejects(async () => {
        await ctx.registry.plugin(rawPlugin);
      }, /cannot get property "sessions" without inject/);
      assert.equal(resolveHostService(ctx, 'sessions'), undefined);
    } finally {
      ctx.registry.delete(rawPlugin);
      disposeExporter();
    }
  });
});
