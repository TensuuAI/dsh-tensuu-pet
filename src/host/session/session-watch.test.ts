import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import type { NotifyFrame } from '../../shared/notify.ts';
import type { HostContext, HostSessionLike } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import type { QuestionsBridge } from '../interaction/questions-bridge.ts';
import { registerSessionWatch } from './session-watch.ts';
import { summarizeToolCall } from './tool-detail.ts';
import { WorkStatusStore } from './work-status-store.ts';

type SessionListener = (session: HostSessionLike, event: Record<string, unknown>) => void;

function makeWatchHarness() {
  let onSession: SessionListener | null = null;
  const ctx = {
    on: (event: string, listener: SessionListener) => {
      if (event === 'session/event') onSession = listener;
      return () => undefined;
    },
    effect: (fn: () => void | (() => void)) => fn() ?? (() => undefined),
  } as unknown as HostContext;

  const workStatus = new WorkStatusStore();
  const queue = new InteractionQueue(() => undefined);
  const continuedCalls: Array<{ sessionId: string; callId: string; questions: readonly AskUserQuestionItem[] }> = [];
  const settledCalls: Array<{ sessionId: string; callId: string }> = [];
  const questionsBridge: QuestionsBridge = {
    registerContinued: (sessionId, callId, questions) => continuedCalls.push({ sessionId, callId, questions }),
    settleContinued: (sessionId, callId) => settledCalls.push({ sessionId, callId }),
  };
  const notified: NotifyFrame[] = [];

  registerSessionWatch({
    ctx,
    workStatus,
    queue,
    questionsBridge,
    isAutomationSilent: () => true,
    onWorkStatusChange: () => undefined,
    onNotify: (frame) => notified.push(frame),
    completionSettleMs: 10,
    terminalTtlMs: 5000,
  });

  return {
    workStatus,
    continuedCalls,
    settledCalls,
    notified,
    emit: (session: HostSessionLike, event: Record<string, unknown>) => {
      if (!onSession) throw new Error('session listener missing');
      onSession(session, event);
    },
  };
}

describe('SessionWatch & ToolDetail', () => {
  it('summarizes tool calls cleanly without leaking secrets', () => {
    assert.equal(
      summarizeToolCall({ data: { name: 'edit', arguments: '{"path":"/repo/src/router.ts","old_string":"SECRET"}' } }),
      '修改 router.ts',
    );
    assert.equal(
      summarizeToolCall({ data: { name: 'bash', arguments: '{"command":"git status --short"}' } }),
      '检查 Git 状态',
    );
  });

  it('tracks 6-tier work status and emits done notification after settle', async () => {
    const h = makeWatchHarness();
    const session: HostSessionLike = { header: { id: 's1', title: '修 Bug' } };

    h.emit(session, { type: 'turn/start', seq: 1 });
    h.emit(session, { type: 'user/message', seq: 2, data: {} });
    assert.equal(h.workStatus.snapshot().state, 'thinking');

    h.emit(session, {
      type: 'tool/call',
      seq: 3,
      data: { name: 'read', callId: 'c1', arguments: '{"path":"/a/b/index.ts"}' },
    });
    assert.equal(h.workStatus.snapshot().state, 'working');
    assert.equal(h.workStatus.snapshot().task, '读取 index.ts');

    h.emit(session, { type: 'tool/result', seq: 4, data: { callId: 'c1' } });
    assert.equal(h.workStatus.snapshot().state, 'result');

    h.emit(session, {
      type: 'assistant/message',
      seq: 5,
      data: { message: { content: [{ type: 'text', text: '修复完成并通过测试。' }] } },
    });
    h.emit(session, { type: 'turn/end', seq: 6, data: { reason: { kind: 'completed' } } });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(h.workStatus.snapshot().state, 'success');
    assert.equal(h.notified.length, 1);
    assert.equal(h.notified[0]!.kind, 'done');
  });

  it('ignores subagent and scheduled automation sessions', () => {
    const h = makeWatchHarness();
    h.emit({ header: { id: 'sub', origin: 'subagent' } }, { type: 'tool/call', seq: 1, data: { name: 'read' } });
    assert.equal(h.workStatus.snapshot().state, null);

    const sched: HostSessionLike = { header: { id: 'auto' } };
    h.emit(sched, { type: 'turn/start', seq: 1 });
    h.emit(sched, { type: 'user/message', seq: 2, data: { source: { kind: 'schedule' } } });
    h.emit(sched, { type: 'tool/call', seq: 3, data: { name: 'bash' } });
    assert.equal(h.workStatus.snapshot().state, null);
  });

  it('registers continued question when ask_user_question returns pending:true and settles on reply', () => {
    const h = makeWatchHarness();
    const session: HostSessionLike = { header: { id: 's-q', title: '确认方案' } };
    const args = JSON.stringify({
      questions: [{ id: 'q1', question: '同意方案吗？', options: [{ label: '同意' }] }],
    });

    h.emit(session, {
      type: 'tool/call',
      seq: 1,
      data: { name: 'ask_user_question', callId: 'call-1', arguments: args },
    });
    assert.equal(h.workStatus.snapshot().state, 'waiting');

    h.emit(session, {
      type: 'tool/result',
      seq: 2,
      data: {
        callId: 'call-1',
        message: { content: [{ type: 'text', text: JSON.stringify({ pending: true }) }] },
      },
    });
    assert.equal(h.continuedCalls.length, 1);
    assert.equal(h.continuedCalls[0]!.callId, 'call-1');

    h.emit(session, {
      type: 'user/message',
      seq: 3,
      data: { source: { kind: 'user-question-reply', callId: 'call-1' } },
    });
    assert.deepEqual(h.settledCalls, [{ sessionId: 's-q', callId: 'call-1' }]);
  });

  it('shows the current session todo when no tool is running', () => {
    const h = makeWatchHarness();
    const session: HostSessionLike = { header: { id: 'todo-1', title: '整理待办' } };
    h.emit(session, { type: 'turn/start', seq: 1 });
    h.emit(session, { type: 'user/message', seq: 2, data: {} });
    h.emit(session, {
      type: 'todo/write',
      seq: 3,
      data: {
        todos: [
          { status: 'completed', content: '已完成项' },
          { status: 'in_progress', content: '核对发布说明' },
        ],
      },
    });
    assert.equal(h.workStatus.snapshot().task, '核对发布说明');

    h.emit(session, {
      type: 'tool/call',
      seq: 4,
      data: { name: 'read', callId: 'c-todo', arguments: '{"path":"/a/readme.md"}' },
    });
    assert.equal(h.workStatus.snapshot().task, '读取 readme.md');

    h.emit(session, { type: 'tool/result', seq: 5, data: { callId: 'c-todo' } });
    assert.equal(h.workStatus.snapshot().task, '核对发布说明');
  });

  it('clears a stuck working state after the stale watchdog window', async () => {
    let onSession: SessionListener | null = null;
    const ctx = {
      on: (event: string, listener: SessionListener) => {
        if (event === 'session/event') onSession = listener;
        return () => undefined;
      },
      effect: (fn: () => void | (() => void)) => fn() ?? (() => undefined),
    } as unknown as HostContext;
    const workStatus = new WorkStatusStore();
    const queue = new InteractionQueue(() => undefined);
    registerSessionWatch({
      ctx,
      workStatus,
      queue,
      questionsBridge: {
        registerContinued: () => undefined,
        settleContinued: () => undefined,
      },
      isAutomationSilent: () => false,
      onWorkStatusChange: () => undefined,
      onNotify: () => undefined,
      staleMs: 30,
      watchdogTickMs: 15,
    });
    const session: HostSessionLike = { header: { id: 'stuck', title: '卡住' } };
    const emit = onSession as SessionListener | null;
    if (!emit) throw new Error('session listener missing');
    emit(session, { type: 'tool/call', seq: 1, data: { name: 'read', callId: 'c1' } });
    emit(session, { type: 'tool/result', seq: 2, data: { callId: 'c1' } });
    assert.equal(workStatus.snapshot().state, 'result');
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(workStatus.snapshot().state, null);
  });
});
