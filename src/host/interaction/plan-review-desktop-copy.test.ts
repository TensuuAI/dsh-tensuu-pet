/**
 * plan-review 桌面展示副本集成测试：用真实 Cordis `Context` 在插件 fiber 内装配生产桥接，
 * 用 DSH plan-mode 的真实英文 plan-review 请求驱动 `ctx.events.waterfall`，
 * 验证桌面队列、气泡文案的中文展示、答案还原协议值、原始请求对象不变与未知文案保留。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/plan-review-desktop-copy
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
} from '@deepseek-ai/dsh-user-questions/types';
import { humanTodoBubbleText } from './human-todo-text.ts';
import { InteractionQueue } from './queue.ts';
import { planReviewDesktopQuestions, restoreAnswerLabels } from './plan-review-desktop-copy.ts';
import type { PendingQuestionItem } from '../../shared/interaction.ts';
import type { HostContext } from '../context.ts';
import { registerQuestionsBridge } from './questions-bridge.ts';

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

/** 真实 Cordis 桥接装配句柄。 */
interface BridgeHarness {
  readonly ctx: Context;
  readonly fiber: ReturnType<Context['registry']['plugin']>;
  readonly queue: InteractionQueue;
}

/** 在真实插件 fiber 内按生产入口装配；await fiber 后监听器才可用。 */
async function makeBridgeHarness(): Promise<BridgeHarness> {
  const ctx = new Context();
  const queue = new InteractionQueue(() => undefined);
  const fiber = ctx.registry.plugin({
    name: 'tensuu-pet-plan-review-copy-under-test',
    inject: [],
    apply: (scope) => {
      registerQuestionsBridge({
        ctx: scope as unknown as HostContext,
        queue,
        logger: scope.logger('plan-review-copy-test'),
        onNotify: () => undefined,
      });
    },
  });
  await fiber;
  return { ctx, fiber, queue };
}

/** 卸载 fiber 并释放队列定时器，保证测试进程可退出。 */
async function teardownHarness(harness: BridgeHarness): Promise<void> {
  await harness.fiber.dispose();
  harness.queue.dispose();
}

/** 挂起一条 plan-review 请求并返回竞速 Promise 与入队条目。 */
async function suspendPlanReview(
  harness: BridgeHarness,
  questions: readonly AskUserQuestionItem[],
): Promise<{ outcome: Promise<AskUserQuestionAnswer>; item: PendingQuestionItem }> {
  const outcome = harness.ctx.events.waterfall(
    'user-questions/request',
    { questions: [...questions], signal: new AbortController().signal } as AskUserQuestionRequestEvent,
    () => new Promise<AskUserQuestionAnswer>(() => undefined),
  );
  await Promise.resolve();
  const item = harness.queue.list()[0];
  assert.ok(item && item.kind === 'question', '提问应已入队');
  return { outcome, item };
}

describe('plan-review 桌面展示副本（真实 Cordis 瀑布流）', () => {
  it('入队后队列题目与气泡文案为中文，且不含固定英文原文', async () => {
    const harness = await makeBridgeHarness();
    try {
      const { item, outcome } = await suspendPlanReview(harness, planReviewEnglishQuestions());
      void outcome;
      const header = item.questions[0]?.header ?? '';
      const question = item.questions[0]?.question ?? '';
      assert.equal(header, '计划待审');
      assert.equal(question, '同意执行这份计划并退出计划模式？');
      assert.equal(item.questions[0]?.options?.[0]?.label, '同意执行');
      assert.equal(item.questions[0]?.options?.[1]?.label, '继续规划');
      assert.equal(
        item.questions[0]?.options?.[0]?.description,
        '退出计划模式，从下一步开始执行这份计划。',
        '固定英文选项描述应翻译为中文',
      );
      assert.equal(
        item.questions[0]?.options?.[1]?.description,
        '留在计划模式；反馈会返回给模型。',
        '固定英文选项描述应翻译为中文',
      );
      assert.equal(item.questions[0]?.detail, '# Plan\n\n1. step one\n2. step two', 'plan 详情正文保持原样');
      assert.equal(item.questions[0]?.intent?.kind, 'plan-review');
      assert.equal(
        item.questions[0]?.intent && item.questions[0].intent.kind === 'plan-review'
          ? item.questions[0].intent.approve
          : '',
        '同意执行',
        'intent.approve 应同步为展示 label',
      );
      assert.equal(humanTodoBubbleText(item), '方案确认：同意执行这份计划并退出计划模式？');
    } finally {
      await teardownHarness(harness);
    }
  });

  it('提交“同意执行”后宿主收到原始协议值 selected:["Approve"]，原请求对象未被修改', async () => {
    const harness = await makeBridgeHarness();
    try {
      const originalQuestions = planReviewEnglishQuestions();
      const request = {
        questions: originalQuestions,
        signal: new AbortController().signal,
      } as AskUserQuestionRequestEvent;
      const outcome = harness.ctx.events.waterfall(
        'user-questions/request',
        request,
        () => new Promise<AskUserQuestionAnswer>(() => undefined),
      );
      await Promise.resolve();
      const item = harness.queue.list()[0];
      assert.ok(item && item.kind === 'question');

      assert.deepEqual(
        await harness.queue.submitAnswer(item.id, {
          answers: [{ id: 'approve-plan', selected: ['同意执行'] }],
        }),
        { ok: true, id: item.id },
      );
      assert.deepEqual(
        await outcome,
        { answers: [{ id: 'approve-plan', selected: ['Approve'] }] },
        '宿主必须收到原始协议值',
      );
      assert.equal(request.questions[0]?.header, 'Plan review', '原请求对象保持英文');
      assert.equal(request.questions[0]?.options?.[0]?.label, 'Approve');
      assert.equal(
        request.questions[0]?.options?.[0]?.description,
        'Leave plan mode; the plan is carried out from the next step.',
        '原请求对象的英文描述保持不变',
      );
      assert.equal(
        request.questions[0]?.intent && request.questions[0].intent.kind === 'plan-review'
          ? request.questions[0].intent.approve
          : '',
        'Approve',
      );
    } finally {
      await teardownHarness(harness);
    }
  });

  it('提交“继续规划”加自定义反馈后宿主收到原始 Keep planning 与 custom', async () => {
    const harness = await makeBridgeHarness();
    try {
      const { item, outcome } = await suspendPlanReview(harness, planReviewEnglishQuestions());
      assert.deepEqual(
        await harness.queue.submitAnswer(item.id, {
          answers: [{ id: 'approve-plan', selected: ['继续规划'], custom: '第二段拆成两次提交' }],
        }),
        { ok: true, id: item.id },
      );
      assert.deepEqual(await outcome, {
        answers: [{ id: 'approve-plan', selected: ['Keep planning'], custom: '第二段拆成两次提交' }],
      });
    } finally {
      await teardownHarness(harness);
    }
  });

  it('未知英文或已中文文案不被覆盖：非 DSH 固定字符串的 plan-review 保持原样', async () => {
    const harness = await makeBridgeHarness();
    try {
      const questions: AskUserQuestionItem[] = [
        {
          id: 'custom-plan',
          question: '采用这版部署方案吗？',
          header: '发布确认',
          detail: '详情由模型撰写，保持原样。',
          options: [{ label: '同意' }, { label: '再改改' }],
          intent: { kind: 'plan-review', approve: '同意' },
        },
      ];
      const { item } = await suspendPlanReview(harness, questions);
      assert.equal(item.questions[0]?.question, '采用这版部署方案吗？');
      assert.equal(item.questions[0]?.header, '发布确认');
      assert.equal(item.questions[0]?.options?.[0]?.label, '同意');
      assert.equal(item.questions[0]?.options?.[1]?.label, '再改改');
      assert.equal(
        humanTodoBubbleText(item),
        '方案确认：采用这版部署方案吗？',
        '已中文的 plan-review 气泡取本地化题面',
      );
      const id = item.id;
      assert.deepEqual(await harness.queue.submitAnswer(id, { answers: [{ id: 'custom-plan', selected: ['同意'] }] }), {
        ok: true,
        id,
      });
    } finally {
      await teardownHarness(harness);
    }
  });
});

describe('plan-review 展示副本纯函数', () => {
  it('无可翻译内容的普通题目返回原列表引用，还原函数恒等', () => {
    const questions: AskUserQuestionItem[] = [
      { id: 'plain', question: '选择运行环境？', options: [{ label: '本机' }, { label: '容器' }] },
    ];
    const copy = planReviewDesktopQuestions(questions);
    assert.strictEqual(copy.questions, questions);
    assert.equal(copy.restoreLabel('plain', '本机'), '本机');
  });

  it('英文 plan-review 未传 restoreLabel 映射上下文时按题目反查还原', () => {
    const questions = planReviewEnglishQuestions();
    const copy = planReviewDesktopQuestions(questions);
    assert.notStrictEqual(copy.questions, questions, '英文 plan-review 应产生展示副本');
    assert.equal(copy.restoreLabel('approve-plan', '同意执行'), 'Approve');
    assert.equal(copy.restoreLabel('approve-plan', '继续规划'), 'Keep planning');
    assert.equal(copy.restoreLabel('approve-plan', '未知'), '未知');
  });

  it('展示 label 与原始 label 重名时放弃选项本地化，题面翻译保留', () => {
    const questions: AskUserQuestionItem[] = [
      {
        id: 'mixed',
        question: 'Approve this plan and leave plan mode?',
        header: 'Plan review',
        detail: 'd',
        options: [{ label: 'Approve' }, { label: '同意执行' }],
        intent: { kind: 'plan-review', approve: 'Approve' },
      },
    ];
    const copy = planReviewDesktopQuestions(questions);
    assert.deepEqual(
      copy.questions[0]?.options?.map((option) => option.label),
      ['Approve', '同意执行'],
    );
    assert.equal(copy.restoreLabel('mixed', '同意执行'), '同意执行');
    assert.equal(copy.questions[0]?.header, '计划待审');
  });

  it('restoreAnswerLabels 只还原命中题目 id 的展示 label', () => {
    const questions = planReviewEnglishQuestions();
    const copy = planReviewDesktopQuestions(questions);
    const restored = restoreAnswerLabels(copy, {
      answers: [
        { id: 'approve-plan', selected: ['继续规划'], custom: '先补文档' },
        { id: 'other', selected: ['未知 label'] },
      ],
    });
    assert.deepEqual(restored.answers[0], { id: 'approve-plan', selected: ['Keep planning'], custom: '先补文档' });
    assert.deepEqual(restored.answers[1], { id: 'other', selected: ['未知 label'] });
  });
});
