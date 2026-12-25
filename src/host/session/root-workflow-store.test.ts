import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RootWorkflowStore } from './root-workflow-store.ts';
import { SessionTree } from './session-tree.ts';
import { isRealUserMessage } from './user-message.ts';
import { viewedRootSessionId } from '../../client/active-session.ts';

describe('RootWorkflowStore', () => {
  it('keeps bucket counts mutually exclusive', async () => {
    const store = new RootWorkflowStore({ settleMs: 15 });
    store.setWaiting('wait', true, '提问', '等待你回答问题');
    store.openTurn('run', 'run', '处理');
    store.openTurn('err', 'err', '异常');
    store.closeTurn('err', 'err', 'error');
    store.openTurn('done', 'done', '完成');
    store.closeTurn('done', 'done', 'completed');
    await new Promise((r) => setTimeout(r, 30));

    const snap = store.snapshot();
    assert.equal(snap.waitingCount, 1);
    assert.equal(snap.runningCount, 1);
    assert.equal(snap.errorUnreadCount, 1);
    assert.equal(snap.completedUnreadCount, 1);
    const buckets = snap.roots.map((item) => item.bucket).sort();
    assert.deepEqual(buckets, ['completed_unread', 'error_unread', 'running', 'waiting']);
  });

  it('notifies once per generation and skips when already viewed', async () => {
    const settled: string[] = [];
    const store = new RootWorkflowStore({
      settleMs: 15,
      onSettled: (event) => settled.push(`${event.sessionId}:${event.generation}`),
    });
    store.openTurn('g1', 'g1', '一次');
    store.closeTurn('g1', 'g1', 'completed');
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(settled, ['g1:1']);

    store.openTurn('g1', 'g1', '一次');
    store.closeTurn('g1', 'g1', 'completed');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(settled.length, 2);

    store.setViewedRoot('viewed');
    store.openTurn('viewed', 'viewed', '正在看');
    store.closeTurn('viewed', 'viewed', 'completed');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(store.snapshot().completedUnreadCount, 1);
    assert.equal(settled.includes('viewed:1'), false);
  });

  it('clears unread on markRead', async () => {
    const store = new RootWorkflowStore({ settleMs: 10 });
    store.openTurn('read', 'read', '已读');
    store.closeTurn('read', 'read', 'completed');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(store.snapshot().completedUnreadCount, 1);
    assert.equal(store.markRead('read'), true);
    assert.equal(store.snapshot().completedUnreadCount, 0);
  });

  it('does not let tool progress replace a waiting human todo', () => {
    const store = new RootWorkflowStore({ settleMs: 10_000 });
    store.openTurn('wait', 'wait', '提问');
    store.setWaiting('wait', true, '提问', '方案确认：继续吗？');
    store.addInflight('wait', 'wait', '提问', '读取 readme.md');
    assert.equal(store.snapshot().state, 'waiting');
    assert.equal(store.snapshot().task, '方案确认：继续吗？');
    store.setWaiting('wait', false, '提问');
    assert.equal(store.snapshot().task, '读取 readme.md');
    store.dispose();
  });

  it('reverts subagent error flash after the flash window', async () => {
    const store = new RootWorkflowStore({ settleMs: 10_000, flashMs: 25 });
    store.openTurn('flash', 'flash', '闪示');
    store.openTurn('flash', 'child', '闪示');
    store.flashSubagentError('flash', '闪示');
    const during = store.snapshot().roots.find((item) => item.sessionId === 'flash');
    assert.equal(during?.bucket, 'running');
    assert.equal(during?.state, 'error');
    assert.equal(during?.task, '子任务异常，主会话仍在处理');
    await new Promise((r) => setTimeout(r, 50));
    const after = store.snapshot().roots.find((item) => item.sessionId === 'flash');
    assert.equal(after?.bucket, 'running');
    assert.equal(after?.state, 'working');
    assert.equal(after?.task, null);
    store.dispose();
  });
});

describe('SessionTree', () => {
  it('traces nested subagents to the visible root and keeps side sessions separate', () => {
    const tree = new SessionTree();
    tree.remember({ id: 'root', title: '根' });
    tree.remember({ id: 'child', origin: 'subagent', parentSession: 'root', delegationDepth: 1 });
    tree.remember({ id: 'nested', origin: 'subagent', parentSession: 'child', delegationDepth: 2 });
    tree.remember({ id: 'side', origin: 'side', parentSession: 'root' });
    assert.equal(tree.resolveRootId('nested'), 'root');
    assert.equal(tree.resolveRootId('side'), 'side');
  });
});

describe('user message discrimination', () => {
  it('accepts only source.kind user', () => {
    assert.equal(isRealUserMessage({ type: 'user/message', data: { source: { kind: 'user' } } }), true);
    assert.equal(isRealUserMessage({ type: 'user/message', data: { source: { kind: 'retry' } } }), false);
    assert.equal(isRealUserMessage({ type: 'user/message', data: { source: { kind: 'subagent-settled' } } }), false);
  });
});

describe('client viewed root', () => {
  it('requires mainView retain plus visible focused document and resolves subagents', () => {
    const list = {
      byId: {
        root: { id: 'root', origin: undefined },
        child: { id: 'child', origin: 'subagent', parentId: 'root', retainedBy: { mainView: 1 } },
      },
    };
    assert.equal(viewedRootSessionId(list, 'visible', true), 'root');
    assert.equal(viewedRootSessionId(list, 'hidden', true), null);
    assert.equal(viewedRootSessionId(list, 'visible', false), null);
  });
});
