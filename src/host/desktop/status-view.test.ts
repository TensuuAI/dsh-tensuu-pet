/**
 * 桌宠状态视图模型集成测试：用真实交互队列、根会话树与工作流存储生成快照，
 * 验证角标、气泡红点、等待圆点与文案按可见根会话口径一致。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/status-view
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import type { PendingInteraction } from '../../shared/interaction.ts';
import { emptyWorkStatusSnapshot, type WorkStatusSnapshot } from '../../shared/work-status.ts';
import { humanTodoBubbleText, latestPendingInteraction } from '../interaction/human-todo-text.ts';
import { withRootAttribution } from '../interaction/pending-roots.ts';
import { InteractionQueue } from '../interaction/queue.ts';
import { RootWorkflowStore } from '../session/root-workflow-store.ts';
import { SessionTree } from '../session/session-tree.ts';

interface SessionGroup {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly items: readonly PendingInteraction[];
}

interface StatusBadge {
  readonly key: string;
  readonly bucket: string;
  readonly label: string;
  readonly count: number;
  readonly text: string;
  readonly flashError: boolean;
}

interface StatusView {
  readonly showBubble: boolean;
  readonly badges: readonly StatusBadge[];
  readonly bubble: {
    readonly waiting: boolean;
    readonly dotState: string;
    readonly text: string;
    readonly badgeCount: number;
    readonly badgeVisible: boolean;
    readonly attentionRing: boolean;
  };
  readonly menuPendingCount: number;
}

interface CardModel {
  readonly groupInteractionsBySession: (items: readonly PendingInteraction[]) => readonly SessionGroup[];
  readonly sessionTabLabel: (group: SessionGroup, index: number) => string;
}

const require = createRequire(import.meta.url);
const { groupInteractionsBySession, sessionTabLabel } =
  require('../../../runtime/electron-helper/renderer/card-view.js') as CardModel;
const { statusViewOf: viewOf } = require('../../../runtime/electron-helper/renderer/status-view.js') as {
  statusViewOf: (state: {
    readonly workStatus: WorkStatusSnapshot;
    readonly pendingQueue: readonly PendingInteraction[];
  }) => StatusView;
};

function question(header: string): AskUserQuestionItem {
  return { id: header, question: `${header}的题干`, header, options: [{ label: '继续' }] };
}

function addQuestion(
  queue: InteractionQueue,
  id: string,
  sessionId: string,
  createdAtMs: number,
  header: string,
  sessionTitle: string | null = null,
): PendingInteraction {
  return queue.enqueueQuestion({
    id,
    sessionId,
    sessionTitle,
    callId: id,
    mode: 'continued',
    createdAtMs,
    questions: [question(header)],
    onSubmit: () => ({ ok: true, id }),
  });
}

function addApproval(queue: InteractionQueue, id: string, sessionId: string, createdAtMs: number): PendingInteraction {
  return queue.enqueueApproval({
    id,
    sessionId,
    sessionTitle: null,
    callId: id,
    toolName: 'bash',
    createdAtMs,
    onSubmit: () => ({ ok: true, id }),
  });
}

function makeResolver(
  titles: Readonly<Record<string, string>>,
  relations: readonly { readonly id: string; readonly parent: string; readonly depth: number }[] = [],
) {
  const tree = new SessionTree();
  for (const [id, title] of Object.entries(titles)) tree.remember({ id, title });
  for (const { id, parent, depth } of relations) {
    tree.remember({ id, parentSession: parent, origin: 'subagent', delegationDepth: depth });
  }
  return (sessionId: string) => {
    const rootId = tree.resolveRootId(sessionId);
    return { sessionId: rootId, title: titles[rootId] ?? null };
  };
}

describe('桌宠状态视图', () => {
  it('同一根会话两条续答：气泡红点与待处理角标均为 1，文案保留最新一条待办', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'c1', 's1', 1, '问题一', '同一会话');
    addQuestion(queue, 'c2', 's1', 2, '问题二', '同一会话');
    const pending = queue.list();
    const newest = latestPendingInteraction(pending)!;
    const workflow = new RootWorkflowStore({ settleMs: 20 });
    workflow.setWaiting('s1', true, '同一会话', humanTodoBubbleText(newest));

    const snapshot = workflow.snapshot();
    assert.equal(snapshot.waitingCount, 1);
    const view = viewOf({
      workStatus: { ...snapshot, state: 'waiting', task: humanTodoBubbleText(newest) },
      pendingQueue: pending,
    });

    assert.equal(pending.length, 2);
    assert.deepEqual(
      view.badges.map((badge) => badge.text),
      ['1 待处理'],
    );
    assert.equal(view.bubble.badgeCount, 1);
    assert.equal(view.bubble.badgeVisible, true);
    assert.equal(view.bubble.waiting, true);
    assert.equal(view.bubble.dotState, 'waiting');
    assert.equal(view.bubble.text, '待补答：问题二');
    assert.equal(view.menuPendingCount, 1);
    workflow.dispose();
  });

  it('父会话与子代理各一条待办：合并为一个待处理会话与一个卡片标签', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'from-child', 'child', 1, '子代理问题', '子代理会话');
    addApproval(queue, 'from-root', 'root', 2);
    const resolve = makeResolver({ root: '主会话', child: '子代理', nested: '嵌套子代理' }, [
      { id: 'child', parent: 'root', depth: 1 },
    ]);
    const pending = withRootAttribution(queue.list(), resolve);
    const newest = latestPendingInteraction(pending)!;
    const workflow = new RootWorkflowStore({ settleMs: 20 });
    workflow.setWaiting('root', true, '主会话', humanTodoBubbleText(newest));

    const snapshot = workflow.snapshot();
    assert.equal(snapshot.waitingCount, 1);
    assert.equal(snapshot.runningCount, 0, '子代理待办不应再留下处理中根会话');
    assert.deepEqual(
      snapshot.roots.map((root) => [root.sessionId, root.bucket]),
      [['root', 'waiting']],
    );
    const view = viewOf({
      workStatus: { ...snapshot, state: 'waiting', task: humanTodoBubbleText(newest) },
      pendingQueue: pending,
    });

    assert.deepEqual(
      view.badges.map((badge) => badge.text),
      ['1 待处理'],
    );
    assert.equal(view.bubble.badgeCount, 1);
    assert.equal(view.bubble.dotState, 'waiting');
    assert.equal(view.bubble.text, '等待批准：bash');
    assert.equal(view.menuPendingCount, 1);

    const groups = groupInteractionsBySession(pending);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.sessionId, 'root');
    assert.equal(groups[0]!.sessionTitle, '主会话');
    assert.deepEqual(
      groups[0]!.items.map((item) => item.id),
      ['from-child', 'from-root'],
    );
    assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 待办 · 2 项 · 主会话');
    workflow.dispose();
  });

  it('两个根会话共三条待办：角标与气泡红点均为 2', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 'r1-q1', 'r1', 1, '问题一', '会话一');
    addQuestion(queue, 'r1-q2', 'r1', 2, '问题二', '会话一');
    addApproval(queue, 'r2-a1', 'r2', 3);
    const pending = withRootAttribution(queue.list(), makeResolver({ r1: '会话一', r2: '会话二' }));
    const newest = latestPendingInteraction(pending)!;
    const workflow = new RootWorkflowStore({ settleMs: 20 });
    workflow.setWaiting('r1', true, '会话一', humanTodoBubbleText(pending[1]!));
    workflow.setWaiting('r2', true, '会话二', humanTodoBubbleText(newest));

    const snapshot = workflow.snapshot();
    assert.equal(snapshot.waitingCount, 2);
    const view = viewOf({
      workStatus: { ...snapshot, state: 'waiting', task: humanTodoBubbleText(newest) },
      pendingQueue: pending,
    });

    assert.deepEqual(
      view.badges.map((badge) => [badge.bucket, badge.text]),
      [['waiting', '2 待处理']],
    );
    assert.equal(view.bubble.badgeCount, 2);
    assert.equal(view.bubble.text, '等待批准：bash');
    assert.equal(view.bubble.dotState, 'waiting');
    assert.equal(view.menuPendingCount, 2);

    const groups = groupInteractionsBySession(pending);
    assert.deepEqual(
      groups.map((group) => group.sessionId),
      ['r1', 'r2'],
    );
    assert.deepEqual(
      groups.map((group) => group.items.length),
      [2, 1],
    );
    workflow.dispose();
  });

  it('没有待办时气泡回到工作状态文案，红点与待处理计数隐藏', () => {
    const workflow = new RootWorkflowStore({ settleMs: 20 });
    workflow.markRunning('s1', '主会话', 'working', '读取文件.ts');
    const running = viewOf({ workStatus: workflow.snapshot(), pendingQueue: [] });

    assert.equal(running.showBubble, true);
    assert.deepEqual(
      running.badges.map((badge) => [badge.bucket, badge.text, badge.flashError]),
      [['running', '1 处理中', false]],
    );
    assert.equal(running.bubble.waiting, false);
    assert.equal(running.bubble.dotState, 'working');
    assert.equal(running.bubble.text, '读取文件.ts');
    assert.equal(running.bubble.badgeCount, 0);
    assert.equal(running.bubble.badgeVisible, false);
    assert.equal(running.bubble.attentionRing, false);
    assert.equal(running.menuPendingCount, 0);

    workflow.flashSubagentError('s1', '子任务异常，主会话仍在处理');
    const flashing = viewOf({ workStatus: workflow.snapshot(), pendingQueue: [] });
    assert.equal(flashing.bubble.dotState, 'error');
    assert.equal(flashing.badges[0]?.flashError, true);
    workflow.dispose();

    const success = viewOf({
      workStatus: { ...emptyWorkStatusSnapshot(), state: 'success', task: null, completedUnreadCount: 1 },
      pendingQueue: [],
    });
    assert.equal(success.bubble.dotState, 'success');
    assert.equal(success.bubble.text, '任务完成');
    assert.equal(success.bubble.badgeVisible, false);
    assert.deepEqual(
      success.badges.map((badge) => badge.text),
      ['1 已完成'],
    );

    const idle = viewOf({ workStatus: emptyWorkStatusSnapshot(), pendingQueue: [] });
    assert.equal(idle.showBubble, false);
    assert.deepEqual(idle.badges, []);
    assert.equal(idle.bubble.text, '');
  });

  it('待办文案缺失时兜底按待处理会话数提示，不按待办条数', () => {
    const queue = new InteractionQueue(() => undefined);
    addQuestion(queue, 's1-q1', 's1', 1, '问题一', '会话一');
    addQuestion(queue, 's1-q2', 's1', 2, '问题二', '会话一');
    addApproval(queue, 's2-a1', 's2', 3);

    const twoRoots = viewOf({
      workStatus: { ...emptyWorkStatusSnapshot(), state: 'waiting', task: null, waitingCount: 2 },
      pendingQueue: queue.list(),
    });
    assert.equal(twoRoots.bubble.badgeCount, 2);
    assert.equal(twoRoots.bubble.text, '2 个会话待处理');
    assert.equal(twoRoots.bubble.dotState, 'waiting');

    const oneRoot = viewOf({
      workStatus: { ...emptyWorkStatusSnapshot(), state: 'waiting', task: null, waitingCount: 1 },
      pendingQueue: queue.list(),
    });
    assert.equal(oneRoot.bubble.badgeCount, 1);
    assert.equal(oneRoot.bubble.text, '等你确认');
    assert.equal(oneRoot.bubble.dotState, 'waiting');
  });
});
