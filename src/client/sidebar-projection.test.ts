/**
 * 侧栏主状态投影测试：纯投影覆盖互斥优先级、过滤集合、基线就绪判定与桌面主窗口识别；
 * 来源解析与提交链路使用真实 Cordis Context、真实可订阅存储和本机 HTTP 采集服务做集成验证。
 * @module @tensuuai/dsh-tensuu-pet/client/sidebar-projection.test.ts
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { SIDEBAR_TITLE_MAX_LENGTH } from '../shared/sidebar-alignment.ts';
import {
  isDesktopMainWindow,
  projectSidebarStatus,
  resolveSidebarSources,
  startSidebarAlignment,
  type SessionStatusRow,
  type SidebarClientContext,
} from './sidebar-projection.ts';

const READY_WORKSPACES = { phase: 'ready', archivedSessionIds: ['archived-1'] };

function readyList() {
  return {
    phase: 'ready',
    ids: [
      'waiting-1',
      'running-1',
      'running-by-subagent',
      'unread-1',
      'error-1',
      'idle-1',
      'blank-1',
      'archived-1',
      'subagent-1',
      'subagent-unread',
      'side-1',
    ],
    byId: {
      'waiting-1': { id: 'waiting-1', title: '待确认', running: false, blank: false },
      'running-1': { id: 'running-1', title: '运行中', running: true, blank: false },
      'running-by-subagent': { id: 'running-by-subagent', title: '子代理运行', running: false, blank: false },
      'unread-1': { id: 'unread-1', displayTitle: '未读会话', running: false, blank: false },
      'error-1': { id: 'error-1', title: '异常会话', running: false, blank: false },
      'idle-1': { id: 'idle-1', title: '空闲', running: false, blank: false },
      'blank-1': { id: 'blank-1', title: '空白', running: false, blank: true },
      'archived-1': { id: 'archived-1', title: '归档', running: false, blank: false },
      'subagent-1': {
        id: 'subagent-1',
        title: '子代理',
        origin: 'subagent',
        parentId: 'running-by-subagent',
        running: true,
        blank: false,
      },
      'subagent-unread': {
        id: 'subagent-unread',
        title: '子代理未读',
        origin: 'subagent',
        parentId: 'waiting-1',
        running: false,
        blank: false,
      },
      'side-1': { id: 'side-1', title: '侧会话', origin: 'side', parentId: 'waiting-1', running: true, blank: false },
    },
    projectionsBySession: {
      'running-by-subagent': { values: { subagentCatalog: [{ id: 'subagent-1' }] } },
      'running-1': { values: { subagentCatalog: [{ id: 'subagent-1' }] } },
    },
  };
}

function readyStatuses(): Map<string, SessionStatusRow> {
  const statuses = new Map<string, SessionStatusRow>();
  statuses.set('waiting-1', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: true });
  statuses.set('running-1', { running: true, completionUnread: true });
  statuses.set('running-by-subagent', { running: false });
  statuses.set('unread-1', { running: false, completionUnread: true, completionFailed: false });
  statuses.set('error-1', { running: false, completionUnread: true, completionFailed: true });
  statuses.set('idle-1', { running: false, completionUnread: false });
  statuses.set('subagent-1', { running: true });
  statuses.set('subagent-unread', { running: false, completionUnread: true, completionFailed: true });
  statuses.set('side-1', { running: true });
  return statuses;
}

describe('projectSidebarStatus', () => {
  it('folds each visible session into one mutually exclusive sidebar bucket', () => {
    const projection = projectSidebarStatus({
      sessionList: readyList(),
      workspaceSnapshot: READY_WORKSPACES,
      statusRows: readyStatuses(),
      readingReady: true,
    });
    assert.equal(projection.ready, true);
    assert.deepEqual(projection.counts, { waiting: 1, running: 2, errorUnread: 1, completedUnread: 1 });
    const byId = new Map(projection.sessions.map((session) => [session.sessionId, session]));
    assert.equal(byId.get('waiting-1')?.bucket, 'waiting');
    assert.equal(byId.get('waiting-1')?.title, '待确认');
    assert.equal(byId.get('running-1')?.bucket, 'running');
    assert.equal(byId.get('running-by-subagent')?.bucket, 'running');
    assert.equal(byId.get('running-by-subagent')?.runningSubagentCount, 1);
    assert.equal(byId.get('unread-1')?.bucket, 'completed_unread');
    assert.equal(byId.get('unread-1')?.title, '未读会话');
    assert.equal(byId.get('error-1')?.bucket, 'error_unread');
    for (const excluded of ['idle-1', 'blank-1', 'archived-1', 'subagent-1', 'subagent-unread', 'side-1']) {
      assert.equal(byId.has(excluded), false, `${excluded} 不应进入任何桶`);
    }
    assert.equal(
      projection.sessions.filter((session) => session.sessionId === 'subagent-1').length +
        projection.sessions.filter((session) => session.sessionId === 'side-1').length,
      0,
      '子代理与 side 的 running 不单独或重复计数',
    );
  });

  it('truncates oversized titles to the shared route limit without splitting surrogate pairs', () => {
    const projection = projectSidebarStatus({
      sessionList: {
        phase: 'ready',
        ids: ['emoji-1', 'cjk-1', 'straddle-1', 'boundary-1'],
        byId: {
          'emoji-1': { id: 'emoji-1', title: `${'👍'.repeat(120)}尾巴`, running: false, blank: false },
          'cjk-1': { id: 'cjk-1', title: '测'.repeat(250), running: true, blank: false },
          'straddle-1': { id: 'straddle-1', title: `${'a'.repeat(199)}👍尾`, running: false, blank: false },
          'boundary-1': { id: 'boundary-1', title: '界'.repeat(200), running: false, blank: false },
        },
        projectionsBySession: {},
      },
      workspaceSnapshot: READY_WORKSPACES,
      statusRows: new Map<string, SessionStatusRow>([
        ['emoji-1', { running: false, completionUnread: true, completionFailed: false }],
        ['cjk-1', { running: true }],
        ['straddle-1', { running: false, pendingInteraction: { kind: 'approval' } }],
        ['boundary-1', { running: false, completionUnread: true, completionFailed: true }],
      ]),
      readingReady: true,
    });
    assert.equal(projection.ready, true);
    const byId = new Map(projection.sessions.map((session) => [session.sessionId, session]));
    assert.equal(byId.size, 4, '其余会话保持原有投影行为');
    assert.equal(byId.get('emoji-1')?.title, '👍'.repeat(100), '代理对整对保留，截到 200 码元');
    assert.equal(byId.get('cjk-1')?.title, '测'.repeat(200));
    assert.equal(byId.get('straddle-1')?.title, 'a'.repeat(199), '末位代理对高位回退一位');
    assert.equal(byId.get('boundary-1')?.title, '界'.repeat(200), '上限内标题原样保留');
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
    for (const session of projection.sessions) {
      assert.ok(session.title.length <= SIDEBAR_TITLE_MAX_LENGTH, `${session.sessionId} 不超路由上限`);
      assert.equal(loneSurrogate.test(session.title), false, `${session.sessionId} 截断后不含孤立代理项`);
    }
  });

  it('does not treat a not-ready baseline as an empty or idle sidebar', () => {
    for (const overrides of [
      { sessionList: { ...readyList(), phase: 'pending' } },
      { workspaceSnapshot: { phase: 'pending', archivedSessionIds: [] } },
      { workspaceSnapshot: undefined },
      { readingReady: false },
    ]) {
      const projection = projectSidebarStatus({
        sessionList: readyList(),
        workspaceSnapshot: READY_WORKSPACES,
        statusRows: readyStatuses(),
        readingReady: true,
        ...overrides,
      });
      assert.equal(projection.ready, false);
      assert.deepEqual(projection.counts, { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 });
      assert.deepEqual(projection.sessions, []);
    }
  });

  it('accepts a ready empty catalog as truly no visible sessions', () => {
    const projection = projectSidebarStatus({
      sessionList: { phase: 'ready', ids: [], byId: {}, projectionsBySession: {} },
      workspaceSnapshot: { phase: 'ready', archivedSessionIds: [] },
      statusRows: new Map(),
      readingReady: true,
    });
    assert.equal(projection.ready, true);
    assert.deepEqual(projection.counts, { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 });
    assert.deepEqual(projection.sessions, []);
  });

  it('ignores non-visible pending kinds and keeps the sidebar priority order', () => {
    const statuses = new Map<string, SessionStatusRow>([
      ['waiting-1', { pendingInteraction: { kind: 'approval' }, running: true, completionUnread: true }],
      ['running-1', { running: true, completionUnread: true, completionFailed: true }],
      ['idle-1', { pendingInteraction: { kind: 'other' }, completionUnread: false }],
    ]);
    const projection = projectSidebarStatus({
      sessionList: readyList(),
      workspaceSnapshot: READY_WORKSPACES,
      statusRows: statuses,
      readingReady: true,
    });
    const byId = new Map(projection.sessions.map((session) => [session.sessionId, session]));
    assert.equal(byId.get('waiting-1')?.bucket, 'waiting');
    assert.equal(byId.get('running-1')?.bucket, 'running');
    assert.equal(byId.has('idle-1'), false);
  });
});

interface SessionListLike {
  readonly phase: string;
  readonly ids: readonly string[];
  readonly byId: Record<string, { id: string; title?: string; running?: boolean; blank?: boolean }>;
  readonly projectionsBySession: Record<string, unknown>;
}

interface WorkspaceListLike {
  readonly phase: string;
  readonly archivedSessionIds: readonly string[];
}

/** 真实可订阅状态存储：实现 dsh-client-store 快照契约（getSnapshot/subscribe），供测试驱动源变化。 */
class RealSnapshotStore<T> {
  private value: T;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T) {
    this.value = initial;
  }

  getSnapshot(): T {
    return this.value;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  set(next: T): void {
    this.value = next;
    for (const listener of [...this.listeners]) listener();
  }
}

function createStatusService() {
  const rows = new RealSnapshotStore<Map<string, SessionStatusRow>>(new Map());
  const readingReady = new RealSnapshotStore(false);
  const service = {
    getSnapshot: () => rows.getSnapshot(),
    subscribe: (listener: () => void) => rows.subscribe(listener),
    readingReady,
  };
  return { rows, readingReady, service };
}

describe('resolveSidebarSources and main-window detection over a real Cordis Context', () => {
  it('returns null when the 0.4 client status service is absent', () => {
    const ctx = new Context();
    ctx.provide('sessions', {
      list: new RealSnapshotStore<SessionListLike>({
        phase: 'pending',
        ids: [],
        byId: {},
        projectionsBySession: {},
      }),
    });
    ctx.provide('uiWorkspace', { openSession: () => undefined });
    assert.equal(resolveSidebarSources(ctx), null);
  });

  it('resolves the three public sources by direct service name without relying on the namespace proxy', () => {
    const sessionList = new RealSnapshotStore<SessionListLike>({
      phase: 'pending',
      ids: [],
      byId: {},
      projectionsBySession: {},
    });
    const status = createStatusService();
    const ctx = new Context();
    ctx.provide('sessions', { list: sessionList });
    ctx.provide('workspaces', {
      list: new RealSnapshotStore<WorkspaceListLike>({ phase: 'pending', archivedSessionIds: [] }),
    });
    ctx.provide('uiSession:sessionStatus', status.service);
    const resolved = resolveSidebarSources(ctx);
    assert.ok(resolved);
    assert.equal(resolved.sessionList, sessionList);
    assert.equal(resolved.sessionStatus, status.service);
    assert.equal(resolved.readingReady?.getSnapshot(), false);

    const namespaceOnly = new Context();
    namespaceOnly.provide('sessions', { list: sessionList });
    namespaceOnly.provide('uiSession', { sessionStatus: status.service });
    assert.equal(resolveSidebarSources(namespaceOnly), null, 'ctx.get(uiSession) 返回服务实体，不应假设带命名空间属性');
  });

  it('recognizes the desktop shell entry globals only', () => {
    assert.equal(isDesktopMainWindow({}), false);
    assert.equal(isDesktopMainWindow({ dshDesktopBoot: { failed: () => undefined, ready: () => undefined } }), true);
    assert.equal(isDesktopMainWindow({ __DSH_TRANSPORT__: { ownsHost: true } }), true);
    assert.equal(isDesktopMainWindow({ __DSH_TRANSPORT__: { ownsHost: false } }), false);
  });
});

interface ReceivedProjection {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly contentType: string | undefined;
  readonly body: Record<string, unknown>;
}

/** 真实本机 HTTP 采集服务：node:http 监听 127.0.0.1 随机端口，记录真实的 POST 请求。 */
async function startCollectingServer() {
  const received: ReceivedProjection[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ ok: true, accepted: true }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('collecting server did not expose a port');
  const routePrefix = `http://127.0.0.1:${address.port}/dsh-tensuu-pet`;
  const close = async (): Promise<void> => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    await closed;
    server.closeAllConnections();
  };
  return { received, routePrefix, close };
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for the expected HTTP request');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('startSidebarAlignment over real HTTP and a real Cordis Context', () => {
  it('never posts when the public sources are missing (0.3 host keeps the legacy mode)', async () => {
    const server = await startCollectingServer();
    const ctx = new Context();
    ctx.provide('sessions', {
      list: new RealSnapshotStore<SessionListLike>({
        phase: 'ready',
        ids: [],
        byId: {},
        projectionsBySession: {},
      }),
    });
    const dispose = startSidebarAlignment(ctx as unknown as SidebarClientContext, server.routePrefix);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.deepEqual(server.received, []);
    } finally {
      dispose();
      await server.close();
      await ctx.fiber.dispose();
    }
  });

  it('sends a not-ready first frame, then a ready projection after real store updates, and stops after dispose', async () => {
    const server = await startCollectingServer();
    const ctx = new Context();
    const sessionList = new RealSnapshotStore<SessionListLike>({
      phase: 'pending',
      ids: [],
      byId: {},
      projectionsBySession: {},
    });
    const workspaceList = new RealSnapshotStore<WorkspaceListLike>({ phase: 'pending', archivedSessionIds: [] });
    const status = createStatusService();
    ctx.provide('sessions', { list: sessionList });
    ctx.provide('workspaces', { list: workspaceList });
    ctx.provide('uiSession:sessionStatus', status.service);
    const dispose = startSidebarAlignment(ctx as unknown as SidebarClientContext, server.routePrefix);
    try {
      await waitFor(() => server.received.length >= 1, 3000);
      const first = server.received[0]!;
      assert.equal(first.method, 'POST');
      assert.equal(first.url, '/dsh-tensuu-pet/sidebar-projection');
      assert.equal(first.contentType, 'application/json');
      assert.equal(first.body.ready, false);
      assert.deepEqual(first.body.sessions, []);
      assert.equal(first.body.surface, 'web-client');
      assert.equal(first.body.seq, 1);
      assert.equal(typeof first.body.instanceId, 'string');

      sessionList.set({
        phase: 'ready',
        ids: ['s1'],
        byId: { s1: { id: 's1', title: '异常未读', running: false, blank: false } },
        projectionsBySession: {},
      });
      workspaceList.set({ phase: 'ready', archivedSessionIds: [] });
      status.rows.set(
        new Map<string, SessionStatusRow>([['s1', { completionUnread: true, completionFailed: true, running: false }]]),
      );
      status.readingReady.set(true);

      await waitFor(() => server.received.length >= 2, 3000);
      const second = server.received[1]!;
      assert.equal(second.method, 'POST');
      assert.equal(second.body.ready, true);
      assert.equal(second.body.instanceId, first.body.instanceId);
      assert.equal(second.body.seq, 2);
      assert.deepEqual(second.body.sessions, [
        { sessionId: 's1', title: '异常未读', bucket: 'error_unread', runningSubagentCount: 0 },
      ]);

      dispose();
      status.rows.set(new Map<string, SessionStatusRow>());
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(server.received.length, 2, 'dispose 后取消订阅，不再提交');
    } finally {
      dispose();
      await server.close();
      await ctx.fiber.dispose();
    }
  });
});
