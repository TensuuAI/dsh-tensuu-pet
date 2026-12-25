import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
  QuestionTimeoutId,
} from '@deepseek-ai/dsh-user-questions/types';
import type { HostAgentLike, HostContext, HostLogger } from '../context.ts';
import { InteractionQueue } from './queue.ts';
import { registerQuestionsBridge } from './questions-bridge.ts';

type QuestionHandler = (
  request: AskUserQuestionRequestEvent,
  next: () => Promise<AskUserQuestionAnswer>,
) => Promise<AskUserQuestionAnswer>;

const noopLogger: HostLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function makeFakeCtx(liveAgents: Map<string, HostAgentLike> = new Map()) {
  let handler: QuestionHandler | null = null;
  let prepended = false;
  const holdCalls: Array<{ agent: unknown; id: QuestionTimeoutId }> = [];
  const answerCalls: Array<{ agent: unknown; callId: string; answer: AskUserQuestionAnswer }> = [];
  const services = new Map<string, unknown>([
    ['agents', { get: (sid: string) => liveAgents.get(sid) }],
    [
      'userQuestions',
      {
        holdTimeout: (agent: unknown, id: QuestionTimeoutId) => {
          holdCalls.push({ agent, id });
          return true;
        },
        answer: (agent: unknown, callId: string, answer: AskUserQuestionAnswer) => {
          answerCalls.push({ agent, callId, answer });
          return true;
        },
      },
    ],
  ]);

  const ctx = {
    on: (_event: string, listener: QuestionHandler, options?: { prepend?: boolean }) => {
      prepended = options?.prepend === true;
      handler = listener;
      return () => {
        handler = null;
      };
    },
    effect: (fn: () => void | (() => void)) => fn() ?? (() => undefined),
    get: <T>(name: string) => services.get(name) as T | undefined,
  } as unknown as HostContext;

  return {
    ctx,
    holdCalls,
    answerCalls,
    isPrepended: () => prepended,
    getHandler: () => {
      if (!handler) throw new Error('handler not registered');
      return handler;
    },
  };
}

function makeQuestions(): AskUserQuestionItem[] {
  return [
    {
      id: 'q1',
      question: '确认继续？',
      options: [{ label: '继续' }, { label: '取消' }],
    },
  ];
}

describe('QuestionsBridge', () => {
  it('prepends waterfall listener and lets desktop pet win the race against DSH Web UI', async () => {
    const { ctx, getHandler, isPrepended } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    const notified: unknown[] = [];
    registerQuestionsBridge({ ctx, queue, logger: noopLogger, onNotify: (f) => notified.push(f) });

    assert.equal(isPrepended(), true);
    const request = {
      agent: { session: { header: { id: 'sess-1', title: '重构任务' } } },
      questions: makeQuestions(),
      signal: new AbortController().signal,
    } as unknown as AskUserQuestionRequestEvent;

    const racePromise = getHandler()(request, () => new Promise<AskUserQuestionAnswer>(() => undefined));
    assert.equal(queue.list().length, 1);
    assert.equal(notified.length, 1);

    const id = queue.list()[0]!.id;
    const submit = await queue.submitAnswer(id, { answers: [{ id: 'q1', selected: ['继续'] }] });
    assert.deepEqual(submit, { ok: true, id });
    assert.deepEqual(await racePromise, { answers: [{ id: 'q1', selected: ['继续'] }] });
    assert.equal(queue.list().length, 0);
  });

  it('clears desktop queue when DSH Web UI answers first', async () => {
    const { ctx, getHandler } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    registerQuestionsBridge({ ctx, queue, logger: noopLogger, onNotify: () => undefined });

    let resolveWeb!: (ans: AskUserQuestionAnswer) => void;
    const request = {
      agent: { session: { header: { id: 'sess-2' } } },
      questions: makeQuestions(),
      signal: new AbortController().signal,
    } as unknown as AskUserQuestionRequestEvent;

    const racePromise = getHandler()(
      request,
      () =>
        new Promise<AskUserQuestionAnswer>((resolve) => {
          resolveWeb = resolve;
        }),
    );

    await Promise.resolve();
    assert.equal(queue.list().length, 1);
    resolveWeb({ answers: [{ id: 'q1', selected: ['取消'] }] });
    assert.deepEqual(await racePromise, { answers: [{ id: 'q1', selected: ['取消'] }] });
    assert.equal(queue.list().length, 0);
  });

  it('ignores NO_PROVIDER from next() when no Web UI is connected and waits for desktop pet', async () => {
    const { ctx, getHandler } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    registerQuestionsBridge({ ctx, queue, logger: noopLogger, onNotify: () => undefined });

    const request = {
      agent: { session: { header: { id: 'sess-3' } } },
      questions: makeQuestions(),
      signal: new AbortController().signal,
    } as unknown as AskUserQuestionRequestEvent;

    const noProviderError = Object.assign(new Error('no web client'), { code: 'NO_PROVIDER' });
    const racePromise = getHandler()(request, () => Promise.reject(noProviderError));

    await Promise.resolve();
    assert.equal(queue.list().length, 1);

    const id = queue.list()[0]!.id;
    await queue.submitAnswer(id, { answers: [{ id: 'q1', selected: ['继续'] }] });
    assert.deepEqual(await racePromise, { answers: [{ id: 'q1', selected: ['继续'] }] });
  });

  it('forwards holdTimeout and supports answering continued questions via ctx.userQuestions.answer', async () => {
    const agent: HostAgentLike = { session: { header: { id: 'sess-4', title: '长任务' } } };
    const { ctx, getHandler, holdCalls, answerCalls } = makeFakeCtx(new Map([['sess-4', agent]]));
    const queue = new InteractionQueue(() => undefined);
    const bridge = registerQuestionsBridge({ ctx, queue, logger: noopLogger, onNotify: () => undefined });

    const ac = new AbortController();
    const request = {
      agent,
      questions: makeQuestions(),
      signal: ac.signal,
      timeout: { id: 'to-1' as QuestionTimeoutId },
    } as unknown as AskUserQuestionRequestEvent;

    const racePromise = getHandler()(request, () => new Promise<AskUserQuestionAnswer>(() => undefined));
    const blockingId = queue.list()[0]!.id;
    assert.equal(queue.holdTimeout(blockingId), true);
    assert.equal(holdCalls.length, 1);
    assert.equal(holdCalls[0]!.id, 'to-1');

    ac.abort();
    await assert.rejects(racePromise);
    assert.equal(queue.list().length, 0);

    bridge.registerContinued('sess-4', 'call-99', makeQuestions());
    assert.equal(queue.list().length, 1);
    const continuedItem = queue.list()[0]!;
    assert.equal(continuedItem.kind, 'question');
    if (continuedItem.kind === 'question') {
      assert.equal(continuedItem.mode, 'continued');
    }

    const res = await queue.submitAnswer(continuedItem.id, { answers: [{ id: 'q1', selected: ['继续'] }] });
    assert.equal(res.ok, true);
    assert.equal(answerCalls.length, 1);
    assert.equal(answerCalls[0]!.callId, 'call-99');
    assert.equal(queue.list().length, 0);
  });
});
