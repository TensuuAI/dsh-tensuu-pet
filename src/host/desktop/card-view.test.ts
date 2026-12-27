/**
 * 用真实交互队列验证工作卡片的会话分组与提交行为。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/card-view
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import type { PendingInteraction, PendingQuestionItem, UserApprovalDecision } from '../../shared/interaction.ts';
import { withRootAttribution } from '../interaction/pending-roots.ts';
import { InteractionQueue } from '../interaction/queue.ts';

interface SessionGroup {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly items: readonly PendingInteraction[];
}

interface CardModel {
  WorkCardView: new (
    container: null,
    callbacks: {
      onClose: () => void;
      onRerender: () => void;
      onSubmitAnswer: InteractionQueue['submitAnswer'];
      onSubmitApproval: InteractionQueue['submitApproval'];
    },
  ) => {
    syncPendingQueue: (items: readonly PendingInteraction[]) => void;
    getDraft: (id: string, questionId: string) => { selected: string[] };
    submitQuestion: (item: PendingQuestionItem) => Promise<void>;
    submitApproval: (id: string, decision: UserApprovalDecision) => Promise<void>;
  };
  groupInteractionsBySession: (items: readonly PendingInteraction[]) => SessionGroup[];
  sessionTabLabel: (group: SessionGroup, index: number) => string;
  interactionSwitchLabel: (item: PendingInteraction) => string;
}

const require = createRequire(import.meta.url);
const { WorkCardView, groupInteractionsBySession, interactionSwitchLabel, sessionTabLabel } =
  require('../../../runtime/electron-helper/renderer/card-view.js') as CardModel;

function textQuestion(text: string, header: string): AskUserQuestionItem {
  return { id: header, question: text, header, options: [{ label: '继续' }, { label: '取消' }] };
}

interface QuestionInput {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly mode: 'foreground' | 'continued';
  readonly createdAtMs: number;
  readonly text: string;
  readonly header: string;
}

function addQuestion(queue: InteractionQueue, input: QuestionInput): void {
  queue.enqueueQuestion({
    id: input.id,
    sessionId: input.sessionId,
    sessionTitle: input.sessionTitle,
    callId: input.id,
    mode: input.mode,
    createdAtMs: input.createdAtMs,
    questions: [textQuestion(input.text, input.header)],
    onSubmit: () => ({ ok: true, id: input.id }),
  });
}

interface ApprovalInput {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly createdAtMs: number;
  readonly toolName: string;
}

function addApproval(queue: InteractionQueue, input: ApprovalInput): void {
  queue.enqueueApproval({
    id: input.id,
    sessionId: input.sessionId,
    sessionTitle: input.sessionTitle,
    callId: input.id,
    createdAtMs: input.createdAtMs,
    toolName: input.toolName,
    onSubmit: () => ({ ok: true, id: input.id }),
  });
}

function totalCount(groups: readonly SessionGroup[]): number {
  return groups.reduce((sum, group) => sum + group.items.length, 0);
}

function createWorkCard(order: 'snapshot-first' | 'response-first') {
  const visibility = { isOpen: true };
  const queue = new InteractionQueue((items) => {
    if (order === 'snapshot-first') card.syncPendingQueue(items);
  });
  const card = new WorkCardView(null, {
    onClose: () => {
      visibility.isOpen = false;
    },
    onRerender: () => undefined,
    onSubmitAnswer: queue.submitAnswer.bind(queue),
    onSubmitApproval: queue.submitApproval.bind(queue),
  });
  return { card, queue, visibility };
}

describe('工作卡片提交', () => {
  it('空队列快照先到：最后一项审批成功后收起卡片', async () => {
    const { card, queue, visibility } = createWorkCard('snapshot-first');
    addApproval(queue, { id: 'a', sessionId: 's', sessionTitle: null, createdAtMs: 1, toolName: 'test' });

    await card.submitApproval('a', 'allowed-once');
    assert.equal(queue.hasPending(), false);
    assert.equal(visibility.isOpen, false, '最后一项审批成功后应收起卡片');
  });

  it('最后一项回答通过校验并提交后收起卡片', async () => {
    const { card, queue, visibility } = createWorkCard('snapshot-first');
    const item = queue.enqueueQuestion({
      id: 'q',
      sessionId: 's',
      mode: 'foreground',
      questions: [textQuestion('继续吗', '确认')],
      onSubmit: () => ({ ok: true, id: 'q' }),
    });

    await card.submitQuestion(item);
    assert.equal(visibility.isOpen, true, '未选择答案时保留卡片');
    card.getDraft(item.id, '确认').selected = ['继续'];
    await card.submitQuestion(item);
    assert.equal(queue.hasPending(), false);
    assert.equal(visibility.isOpen, false, '最后一项回答成功后应收起卡片');
  });

  it('成功回应先到：旧快照期间保持展开，空快照只收起一次', async () => {
    const { card, queue, visibility } = createWorkCard('response-first');
    addApproval(queue, { id: 'a', sessionId: 's', sessionTitle: null, createdAtMs: 1, toolName: 'test' });
    const previous = queue.list();
    card.syncPendingQueue(previous);

    await card.submitApproval('a', 'rejected');
    card.syncPendingQueue(previous);
    assert.equal(visibility.isOpen, true, '队列尚未更新时等待确认');
    card.syncPendingQueue(queue.list());
    assert.equal(visibility.isOpen, false, '上一项已处理，空队列应收起卡片');

    visibility.isOpen = true;
    card.syncPendingQueue(queue.list());
    assert.equal(visibility.isOpen, true, '主动展开的工作状态应保持可见');
  });

  for (const order of ['snapshot-first', 'response-first'] as const) {
    const first = order === 'snapshot-first' ? '队列快照' : '提交回应';
    it(`${first}先到：队列还有另一会话的待办时可继续审批`, async () => {
      const { card, queue, visibility } = createWorkCard(order);
      addApproval(queue, { id: 'a', sessionId: 's1', sessionTitle: null, createdAtMs: 1, toolName: 'test' });
      addApproval(queue, { id: 'b', sessionId: 's2', sessionTitle: null, createdAtMs: 2, toolName: 'test' });
      card.syncPendingQueue(queue.list());

      await card.submitApproval('a', 'allowed-once');
      if (order === 'response-first') {
        await card.submitApproval('b', 'rejected');
        assert.equal(queue.hasPending(), true, '旧快照期间不接受重复提交');
      }
      card.syncPendingQueue(queue.list());
      assert.equal(visibility.isOpen, true);
      await card.submitApproval('b', 'rejected');
      card.syncPendingQueue(queue.list());
      assert.equal(queue.hasPending(), false);
      assert.equal(visibility.isOpen, false);
    });
  }

  it('提交成功后新待办随快照到达时保持展开', async () => {
    const { card, queue, visibility } = createWorkCard('response-first');
    addApproval(queue, { id: 'a', sessionId: 's', sessionTitle: null, createdAtMs: 1, toolName: 'test' });
    card.syncPendingQueue(queue.list());
    await card.submitApproval('a', 'allowed-once');

    addApproval(queue, { id: 'b', sessionId: 's', sessionTitle: null, createdAtMs: 2, toolName: 'test' });
    card.syncPendingQueue(queue.list());
    assert.equal(visibility.isOpen, true);
    queue.remove('b');
    card.syncPendingQueue(queue.list());
    assert.equal(visibility.isOpen, true, '其他入口处理新待办时不沿用上一项的收起动作');
  });

  it('审批失败保留卡片，重新提交成功后收起', async () => {
    const { card, queue, visibility } = createWorkCard('snapshot-first');
    queue.enqueueApproval({
      id: 'a',
      sessionId: 's',
      toolName: 'test',
      onSubmit: () => ({ ok: false, error: { code: 'submit-failed', message: '审批失败' } }),
    });

    await card.submitApproval('a', 'allowed-once');
    assert.equal(queue.hasPending(), true);
    assert.equal(visibility.isOpen, true);
    addApproval(queue, { id: 'a', sessionId: 's', sessionTitle: null, createdAtMs: 1, toolName: 'test' });
    await card.submitApproval('a', 'allowed-once');
    assert.equal(visibility.isOpen, false);
  });
});

describe('card view 会话标签模型', () => {
  it('同会话两条 continued 提问聚合为一个分组，标签标注 2 项', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, {
      id: 'c1',
      sessionId: 's1',
      sessionTitle: '同一会话',
      mode: 'continued',
      createdAtMs: 1,
      text: '第一个问题',
      header: '问题一',
    });
    addQuestion(queue, {
      id: 'c2',
      sessionId: 's1',
      sessionTitle: '同一会话',
      mode: 'continued',
      createdAtMs: 2,
      text: '第二个问题',
      header: '问题二',
    });

    const items = queue.list();
    const groups = groupInteractionsBySession(items);
    assert.equal(items.length, 2);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.items.length, 2);
    assert.deepEqual(
      groups[0]!.items.map((item) => item.id),
      ['c1', 'c2'],
    );
    assert.equal(totalCount(groups), items.length, '分组前后总待办数不变');

    const label = sessionTabLabel(groups[0]!, 0);
    assert.equal(label, '[1] 提问 · 2 项 · 同一会话');
    assert.match(label, /2 项/);
  });

  it('同会话第一条无标题、第二条给出非空新标题时采用最新非空标题且条数不变', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, {
      id: 't1',
      sessionId: 'st',
      sessionTitle: null,
      mode: 'foreground',
      createdAtMs: 1,
      text: '第一个问题',
      header: '问题一',
    });
    addQuestion(queue, {
      id: 't2',
      sessionId: 'st',
      sessionTitle: '最新标题',
      mode: 'foreground',
      createdAtMs: 2,
      text: '第二个问题',
      header: '问题二',
    });

    const items = queue.list();
    assert.equal(items[0]?.sessionTitle, null);
    assert.equal(items[1]?.sessionTitle, '最新标题');
    const groups = groupInteractionsBySession(items);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.sessionTitle, '最新标题');
    assert.equal(groups[0]?.items.length, 2);
    assert.equal(totalCount(groups), items.length);
    assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 2 项 · 最新标题');
  });

  it('两个会话共 3 条待办聚合为 2 个分组且总条数仍为 3', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, {
      id: 's1q1',
      sessionId: 's1',
      sessionTitle: '会话一',
      mode: 'foreground',
      createdAtMs: 1,
      text: '继续吗',
      header: '确认',
    });
    addApproval(queue, { id: 's2a1', sessionId: 's2', sessionTitle: '会话二', createdAtMs: 2, toolName: 'Bash' });
    addQuestion(queue, {
      id: 's1q2',
      sessionId: 's1',
      sessionTitle: '会话一',
      mode: 'continued',
      createdAtMs: 3,
      text: '再问一次',
      header: '补答',
    });

    const items = queue.list();
    const groups = groupInteractionsBySession(items);
    assert.equal(items.length, 3);
    assert.equal(groups.length, 2);
    assert.deepEqual(
      groups.map((group) => group.sessionId),
      ['s1', 's2'],
      '分组按会话首次出现顺序',
    );
    assert.deepEqual(
      groups.map((group) => group.items.length),
      [2, 1],
    );
    assert.equal(totalCount(groups), 3);
    assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 2 项 · 会话一');
    assert.equal(sessionTabLabel(groups[1]!, 1), '[2] 审批 · 会话二');
  });

  it('混合类型写待办，单条标签不带条数，空标题回退会话序号', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, {
      id: 'm1q',
      sessionId: 'm1',
      sessionTitle: '混合会话',
      mode: 'foreground',
      createdAtMs: 1,
      text: '选择方案',
      header: '方案',
    });
    addApproval(queue, { id: 'm1a', sessionId: 'm1', sessionTitle: '混合会话', createdAtMs: 2, toolName: 'Bash' });
    addQuestion(queue, {
      id: 'm2q',
      sessionId: 'm2',
      sessionTitle: null,
      mode: 'foreground',
      createdAtMs: 3,
      text: '确认继续',
      header: '确认',
    });

    const groups = groupInteractionsBySession(queue.list());
    assert.equal(groups.length, 2);
    assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 待办 · 2 项 · 混合会话');
    assert.equal(sessionTabLabel(groups[1]!, 1), '[2] 提问 · 会话 2');
  });

  it('会话内切换按钮文案区分条目：审批取工具名、补答加标识、普通提问取 header', () => {
    const queue = new InteractionQueue(() => undefined);
    addApproval(queue, { id: 'x1', sessionId: 'sx', sessionTitle: '会话', createdAtMs: 1, toolName: 'Bash' });
    addQuestion(queue, {
      id: 'x2',
      sessionId: 'sx',
      sessionTitle: '会话',
      mode: 'continued',
      createdAtMs: 2,
      text: '继续吗',
      header: '确认继续',
    });
    addQuestion(queue, {
      id: 'x3',
      sessionId: 'sx',
      sessionTitle: '会话',
      mode: 'foreground',
      createdAtMs: 3,
      text: '选择方案',
      header: '选择方案',
    });

    const items = queue.list();
    assert.equal(interactionSwitchLabel(items[0]!), 'Bash');
    assert.equal(interactionSwitchLabel(items[1]!), '补答 · 确认继续');
    assert.equal(interactionSwitchLabel(items[2]!), '选择方案');
  });

  it('父会话与子代理待办按根归属聚合为一个会话标签，组内保留两条待办', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, {
      id: 'child-q',
      sessionId: 'child-1',
      sessionTitle: '子代理会话',
      mode: 'continued',
      createdAtMs: 1,
      text: '子问题',
      header: '子问题',
    });
    addQuestion(queue, {
      id: 'root-q',
      sessionId: 'root-1',
      sessionTitle: '主会话',
      mode: 'continued',
      createdAtMs: 2,
      text: '主问题',
      header: '主问题',
    });
    const resolve = (sessionId: string) =>
      sessionId === 'child-1'
        ? { sessionId: 'root-1', title: '主会话' }
        : { sessionId, title: sessionId === 'root-1' ? '主会话' : null };
    const published = withRootAttribution(queue.list(), resolve);
    const groups = groupInteractionsBySession(published);

    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.sessionId, 'root-1');
    assert.equal(groups[0]!.sessionTitle, '主会话');
    assert.deepEqual(
      groups[0]!.items.map((item) => item.id),
      ['child-q', 'root-q'],
    );
    assert.equal(totalCount(groups), 2);
    assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 2 项 · 主会话');
    assert.equal(queue.list()[0]?.sessionTitle, '子代理会话', '展示副本不改变原始队列条目');
  });
});
