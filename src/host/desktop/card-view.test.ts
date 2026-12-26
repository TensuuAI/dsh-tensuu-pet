/**
 * 卡片视图会话标签模型集成测试：用真实 `InteractionQueue` 生成待办，
 * 经 `card-view.js` 导出的纯函数验证按会话聚合、顺序保持与标签文案。
 * 不 mock DOM 与队列。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/card-view
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import type { PendingInteraction } from '../../shared/interaction.ts';
import { InteractionQueue } from '../interaction/queue.ts';

interface SessionGroup {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly items: readonly PendingInteraction[];
}

interface CardModel {
  groupInteractionsBySession: (items: readonly PendingInteraction[]) => SessionGroup[];
  sessionTabLabel: (group: SessionGroup, index: number) => string;
  interactionSwitchLabel: (item: PendingInteraction) => string;
}

const require = createRequire(import.meta.url);
const { groupInteractionsBySession, interactionSwitchLabel, sessionTabLabel } =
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
});
