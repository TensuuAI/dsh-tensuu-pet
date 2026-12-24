import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';
import type { HostContext, HostLogger } from '../context.ts';
import { registerApprovalBridge } from './approval-bridge.ts';
import { InteractionQueue } from './queue.ts';

type ApprovalHandler = (
  request: ApprovalRequestEvent,
  next: () => Promise<ApprovalOutcome>,
) => Promise<ApprovalOutcome>;

const noopLogger: HostLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function makeFakeCtx() {
  let handler: ApprovalHandler | null = null;
  let prepended = false;
  const ctx = {
    on: (_event: string, listener: ApprovalHandler, options?: { prepend?: boolean }) => {
      prepended = options?.prepend === true;
      handler = listener;
      return () => {
        handler = null;
      };
    },
    effect: (fn: () => void | (() => void)) => fn() ?? (() => undefined),
  } as unknown as HostContext;
  return {
    ctx,
    isPrepended: () => prepended,
    getHandler: () => {
      if (!handler) throw new Error('handler missing');
      return handler;
    },
  };
}

function makeApproval(sessionId: string): ApprovalRequestEvent {
  return {
    agent: { session: { header: { id: sessionId, title: '部署脚本' } } },
    toolName: 'bash',
    reason: '需要清理构建产物',
    signal: new AbortController().signal,
  } as unknown as ApprovalRequestEvent;
}

describe('ApprovalBridge', () => {
  it('resolves allowed-once when desktop approves first', async () => {
    const { ctx, getHandler, isPrepended } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    const notified: unknown[] = [];
    registerApprovalBridge({ ctx, queue, logger: noopLogger, onNotify: (f) => notified.push(f) });

    assert.equal(isPrepended(), true);
    const promise = getHandler()(makeApproval('s-1'), () => new Promise<ApprovalOutcome>(() => undefined));

    assert.equal(queue.list().length, 1);
    assert.equal(notified.length, 1);
    const id = queue.list()[0]!.id;

    const outcome = await queue.submitApproval(id, 'allowed-once');
    assert.deepEqual(outcome, { ok: true, id });
    assert.equal(await promise, 'allowed-once');
    assert.equal(queue.list().length, 0);
  });

  it('keeps waiting for desktop when next() returns unavailable (no Web UI connected)', async () => {
    const { ctx, getHandler } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    registerApprovalBridge({ ctx, queue, logger: noopLogger, onNotify: () => undefined });

    const promise = getHandler()(makeApproval('s-2'), () => Promise.resolve('unavailable'));

    await Promise.resolve();
    assert.equal(queue.list().length, 1);

    const id = queue.list()[0]!.id;
    await queue.submitApproval(id, 'rejected');
    assert.equal(await promise, 'rejected');
  });

  it('clears desktop queue when Web UI resolves first', async () => {
    const { ctx, getHandler } = makeFakeCtx();
    const queue = new InteractionQueue(() => undefined);
    registerApprovalBridge({ ctx, queue, logger: noopLogger, onNotify: () => undefined });

    let resolveWeb!: (d: ApprovalOutcome) => void;
    const promise = getHandler()(
      makeApproval('s-3'),
      () =>
        new Promise<ApprovalOutcome>((resolve) => {
          resolveWeb = resolve;
        }),
    );

    await Promise.resolve();
    assert.equal(queue.list().length, 1);
    resolveWeb('allowed-once');
    assert.equal(await promise, 'allowed-once');
    assert.equal(queue.list().length, 0);
  });
});
