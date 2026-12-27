/**
 * 待办根会话归属集成测试：真实队列条目经真实 SessionTree 解析到可见根会话，
 * 验证同根多条待办聚合、子代理归并与展示副本不污染原始队列。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/pending-roots
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import { SessionTree } from '../session/session-tree.ts';
import { groupPendingByRoot, rootOfInteraction, withRootAttribution } from './pending-roots.ts';
import { InteractionQueue } from './queue.ts';

function textQuestion(header: string): AskUserQuestionItem {
  return { id: header, question: `${header}的内容？`, header, options: [{ label: '继续' }] };
}

function addQuestion(
  queue: InteractionQueue,
  id: string,
  sessionId: string,
  createdAtMs: number,
  sessionTitle: string | null = null,
): void {
  queue.enqueueQuestion({
    id,
    sessionId,
    sessionTitle,
    callId: id,
    mode: 'continued',
    createdAtMs,
    questions: [textQuestion(`问题${id}`)],
    onSubmit: () => ({ ok: true, id }),
  });
}

function addApproval(queue: InteractionQueue, id: string, sessionId: string, createdAtMs: number): void {
  queue.enqueueApproval({
    id,
    sessionId,
    sessionTitle: null,
    callId: id,
    toolName: 'bash',
    createdAtMs,
    onSubmit: () => ({ ok: true, id }),
  });
}

function makeResolver(titles: Readonly<Record<string, string>>) {
  const tree = new SessionTree();
  for (const [id, title] of Object.entries(titles)) tree.remember({ id, title });
  return {
    tree,
    resolve: (sessionId: string) => {
      const sessionIdOfRoot = tree.resolveRootId(sessionId);
      return { sessionId: sessionIdOfRoot, title: titles[sessionIdOfRoot] ?? null };
    },
  };
}

describe('待办根会话聚合', () => {
  it('同一根会话两条续答聚合为一组并保留队列顺序，原始条目不带展示字段', () => {
    const { resolve } = makeResolver({ 'root-1': '主会话' });
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'q1', 'root-1', 1, '主会话');
    addQuestion(queue, 'q2', 'root-1', 2, '主会话');

    const items = queue.list();
    const groups = groupPendingByRoot(items, resolve);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0]!.root, { sessionId: 'root-1', title: '主会话' });
    assert.deepEqual(
      groups[0]!.items.map((item) => item.id),
      ['q1', 'q2'],
    );

    const published = withRootAttribution(items, resolve);
    assert.deepEqual(
      published.map((item) => [item.rootSessionId, item.rootSessionTitle]),
      [
        ['root-1', '主会话'],
        ['root-1', '主会话'],
      ],
    );
    assert.equal('rootSessionId' in items[0]!, false, '原始队列条目不应被补充展示字段');
  });

  it('根会话与其子代理、嵌套子代理的待办归为同一根会话', () => {
    const { tree, resolve } = makeResolver({ root: '主会话', child: '子代理', nested: '嵌套子代理' });
    tree.remember({ id: 'child', parentSession: 'root', origin: 'subagent', delegationDepth: 1 });
    tree.remember({ id: 'nested', parentSession: 'child', origin: 'subagent', delegationDepth: 2 });
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'from-child', 'child', 1);
    addApproval(queue, 'from-nested', 'nested', 2);
    addQuestion(queue, 'from-root', 'root', 3, '主会话');

    const groups = groupPendingByRoot(queue.list(), resolve);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0]!.root, { sessionId: 'root', title: '主会话' });
    assert.deepEqual(
      groups[0]!.items.map((item) => item.id),
      ['from-child', 'from-nested', 'from-root'],
    );
  });

  it('两个根会话共四条待办聚合为两组，子代理不增加分组数', () => {
    const { tree, resolve } = makeResolver({ r1: '会话一', r2: '会话二', c1: '子代理' });
    tree.remember({ id: 'c1', parentSession: 'r1', origin: 'subagent', delegationDepth: 1 });
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'a1', 'r1', 1, '会话一');
    addQuestion(queue, 'a2', 'c1', 2);
    addApproval(queue, 'b1', 'r2', 3);
    addQuestion(queue, 'a3', 'r1', 4, '会话一');

    const groups = groupPendingByRoot(queue.list(), resolve);
    assert.deepEqual(
      groups.map((group) => group.root.sessionId),
      ['r1', 'r2'],
    );
    assert.deepEqual(
      groups.map((group) => group.items.length),
      [3, 1],
    );
    assert.deepEqual(
      groups.map((group) => group.root.title),
      ['会话一', '会话二'],
    );
  });

  it('标题缺失时仅同会话条目回退到自身标题', () => {
    const { tree, resolve } = makeResolver({ root: '主会话' });
    tree.remember({ id: 'child', parentSession: 'root', origin: 'subagent', delegationDepth: 1 });
    const queue = new InteractionQueue(() => undefined);
    const rootItem = queue.enqueueQuestion({
      id: 'root-q',
      sessionId: 'root',
      sessionTitle: '条目标题',
      callId: 'root-q',
      mode: 'continued',
      createdAtMs: 1,
      questions: [textQuestion('根问题')],
      onSubmit: () => ({ ok: true, id: 'root-q' }),
    });
    const childItem = queue.enqueueQuestion({
      id: 'child-q',
      sessionId: 'child',
      sessionTitle: '子代理会话标题',
      callId: 'child-q',
      mode: 'continued',
      createdAtMs: 2,
      questions: [textQuestion('子问题')],
      onSubmit: () => ({ ok: true, id: 'child-q' }),
    });
    const unknown = { ...rootItem, sessionId: 'unknown-root', sessionTitle: '自身标题' };

    assert.deepEqual(
      rootOfInteraction(rootItem, () => ({ sessionId: 'root', title: null })),
      {
        sessionId: 'root',
        title: '条目标题',
      },
    );
    assert.deepEqual(rootOfInteraction(childItem, resolve), { sessionId: 'root', title: '主会话' });
    assert.deepEqual(
      rootOfInteraction(childItem, () => ({ sessionId: 'root', title: null })),
      {
        sessionId: 'root',
        title: null,
      },
    );
    assert.deepEqual(rootOfInteraction(unknown, resolve), { sessionId: 'unknown-root', title: '自身标题' });
  });
});
