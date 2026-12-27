/**
 * 插件装配层集成测试：用真实 Cordis Context、真实事件瀑布流与 /state 路由驱动完整插件，
 * 验证待处理计数按可见根会话聚合、子代理不产生伪根，以及渲染状态模型与宿主快照一致。
 * @module @tensuuai/dsh-tensuu-pet/host/desktop/plugin-count
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
} from '@deepseek-ai/dsh-user-questions/types';
import * as plugin from '../../index.ts';
import type { PendingInteraction } from '../../shared/interaction.ts';
import { ROUTE_PREFIX } from '../../shared/constants.ts';
import { humanTodoBubbleText, latestPendingInteraction } from '../interaction/human-todo-text.ts';
import type { HubStateSnapshot } from '../state-hub.ts';

type RequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

interface SessionGroup {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly items: readonly PendingInteraction[];
}

interface StatusView {
  readonly showBubble: boolean;
  readonly badges: readonly { readonly bucket: string; readonly text: string; readonly count: number }[];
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
const { statusViewOf } = require('../../../runtime/electron-helper/renderer/status-view.js') as {
  statusViewOf: (state: {
    readonly workStatus: HubStateSnapshot['sections']['workStatus']['data'];
    readonly pendingQueue: readonly PendingInteraction[];
  }) => StatusView;
};

interface PluginHarness {
  readonly ctx: Context;
  readonly sessions: Map<string, { readonly header: Record<string, unknown> }>;
  state(): Promise<HubStateSnapshot>;
  poll(since: number): Promise<HubStateSnapshot>;
  post(path: string, payload: unknown): Promise<{ readonly status: number; readonly json: unknown }>;
  close(): Promise<void>;
}

/** 以真实 HTTP 请求形状调用插件挂载的路由处理器。 */
async function request(
  handler: RequestHandler,
  method: 'GET' | 'POST',
  path: string,
  payload?: unknown,
): Promise<{ readonly status: number; readonly text: string }> {
  const req = new EventEmitter() as EventEmitter & {
    url: string;
    method: string;
    headers: Record<string, string>;
    destroy: () => void;
  };
  req.url = `${ROUTE_PREFIX}${path}`;
  req.method = method;
  req.headers = {};
  req.destroy = () => undefined;
  let status = 0;
  let text = '';
  const res = {
    writableEnded: false,
    once: () => undefined,
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(body?: string) {
      text += body ?? '';
      this.writableEnded = true;
      return this;
    },
  };
  const pending = Promise.resolve(handler(req as unknown as IncomingMessage, res as unknown as ServerResponse));
  if (payload !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(payload)));
    req.emit('end');
  }
  await pending;
  return { status, text };
}

/** 在隔离 DSH_HOME 中启动完整插件，并捕获其注册的 webServer 路由。 */
async function startPlugin(): Promise<PluginHarness> {
  const home = mkdtempSync(join(tmpdir(), 'tensuu-pet-plugin-'));
  const prevHome = process.env.DSH_HOME;
  const prevNoDesktop = process.env.DSH_TENSUU_PET_NO_DESKTOP;
  process.env.DSH_HOME = home;
  process.env.DSH_TENSUU_PET_NO_DESKTOP = '1';
  const ctx = new Context();
  const sessions = new Map<string, { readonly header: Record<string, unknown> }>();
  ctx.provide('sessions', { get: (id: string) => sessions.get(id) });
  let handler: RequestHandler | undefined;
  ctx.provide('webServer', {
    register(route: { handler: RequestHandler }) {
      handler = route.handler;
      return () => {
        handler = undefined;
      };
    },
    port: 0,
  });
  const fork = ctx.plugin(plugin as unknown as Parameters<Context['plugin']>[0], {
    enabled: false,
    autoExpandCard: false,
  });
  await fork;
  if (!handler) throw new Error('webServer route handler was not registered');
  const active = handler;
  return {
    ctx,
    sessions,
    async state() {
      const res = await request(active, 'GET', '/state');
      assert.equal(res.status, 200);
      return JSON.parse(res.text) as HubStateSnapshot;
    },
    async poll(since) {
      const res = await request(active, 'GET', `/state?since=${since}&timeout=2000`);
      assert.equal(res.status, 200);
      return JSON.parse(res.text) as HubStateSnapshot;
    },
    async post(path, payload) {
      const res = await request(active, 'POST', path, payload);
      return { status: res.status, json: JSON.parse(res.text) as unknown };
    },
    async close() {
      await fork.dispose();
      if (prevHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prevHome;
      if (prevNoDesktop === undefined) delete process.env.DSH_TENSUU_PET_NO_DESKTOP;
      else process.env.DSH_TENSUU_PET_NO_DESKTOP = prevNoDesktop;
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** 让同一同步流程内的发布微任务与路由写回完成。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 发出真实会话事件；插件只读取 header 与事件类型。 */
function emitTurn(ctx: Context, header: Record<string, unknown>, type: 'turn/start' | 'turn/end', seq: number): void {
  ctx.events.emit('session/event', { header } as never, { type, seq, time: 0, data: { turn: 1 } } as never);
}

function questionRequest(
  header: Record<string, unknown>,
  questions: readonly AskUserQuestionItem[],
  signal: AbortSignal,
): AskUserQuestionRequestEvent {
  return {
    agent: { session: { header } } as unknown as AskUserQuestionRequestEvent['agent'],
    questions: [...questions],
    signal,
  };
}

function approvalRequest(header: Record<string, unknown>, signal: AbortSignal): ApprovalRequestEvent {
  return {
    agent: { session: { header } } as unknown as ApprovalRequestEvent['agent'],
    toolName: 'bash',
    reason: '运行测试命令',
    signal,
  };
}

interface PendingAsk {
  readonly controller: AbortController;
  readonly outcome: Promise<AskUserQuestionAnswer>;
}

function askQuestion(h: PluginHarness, header: Record<string, unknown>, id: string, text: string): PendingAsk {
  const controller = new AbortController();
  const outcome = h.ctx.events.waterfall(
    'user-questions/request',
    questionRequest(header, [{ id, question: text, options: [{ label: '继续' }] }], controller.signal),
    () => new Promise<AskUserQuestionAnswer>(() => undefined),
  );
  outcome.catch(() => undefined);
  return { controller, outcome };
}

interface PendingApproval {
  readonly controller: AbortController;
  readonly outcome: Promise<ApprovalOutcome>;
}

function askApproval(h: PluginHarness, header: Record<string, unknown>): PendingApproval {
  const controller = new AbortController();
  const outcome = h.ctx.events.waterfall(
    'approval/request',
    approvalRequest(header, controller.signal),
    () => new Promise<ApprovalOutcome>(() => undefined),
  );
  outcome.catch(() => undefined);
  return { controller, outcome };
}

function viewOfSnapshot(snapshot: HubStateSnapshot): StatusView {
  return statusViewOf({
    workStatus: snapshot.sections.workStatus.data,
    pendingQueue: snapshot.sections.pendingQueue.data,
  });
}

describe('插件装配层计数口径', () => {
  it('同一根会话两条提问只计一个待处理根，长轮询快照跨段一致', async () => {
    const h = await startPlugin();
    try {
      const root = { id: 'root', title: '主会话' };
      emitTurn(h.ctx, root, 'turn/start', 1);
      await settle();
      const baseline = await h.state();

      const polling = h.poll(baseline.counter);
      const first = askQuestion(h, root, 'q1', '是否继续？');
      await settle();
      const polled = await polling;
      assert.equal(polled.sections.pendingQueue.data.length, 1);
      assert.equal(polled.sections.workStatus.data.waitingCount, 1);
      assert.equal(polled.sections.workStatus.data.state, 'waiting');
      assert.ok(
        polled.sections.workStatus.counter > polled.sections.pendingQueue.counter,
        '队列发布应在同一快照内先于工作状态发布',
      );
      assert.equal(polled.counter, (await h.state()).counter);

      const second = askQuestion(h, root, 'q2', '确认下一步？');
      await settle();
      const twoPending = await h.state();
      const ws = twoPending.sections.workStatus.data;
      const pending = twoPending.sections.pendingQueue.data;
      assert.equal(pending.length, 2);
      assert.equal(ws.waitingCount, 1);
      assert.equal(ws.runningCount, 0);
      assert.equal(ws.state, 'waiting');
      assert.equal(ws.sessionId, 'root');
      assert.equal(ws.sessionTitle, '主会话');
      assert.equal(ws.task, '确认下一步？');
      assert.deepEqual(
        ws.roots.map((item) => [item.sessionId, item.bucket]),
        [['root', 'waiting']],
      );
      assert.deepEqual(
        pending.map((item) => [item.sessionId, item.rootSessionId, item.rootSessionTitle]),
        [
          ['root', 'root', '主会话'],
          ['root', 'root', '主会话'],
        ],
      );

      const view = viewOfSnapshot(twoPending);
      assert.deepEqual(
        view.badges.map((badge) => badge.text),
        ['1 待处理'],
      );
      assert.equal(view.bubble.waiting, true);
      assert.equal(view.bubble.dotState, 'waiting');
      assert.equal(view.bubble.badgeCount, 1);
      assert.equal(view.bubble.badgeVisible, true);
      assert.equal(view.bubble.text, ws.task);
      assert.equal(view.menuPendingCount, 1);

      const groups = groupInteractionsBySession(pending);
      assert.equal(groups.length, 1);
      assert.equal(groups[0]!.sessionId, 'root');
      assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 2 项 · 主会话');

      const newest = latestPendingInteraction(pending)!;
      const answer = { answers: [{ id: 'q2', selected: ['继续'] }] };
      const answered = await h.post(`/interactions/${encodeURIComponent(newest.id)}/answer`, answer);
      assert.equal(answered.status, 200);
      assert.deepEqual(answered.json, { ok: true, id: newest.id });
      assert.deepEqual(await second.outcome, answer);
      await settle();
      const onePending = await h.state();
      assert.equal(onePending.sections.pendingQueue.data.length, 1);
      assert.equal(onePending.sections.workStatus.data.waitingCount, 1);
      assert.equal(
        onePending.sections.workStatus.data.task,
        humanTodoBubbleText(onePending.sections.pendingQueue.data[0]!),
      );
      assert.equal(viewOfSnapshot(onePending).bubble.badgeCount, 1);

      first.controller.abort();
      await assert.rejects(first.outcome);
      await settle();
      const drained = await h.state();
      assert.equal(drained.sections.pendingQueue.data.length, 0);
      assert.equal(drained.sections.workStatus.data.waitingCount, 0);
      assert.notEqual(drained.sections.workStatus.data.state, 'waiting');
      const idleView = viewOfSnapshot(drained);
      assert.equal(idleView.showBubble, true);
      assert.equal(idleView.bubble.waiting, false);
      assert.equal(idleView.bubble.badgeVisible, false);
      assert.equal(idleView.menuPendingCount, 0);
      assert.deepEqual(
        idleView.badges.map((badge) => badge.bucket),
        ['running'],
      );
      assert.notEqual(idleView.bubble.text, '是否继续？');
    } finally {
      await h.close();
    }
  });

  it('父会话与子代理待办合并为一个待处理根，子代理不产生伪根', async () => {
    const h = await startPlugin();
    try {
      const root = { id: 'root', title: '主会话' };
      const child = { id: 'child', origin: 'subagent', parentSession: 'root', delegationDepth: 1 };
      h.sessions.set('root', { header: root });
      emitTurn(h.ctx, root, 'turn/start', 1);
      emitTurn(h.ctx, child, 'turn/start', 1);
      const fromChild = askQuestion(h, { id: 'child', title: '子代理会话' }, 'qs', '子代理要确认吗？');
      const fromRoot = askApproval(h, root);
      await settle();

      const snapshot = await h.state();
      const ws = snapshot.sections.workStatus.data;
      const pending = snapshot.sections.pendingQueue.data;
      assert.equal(pending.length, 2);
      assert.equal(pending[0]!.sessionId, 'child');
      assert.equal(pending[0]!.sessionTitle, '子代理会话');
      assert.equal(pending[0]!.rootSessionId, 'root');
      assert.equal(pending[0]!.rootSessionTitle, '主会话');
      assert.equal(pending[1]!.sessionId, 'root');
      assert.equal(pending[1]!.rootSessionId, 'root');
      assert.equal(ws.waitingCount, 1);
      assert.equal(ws.runningCount, 0, '子代理挂起不应留下处理中根会话');
      assert.equal(ws.state, 'waiting');
      assert.equal(ws.sessionId, 'root');
      assert.equal(ws.sessionTitle, '主会话');
      assert.equal(ws.task, '等待批准：bash');
      assert.deepEqual(
        ws.roots.map((item) => [item.sessionId, item.bucket]),
        [['root', 'waiting']],
      );

      const view = viewOfSnapshot(snapshot);
      assert.deepEqual(
        view.badges.map((badge) => [badge.bucket, badge.text]),
        [['waiting', '1 待处理']],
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
        [pending[0]!.id, pending[1]!.id],
      );
      assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 待办 · 2 项 · 主会话');

      const approved = await h.post(`/interactions/${encodeURIComponent(pending[1]!.id)}/approve`, {
        decision: 'allowed-once',
      });
      assert.equal(approved.status, 200);
      assert.equal(await fromRoot.outcome, 'allowed-once');
      await settle();
      const afterApproval = await h.state();
      assert.equal(afterApproval.sections.pendingQueue.data.length, 1);
      assert.equal(afterApproval.sections.workStatus.data.waitingCount, 1);
      assert.equal(afterApproval.sections.workStatus.data.task, '子代理要确认吗？');
      assert.equal(afterApproval.sections.pendingQueue.data[0]!.rootSessionId, 'root');
      assert.equal(viewOfSnapshot(afterApproval).bubble.badgeCount, 1);

      const answered = await h.post(
        `/interactions/${encodeURIComponent(afterApproval.sections.pendingQueue.data[0]!.id)}/answer`,
        { answers: [{ id: 'qs', selected: ['继续'] }] },
      );
      assert.equal(answered.status, 200);
      assert.deepEqual(await fromChild.outcome, { answers: [{ id: 'qs', selected: ['继续'] }] });
      await settle();
      const drained = await h.state();
      assert.equal(drained.sections.pendingQueue.data.length, 0);
      assert.equal(drained.sections.workStatus.data.waitingCount, 0);
      assert.equal(viewOfSnapshot(drained).bubble.badgeVisible, false);
    } finally {
      await h.close();
    }
  });

  it('两个根会话三条待办：角标与气泡红点同为 2，卡片按根分两组', async () => {
    const h = await startPlugin();
    try {
      const r1 = { id: 'r1', title: '会话一' };
      const r2 = { id: 'r2', title: '会话二' };
      emitTurn(h.ctx, r1, 'turn/start', 1);
      emitTurn(h.ctx, r2, 'turn/start', 1);
      const q1 = askQuestion(h, r1, 'a1', '问题一？');
      const q2 = askQuestion(h, r1, 'a2', '问题二？');
      const approval = askApproval(h, r2);
      await settle();

      const snapshot = await h.state();
      const ws = snapshot.sections.workStatus.data;
      const pending = snapshot.sections.pendingQueue.data;
      assert.equal(pending.length, 3);
      assert.equal(ws.waitingCount, 2);
      assert.equal(ws.runningCount, 0);
      assert.equal(ws.roots.length, 2);
      assert.equal(
        ws.roots.every((item) => item.bucket === 'waiting'),
        true,
      );
      assert.equal(ws.task, '等待批准：bash');
      assert.deepEqual(
        pending.map((item) => item.rootSessionId),
        ['r1', 'r1', 'r2'],
      );

      const view = viewOfSnapshot(snapshot);
      assert.deepEqual(
        view.badges.map((badge) => badge.text),
        ['2 待处理'],
      );
      assert.equal(view.bubble.badgeCount, 2);
      assert.equal(view.bubble.badgeVisible, true);
      assert.equal(view.bubble.dotState, 'waiting');
      assert.equal(view.bubble.text, ws.task);
      assert.equal(view.menuPendingCount, 2);

      const groups = groupInteractionsBySession(pending);
      assert.deepEqual(
        groups.map((group) => [group.sessionId, group.sessionTitle, group.items.length]),
        [
          ['r1', '会话一', 2],
          ['r2', '会话二', 1],
        ],
      );
      assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 2 项 · 会话一');
      assert.equal(sessionTabLabel(groups[1]!, 1), '[2] 审批 · 会话二');

      q1.controller.abort();
      q2.controller.abort();
      approval.controller.abort();
      await Promise.allSettled([q1.outcome, q2.outcome, approval.outcome]);
      await settle();
      const drained = await h.state();
      assert.equal(drained.sections.pendingQueue.data.length, 0);
      assert.equal(drained.sections.workStatus.data.waitingCount, 0);
      const drainedView = viewOfSnapshot(drained);
      assert.equal(
        drainedView.badges.some((badge) => badge.bucket === 'waiting'),
        false,
      );
      assert.equal(drainedView.bubble.badgeVisible, false);
    } finally {
      await h.close();
    }
  });

  it('最新待办所属根没有标题时，工作状态不回退借用其他等待根的标题', async () => {
    const h = await startPlugin();
    try {
      const titled = askApproval(h, { id: 'r1', title: '会话一' });
      await settle();
      const untitled = askQuestion(h, { id: 'r2' }, 'q1', '最新一条待办？');
      await settle();

      const snapshot = await h.state();
      const ws = snapshot.sections.workStatus.data;
      assert.equal(snapshot.sections.pendingQueue.data.length, 2);
      assert.equal(ws.waitingCount, 2);
      assert.equal(ws.state, 'waiting');
      assert.equal(ws.sessionId, 'r2');
      assert.equal(ws.sessionTitle, null, '只使用最新待办所属根的标题');
      assert.equal(ws.task, '最新一条待办？');
      assert.deepEqual(
        ws.roots.map((item) => [item.sessionId, item.sessionTitle, item.bucket]),
        [
          ['r1', '会话一', 'waiting'],
          ['r2', null, 'waiting'],
        ],
      );

      const view = viewOfSnapshot(snapshot);
      assert.deepEqual(
        view.badges.map((badge) => badge.text),
        ['2 待处理'],
      );
      assert.equal(view.bubble.badgeCount, 2);
      assert.equal(view.bubble.text, '最新一条待办？');

      titled.controller.abort();
      untitled.controller.abort();
      await Promise.allSettled([titled.outcome, untitled.outcome]);
    } finally {
      await h.close();
    }
  });

  it('待办先入队时根归属未知，父子关系与根标题迟到后刷新队列快照且计数保持 1', async () => {
    const h = await startPlugin();
    try {
      const baseline = await h.state();
      const pendingAsk = askQuestion(h, { id: 'child-late' }, 'q1', '等待父会话关系？');
      await settle();

      const beforeRelation = await h.state();
      const beforeItem = beforeRelation.sections.pendingQueue.data[0]!;
      assert.equal(beforeRelation.sections.pendingQueue.data.length, 1);
      assert.equal(beforeItem.sessionId, 'child-late');
      assert.equal(beforeItem.sessionTitle, null);
      assert.equal(beforeItem.rootSessionId, 'child-late');
      assert.equal(beforeItem.rootSessionTitle, null);
      assert.equal(
        beforeRelation.sections.pendingQueue.counter,
        baseline.sections.pendingQueue.counter + 1,
        '入队时同一次发布不应重复递增队列版本',
      );
      assert.equal(beforeRelation.sections.workStatus.data.waitingCount, 1);
      assert.deepEqual(
        beforeRelation.sections.workStatus.data.roots.map((item) => [item.sessionId, item.bucket]),
        [['child-late', 'waiting']],
      );
      assert.equal(viewOfSnapshot(beforeRelation).bubble.badgeCount, 1);

      h.ctx.events.emit('subagent/start', {
        runId: 'run-late',
        id: 'child-late',
        parentSessionId: 'root-late',
      } as never);
      await settle();
      const afterRelation = await h.state();
      const relationItem = afterRelation.sections.pendingQueue.data[0]!;
      assert.equal(relationItem.sessionId, 'child-late', '原始待办仍保留发起会话');
      assert.equal(relationItem.rootSessionId, 'root-late');
      assert.equal(relationItem.rootSessionTitle, null);
      assert.equal(
        afterRelation.sections.pendingQueue.counter,
        beforeRelation.counter + 1,
        '父子关系到达后先重发一次队列快照',
      );
      assert.equal(afterRelation.counter, beforeRelation.counter + 2, '仅重发队列与工作状态，不重复递增版本');
      const relationWs = afterRelation.sections.workStatus.data;
      assert.equal(relationWs.waitingCount, 1);
      assert.equal(relationWs.state, 'waiting');
      assert.equal(relationWs.sessionId, 'root-late');
      assert.equal(relationWs.sessionTitle, null);
      assert.equal(relationWs.task, '等待父会话关系？');
      assert.deepEqual(
        relationWs.roots.map((item) => [item.sessionId, item.bucket]),
        [['root-late', 'waiting']],
        '原伪根不再保留，等待计数保持 1',
      );
      assert.deepEqual(
        viewOfSnapshot(afterRelation).badges.map((badge) => badge.text),
        ['1 待处理'],
      );

      emitTurn(h.ctx, { id: 'root-late', title: '迟到的根标题' }, 'turn/start', 1);
      await settle();
      const afterTitle = await h.state();
      const titleItem = afterTitle.sections.pendingQueue.data[0]!;
      assert.equal(titleItem.sessionId, 'child-late');
      assert.equal(titleItem.rootSessionId, 'root-late');
      assert.equal(titleItem.rootSessionTitle, '迟到的根标题');
      assert.equal(
        afterTitle.sections.pendingQueue.counter,
        afterRelation.counter + 1,
        '根标题更新后先重发一次队列快照',
      );
      assert.equal(afterTitle.counter, afterRelation.counter + 2, '仅重发队列与工作状态，不重复递增版本');
      const titleWs = afterTitle.sections.workStatus.data;
      assert.equal(titleWs.waitingCount, 1);
      assert.equal(titleWs.state, 'waiting');
      assert.equal(titleWs.sessionId, 'root-late');
      assert.equal(titleWs.sessionTitle, '迟到的根标题');
      assert.equal(titleWs.task, '等待父会话关系？');
      assert.deepEqual(
        titleWs.roots.map((item) => [item.sessionId, item.sessionTitle, item.bucket]),
        [['root-late', '迟到的根标题', 'waiting']],
      );

      const view = viewOfSnapshot(afterTitle);
      assert.deepEqual(
        view.badges.map((badge) => badge.text),
        ['1 待处理'],
      );
      assert.equal(view.bubble.badgeCount, 1);
      assert.equal(view.bubble.dotState, 'waiting');
      assert.equal(view.bubble.text, '等待父会话关系？');
      const groups = groupInteractionsBySession(afterTitle.sections.pendingQueue.data);
      assert.equal(groups.length, 1);
      assert.equal(groups[0]!.sessionId, 'root-late');
      assert.equal(groups[0]!.sessionTitle, '迟到的根标题');
      assert.equal(groups[0]!.items.length, 1);
      assert.equal(sessionTabLabel(groups[0]!, 0), '[1] 提问 · 迟到的根标题');

      emitTurn(h.ctx, { id: 'root-late', title: '迟到的根标题' }, 'turn/start', 1);
      await settle();
      const afterNoop = await h.state();
      assert.equal(
        afterNoop.sections.pendingQueue.counter,
        afterTitle.sections.pendingQueue.counter,
        '根归属与标题未变化时不重发队列快照',
      );
      assert.equal(afterNoop.counter, afterTitle.counter, '无变化事件不递增状态版本');

      pendingAsk.controller.abort();
      await assert.rejects(pendingAsk.outcome);
    } finally {
      await h.close();
    }
  });
});
