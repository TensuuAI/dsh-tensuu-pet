import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import type { NotifyFrame } from '../../shared/notify.ts';
import type { HostContext, HostSessionLike } from '../context.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import type { QuestionsBridge } from '../interaction/questions-bridge.ts';
import { RootWorkflowStore } from './root-workflow-store.ts';
import { registerSessionWatch, settledEventToNotify } from './session-watch.ts';
import { summarizeToolCall } from './tool-detail.ts';

type SessionListener = (session: HostSessionLike, event: Record<string, unknown>) => void;
type AnyListener = (...args: unknown[]) => void;

function makeWatchHarness(settleMs = 20) {
  const listeners = new Map<string, AnyListener>();
  const ctx = {
    on: (event: string, listener: AnyListener) => {
      listeners.set(event, listener);
      return () => undefined;
    },
    effect: (fn: () => void | (() => void)) => fn() ?? (() => undefined),
  } as unknown as HostContext;

  const notified: NotifyFrame[] = [];
  const workflow = new RootWorkflowStore({
    settleMs,
    flashMs: 30,
    onSettled: (event) => {
      const frame = settledEventToNotify(event, `n_${event.generation}`);
      if (frame) notified.push(frame);
    },
  });
  const queue = new InteractionQueue(() => undefined);
  const continuedCalls: Array<{ sessionId: string; callId: string; questions: readonly AskUserQuestionItem[] }> = [];
  const settledCalls: Array<{ sessionId: string; callId: string }> = [];
  const questionsBridge: QuestionsBridge = {
    registerContinued: (sessionId, callId, questions) => continuedCalls.push({ sessionId, callId, questions }),
    settleContinued: (sessionId, callId) => settledCalls.push({ sessionId, callId }),
  };

  const watch = registerSessionWatch({
    ctx,
    workflow,
    queue,
    questionsBridge,
    isAutomationSilent: () => true,
    onWorkStatusChange: () => undefined,
    onNotify: (frame) => notified.push(frame),
    staleMs: 40,
    watchdogTickMs: 15,
  });

  return {
    watch,
    workflow,
    continuedCalls,
    settledCalls,
    notified,
    emit: (session: HostSessionLike, event: Record<string, unknown>) => {
      const onSession = listeners.get('session/event') as SessionListener | undefined;
      if (!onSession) throw new Error('session listener missing');
      onSession(session, event);
    },
    emitHost: (event: string, payload: unknown) => {
      const listener = listeners.get(event);
      if (!listener) throw new Error(`missing listener ${event}`);
      listener(payload);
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
    h.emit(session, { type: 'user/message', seq: 2, data: { source: { kind: 'user' } } });
    assert.equal(h.workflow.snapshot().state, 'thinking');

    h.emit(session, {
      type: 'tool/call',
      seq: 3,
      data: { name: 'read', callId: 'c1', arguments: '{"path":"/a/b/index.ts"}' },
    });
    assert.equal(h.workflow.snapshot().state, 'working');
    assert.equal(h.workflow.snapshot().task, '读取 index.ts');
    assert.equal(h.workflow.snapshot().runningCount, 1);

    h.emit(session, { type: 'tool/result', seq: 4, data: { callId: 'c1' } });
    assert.equal(h.workflow.snapshot().state, 'result');

    h.emit(session, {
      type: 'assistant/message',
      seq: 5,
      data: { message: { content: [{ type: 'text', text: '修复完成并通过测试。' }] } },
    });
    h.emit(session, { type: 'turn/end', seq: 6, data: { reason: { kind: 'completed' } } });
    assert.equal(h.workflow.snapshot().completedUnreadCount, 0);
    assert.equal(h.notified.length, 0);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().state, 'success');
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);
    assert.equal(h.notified.length, 1);
    assert.equal(h.notified[0]!.kind, 'done');
  });

  it('keeps the root running while a nested subagent is active and does not notify early', async () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 'root', title: '主会话' } };
    const child: HostSessionLike = {
      header: { id: 'child', origin: 'subagent', parentSession: 'root', delegationDepth: 1 },
    };
    const nested: HostSessionLike = {
      header: { id: 'nested', origin: 'subagent', parentSession: 'child', delegationDepth: 2 },
    };

    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emit(root, { type: 'user/message', seq: 2, data: { source: { kind: 'user' } } });
    h.emit(child, { type: 'turn/start', seq: 1 });
    h.emit(nested, { type: 'tool/call', seq: 1, data: { name: 'read', callId: 'n1' } });
    h.emit(root, { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().runningCount, 1);
    assert.equal(h.workflow.snapshot().completedUnreadCount, 0);
    assert.equal(h.notified.length, 0);

    h.emit(nested, { type: 'tool/result', seq: 2, data: { callId: 'n1' } });
    h.emit(nested, { type: 'turn/end', seq: 3, data: { reason: { kind: 'completed' } } });
    h.emit(child, { type: 'turn/end', seq: 2, data: { reason: { kind: 'completed' } } });
    h.emit(root, { type: 'user/message', seq: 4, data: { source: { kind: 'subagent-settled' } } });
    h.emit(root, { type: 'turn/start', seq: 5 });
    assert.equal(h.workflow.snapshot().runningCount, 1);
    assert.equal(h.notified.length, 0);

    h.emit(root, { type: 'turn/end', seq: 6, data: { reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);
    assert.equal(h.notified.length, 1);
  });

  it('pairs subagent, job, and workflow handles before allowing completion', async () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 'root-h', title: '并行' } };
    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emitHost('subagent/start', { runId: 'run-1', parentSessionId: 'root-h', id: 'child-h' });
    h.emit(root, { type: 'job/registered', seq: 2, data: { jobId: 'job-1', owner: 'root-h' } });
    h.emit(root, { type: 'tool-workflow/run-start', seq: 3, data: { runId: 'wf-1', name: 'flow' } });
    h.emit(root, { type: 'turn/end', seq: 4, data: { reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().runningCount, 1);
    assert.equal(h.notified.length, 0);

    h.emitHost('subagent/end', { runId: 'run-1', parentSessionId: 'root-h', id: 'child-h', stopReason: 'completed' });
    h.emit(root, { type: 'job/settled', seq: 5, data: { jobId: 'job-1' } });
    h.emit(root, { type: 'tool-workflow/run-end', seq: 6, data: { runId: 'wf-1', stopReason: 'completed' } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);
    assert.equal(h.notified.length, 1);
  });

  it('withdraws unread completion when the root is reactivated', async () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 're', title: '再唤醒' } };
    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emit(root, { type: 'turn/end', seq: 2, data: { reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);

    h.emit(root, { type: 'user/message', seq: 3, data: { source: { kind: 'agent-message', form: 'relay' } } });
    assert.equal(h.workflow.snapshot().completedUnreadCount, 0);
    assert.equal(h.workflow.snapshot().runningCount, 1);
    assert.equal(h.workflow.snapshot().roots[0]?.reactivated, true);
  });

  it('does not treat relay or schedule messages as user turns that clear unread', async () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 'src', title: '来源' } };
    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emit(root, { type: 'turn/end', seq: 2, data: { reason: { kind: 'completed' } } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);

    h.emit(root, { type: 'user/message', seq: 3, data: { source: { kind: 'schedule' } } });
    assert.equal(h.workflow.snapshot().completedUnreadCount, 1);

    h.emit(root, { type: 'user/message', seq: 4, data: { source: { kind: 'user' } } });
    assert.equal(h.workflow.snapshot().completedUnreadCount, 0);
  });

  it('flashes subagent errors without notifying or creating error_unread', async () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 'flash', title: '闪示' } };
    const child: HostSessionLike = {
      header: { id: 'flash-child', origin: 'subagent', parentSession: 'flash', delegationDepth: 1 },
    };
    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emit(child, { type: 'turn/start', seq: 1 });
    h.emit(child, { type: 'turn/end', seq: 2, data: { reason: { kind: 'error', error: { message: 'boom' } } } });
    assert.equal(h.workflow.snapshot().runningCount, 1);
    assert.equal(h.workflow.snapshot().errorUnreadCount, 0);
    assert.equal(h.workflow.snapshot().state, 'error');
    assert.equal(h.notified.filter((item) => item.kind === 'error' || item.kind === 'done').length, 0);
    await new Promise((r) => setTimeout(r, 50));
    const after = h.workflow.snapshot().roots.find((item) => item.sessionId === 'flash');
    assert.equal(after?.bucket, 'running');
    assert.notEqual(after?.state, 'error');
    assert.equal(h.workflow.snapshot().errorUnreadCount, 0);
  });

  it('ignores scheduled turns', () => {
    const h = makeWatchHarness();
    const sched: HostSessionLike = { header: { id: 'auto' } };
    h.emit(sched, { type: 'turn/start', seq: 1 });
    h.emit(sched, { type: 'user/message', seq: 2, data: { source: { kind: 'schedule' } } });
    h.emit(sched, { type: 'tool/call', seq: 3, data: { name: 'bash' } });
    assert.equal(h.workflow.snapshot().state, null);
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
    assert.equal(h.workflow.snapshot().state, 'waiting');
    assert.equal(h.workflow.snapshot().waitingCount, 1);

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

  it('does not put model todo/write text on the bubble', () => {
    const h = makeWatchHarness();
    const session: HostSessionLike = { header: { id: 'todo-1', title: '整理待办' } };
    h.emit(session, { type: 'turn/start', seq: 1 });
    h.emit(session, { type: 'user/message', seq: 2, data: { source: { kind: 'user' } } });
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
    assert.equal(h.workflow.snapshot().task, null);

    h.emit(session, {
      type: 'tool/call',
      seq: 4,
      data: { name: 'read', callId: 'c-todo', arguments: '{"path":"/a/readme.md"}' },
    });
    assert.equal(h.workflow.snapshot().task, '读取 readme.md');

    h.emit(session, { type: 'tool/result', seq: 5, data: { callId: 'c-todo' } });
    assert.equal(h.workflow.snapshot().task, null);
  });

  it('keeps a human question on the bubble across todo/write and tool progress', () => {
    const h = makeWatchHarness();
    const session: HostSessionLike = { header: { id: 'todo-q', title: '确认' } };
    h.emit(session, { type: 'turn/start', seq: 1 });
    h.emit(session, {
      type: 'tool/call',
      seq: 2,
      data: {
        name: 'ask_user_question',
        callId: 'q-1',
        arguments: JSON.stringify({ questions: [{ id: 'q1', question: '继续吗？' }] }),
      },
    });
    assert.equal(h.workflow.snapshot().task, '等待你回答问题');
    h.emit(session, {
      type: 'todo/write',
      seq: 3,
      data: { todos: [{ status: 'in_progress', content: '核对发布说明' }] },
    });
    h.emit(session, {
      type: 'tool/call',
      seq: 4,
      data: { name: 'read', callId: 'c-todo', arguments: '{"path":"/a/readme.md"}' },
    });
    assert.equal(h.workflow.snapshot().state, 'waiting');
    assert.equal(h.workflow.snapshot().task, '等待你回答问题');
  });

  it('resolves subagent sessions to their visible root and title', () => {
    const h = makeWatchHarness();
    const root: HostSessionLike = { header: { id: 'root-r', title: '根会话标题' } };
    const child: HostSessionLike = {
      header: { id: 'child-r', origin: 'subagent', parentSession: 'root-r', delegationDepth: 1 },
    };
    h.emit(root, { type: 'turn/start', seq: 1 });
    h.emit(child, { type: 'turn/start', seq: 1 });

    assert.deepEqual(h.watch.resolveRoot('child-r'), { sessionId: 'root-r', title: '根会话标题' });
    assert.deepEqual(h.watch.resolveRoot('root-r'), { sessionId: 'root-r', title: '根会话标题' });
    assert.deepEqual(h.watch.resolveRoot('unknown'), { sessionId: 'unknown', title: null });
  });
});
