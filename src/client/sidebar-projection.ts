/**
 * 侧栏主状态投影器：把 DSH 客户端公开状态表与会话目录折叠为互斥主状态。
 *
 * 数据源与过滤规则复刻 `@deepseek-ai/dsh-client-ui-workspace` 的行推导：
 * - `ctx.uiSession.sessionStatus`（getSnapshot / subscribe / readingReady）；
 * - `ctx.sessions.list`（ids/byId/phase/projectionsBySession）；
 * - `ctx.workspaces.list`（archivedSessionIds/phase）。
 * 互斥优先级：待办 > 运行（含侧栏计入的子代理）> 异常未读 > 未读 > 空闲；
 * 空白（blank）、归档、子代理和 side 会话不单独计数：前四类不产生状态点。
 * @module @tensuuai/dsh-tensuu-pet/client/sidebar-projection
 */
import {
  countSidebarSessions,
  emptySidebarAlignmentCounts,
  truncateSidebarTitle,
} from '../shared/sidebar-alignment.ts';
import type { SidebarBucket, SidebarSessionStatus } from '../shared/sidebar-alignment.ts';

/** 每会话 UI 状态行的最小视图（`uiSession.sessionStatus.getSnapshot()` 的值）。 */
export interface SessionStatusRow {
  readonly running?: boolean | undefined;
  readonly pendingInteraction?: { readonly kind?: string } | undefined;
  readonly completionUnread?: boolean | undefined;
  readonly completionFailed?: boolean | undefined;
}

/** 客户端会话目录行的最小视图（`sessions.list.getSnapshot().byId[id]`）。 */
export interface SessionSummaryRow {
  readonly id: string;
  readonly title?: string;
  readonly displayTitle?: string;
  readonly origin?: string;
  readonly running?: boolean;
  readonly blank?: boolean;
}

/** 客户端工作区快照的最小视图（`workspaces.list.getSnapshot()`）。 */
export interface WorkspaceSnapshotLike {
  readonly archivedSessionIds?: readonly string[];
  readonly phase?: string;
}

/** 可订阅的快照源最小结构。 */
export interface ObservableLike<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** 客户端状态表服务最小视图。 */
export interface SessionStatusServiceLike extends ObservableLike<ReadonlyMap<string, SessionStatusRow>> {
  readonly readingReady?: ObservableLike<boolean>;
}

/** 客户端上下文最小契约。 */
export interface SidebarClientContext {
  get(name: string): unknown;
}

/** 投影结果：`ready=false` 表示基线未到，空数据不得解释为空闲或已读。 */
export interface SidebarProjectionProjection {
  readonly ready: boolean;
  readonly sessions: readonly SidebarSessionStatus[];
  readonly counts: ReturnType<typeof emptySidebarAlignmentCounts>;
}

/** 侧栏可见行集合：排除子代理、side、空白与归档。 */
function rowsOfSessionList(list: unknown): readonly SessionSummaryRow[] {
  if (!list || typeof list !== 'object') return [];
  const snapshot = list as {
    ids?: readonly string[];
    byId?: Record<string, SessionSummaryRow>;
  };
  if (!Array.isArray(snapshot.ids) || !snapshot.byId || typeof snapshot.byId !== 'object') return [];
  const rows: SessionSummaryRow[] = [];
  for (const id of snapshot.ids) {
    const row = snapshot.byId[id];
    if (row && typeof row.id === 'string') rows.push(row);
  }
  return rows;
}

/** 读取父会话的子代理目录（`projectionsBySession[id].values.subagentCatalog`）。 */
function subagentIdsOf(list: unknown, sessionId: string): readonly string[] {
  if (!list || typeof list !== 'object') return [];
  const projections = (list as { projectionsBySession?: Record<string, unknown> }).projectionsBySession;
  if (!projections || typeof projections !== 'object') return [];
  const values = (projections[sessionId] as { values?: { subagentCatalog?: unknown } } | undefined)?.values;
  const catalog = values?.subagentCatalog;
  if (!Array.isArray(catalog)) return [];
  return catalog
    .map((child) => (child && typeof child === 'object' ? (child as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string');
}

/** 会话行 running 兜底（状态表缺该行时与侧栏行一致）。 */
function rowRunningOf(list: unknown, sessionId: string): boolean | undefined {
  const byId = (list as { byId?: Record<string, SessionSummaryRow> } | undefined)?.byId;
  return byId?.[sessionId]?.running;
}

/** 单个会话的互斥主状态；空闲返回 null（无状态点）。 */
function bucketOf(
  status: SessionStatusRow | undefined,
  ownRunning: boolean,
  runningSubagents: number,
): SidebarBucket | null {
  const kind = status?.pendingInteraction?.kind;
  if (kind === 'approval' || kind === 'plan-review' || kind === 'question') return 'waiting';
  if (ownRunning || runningSubagents > 0) return 'running';
  if (status?.completionUnread === true) {
    return status.completionFailed === true ? 'error_unread' : 'completed_unread';
  }
  return null;
}

/** 展示标题：空白行不参与；普通行回退 displayTitle，再回退会话 id。 */
function displayTitleOf(row: SessionSummaryRow): string {
  if (typeof row.title === 'string' && row.title.trim()) return truncateSidebarTitle(row.title.trim());
  if (typeof row.displayTitle === 'string' && row.displayTitle.trim()) {
    return truncateSidebarTitle(row.displayTitle.trim());
  }
  return truncateSidebarTitle(row.id);
}

/** 折叠目录、归档集合与状态表为互斥投影。 */
export function projectSidebarStatus(input: {
  sessionList: unknown;
  workspaceSnapshot: WorkspaceSnapshotLike | undefined;
  statusRows: ReadonlyMap<string, SessionStatusRow>;
  readingReady: boolean;
}): SidebarProjectionProjection {
  const list = input.sessionList;
  const sessionsReady = !!list && typeof list === 'object' && (list as { phase?: unknown }).phase === 'ready';
  const ready = sessionsReady && input.workspaceSnapshot?.phase === 'ready' && input.readingReady === true;
  if (!ready) {
    return { ready: false, sessions: [], counts: emptySidebarAlignmentCounts() };
  }
  const archived = new Set(input.workspaceSnapshot?.archivedSessionIds ?? []);
  const sessions: SidebarSessionStatus[] = [];
  for (const row of rowsOfSessionList(list)) {
    if (row.origin === 'subagent' || row.origin === 'side') continue;
    if (row.blank === true) continue;
    if (archived.has(row.id)) continue;
    const status = input.statusRows.get(row.id);
    const ownRunning = status?.running ?? row.running === true;
    const runningSubagents = subagentIdsOf(list, row.id).reduce((count, childId) => {
      const childRunning = input.statusRows.get(childId)?.running ?? rowRunningOf(list, childId);
      return count + (childRunning === true ? 1 : 0);
    }, 0);
    const bucket = bucketOf(status, ownRunning, runningSubagents);
    if (!bucket) continue;
    sessions.push({
      sessionId: row.id,
      title: displayTitleOf(row),
      bucket,
      runningSubagentCount: runningSubagents,
    });
  }
  return { ready: true, sessions, counts: countSidebarSessions(sessions) };
}

/** 解析客户端三个公开源（含 readingReady）；缺任一（0.3 或服务未就绪）返回 null，保持旧版模式。 */
export function resolveSidebarSources(ctx: SidebarClientContext): {
  sessionList: ObservableLike<unknown>;
  workspaceList: ObservableLike<WorkspaceSnapshotLike> | undefined;
  sessionStatus: SessionStatusServiceLike;
  readingReady: ObservableLike<boolean>;
} | null {
  const sessions = ctx.get('sessions') as { list?: unknown } | undefined;
  const workspace = ctx.get('workspaces') as { list?: unknown } | undefined;
  // `uiSession` 的命名空间属性只存在于 Context 代理上，`ctx.get('uiSession')` 返回服务实体本身；
  // 状态表以公开服务名 `uiSession:sessionStatus` 直接读取，不依赖 `uiSession.sessionStatus` 属性。
  const sessionStatus = ctx.get('uiSession:sessionStatus') as SessionStatusServiceLike | undefined;
  const sessionList = sessions?.list as ObservableLike<unknown> | undefined;
  if (
    typeof sessionList?.getSnapshot !== 'function' ||
    typeof sessionList?.subscribe !== 'function' ||
    typeof sessionStatus?.getSnapshot !== 'function' ||
    typeof sessionStatus?.subscribe !== 'function'
  ) {
    return null;
  }
  const workspaceList =
    typeof (workspace?.list as ObservableLike<WorkspaceSnapshotLike> | undefined)?.getSnapshot === 'function' &&
    typeof (workspace?.list as ObservableLike<WorkspaceSnapshotLike> | undefined)?.subscribe === 'function'
      ? (workspace?.list as ObservableLike<WorkspaceSnapshotLike>)
      : undefined;
  const readingReady = sessionStatus.readingReady;
  if (typeof readingReady?.getSnapshot !== 'function' || typeof readingReady?.subscribe !== 'function') {
    return null;
  }
  return {
    sessionList,
    workspaceList,
    sessionStatus,
    readingReady,
  };
}

/** 当前页面是否为 DSH 桌面主窗口：桌面壳注入的公开全局只在桌面入口设置。 */
export function isDesktopMainWindow(globalScope: unknown = globalThis): boolean {
  const scope = globalScope as {
    dshDesktopBoot?: unknown;
    __DSH_TRANSPORT__?: { ownsHost?: unknown };
  };
  return scope?.dshDesktopBoot !== undefined || scope?.__DSH_TRANSPORT__?.ownsHost === true;
}

/** 对齐通道能力：三个公开源均可用（桌面主窗口或纯 web 主界面）；否则保留旧版模式。 */
export function alignmentCapable(ctx: SidebarClientContext): boolean {
  return resolveSidebarSources(ctx) !== null;
}

function createInstanceId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  return `pet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * 建立侧栏投影订阅：源变化即提交完整快照，8 秒心跳维持来源存活。
 * 能力未建立（任一公开源缺失，如 0.3 宿主）时不提交任何帧并保持旧版模式；
 * 能力建立后才允许发送 `ready=false` 的未就绪帧。`surface` 仅是来源诊断信息，
 * 宿主不据此赋予优先级。`ctx.get` 缺服务时保持旧版模式。
 *
 * @returns 释放函数。
 */
export function startSidebarAlignment(
  ctx: SidebarClientContext,
  routePrefix: string,
  options: { readonly fetchImpl?: typeof fetch; readonly now?: () => number } = {},
): () => void {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const surface = isDesktopMainWindow() ? 'desktop-main' : 'web-client';
  const instanceId = createInstanceId();
  const startedAtMs = now();
  let disposed = false;
  let sources: ReturnType<typeof resolveSidebarSources> = null;
  let seq = 0;
  let pending: ReturnType<typeof setTimeout> | null = null;
  let retry: ReturnType<typeof setInterval> | null = null;
  const unsubscribers: (() => void)[] = [];

  const compute = () => {
    if (!sources) {
      return { ready: false, sessions: [], counts: emptySidebarAlignmentCounts() };
    }
    return projectSidebarStatus({
      sessionList: sources.sessionList.getSnapshot(),
      workspaceSnapshot: sources.workspaceList?.getSnapshot(),
      statusRows: sources.sessionStatus.getSnapshot(),
      readingReady: sources.readingReady.getSnapshot() === true,
    });
  };

  const post = (): void => {
    // 能力未建立时不发送任何帧：旧版/缺源页面不得让宿主切入严格对齐模式。
    if (disposed || !sources) return;
    const projection = compute();
    seq += 1;
    const frame = {
      ready: projection.ready,
      surface,
      instanceId,
      startedAtMs,
      seq,
      sessions: projection.sessions,
    };
    void Promise.resolve(
      fetchImpl(`${routePrefix}/sidebar-projection`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(frame),
        cache: 'no-store',
      }),
    ).catch(() => undefined);
  };

  const schedule = (): void => {
    if (disposed || pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      post();
    }, 20);
  };

  const attach = (): boolean => {
    sources = resolveSidebarSources(ctx);
    if (!sources) return false;
    unsubscribers.push(sources.sessionList.subscribe(schedule));
    if (sources.workspaceList) unsubscribers.push(sources.workspaceList.subscribe(schedule));
    unsubscribers.push(sources.sessionStatus.subscribe(schedule));
    unsubscribers.push(sources.readingReady.subscribe(schedule));
    const connection = ctx.get('connection') as
      | { generation?: { subscribe?: (listener: () => void) => () => void } }
      | undefined;
    if (typeof connection?.generation?.subscribe === 'function') {
      unsubscribers.push(connection.generation.subscribe(schedule));
    }
    return true;
  };

  if (attach()) {
    post();
  } else {
    let attempts = 0;
    retry = setInterval(() => {
      if (disposed) return;
      attempts += 1;
      const attached = attach();
      if (!attached && attempts < 120) return;
      if (retry !== null) {
        clearInterval(retry);
        retry = null;
      }
      if (attached) post();
    }, 500);
  }
  const heartbeat = setInterval(() => {
    if (disposed || pending !== null || !sources) return;
    post();
  }, 8000);

  return () => {
    disposed = true;
    if (pending !== null) clearTimeout(pending);
    if (retry !== null) clearInterval(retry);
    clearInterval(heartbeat);
    for (const off of unsubscribers) {
      try {
        off();
      } catch {
        /* 源已释放 */
      }
    }
  };
}
