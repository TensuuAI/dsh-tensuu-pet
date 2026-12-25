/**
 * 从 DSH 客户端 sessions 列表判断当前主视图根会话。
 *
 * 以 `retainedBy.mainView > 0` 为准；`origin === 'subagent'` 沿父链归到可见根，
 * `origin === 'side'` 保持独立根。
 * @module @tensuuai/dsh-tensuu-pet/client/active-session
 */

/** 客户端会话行的最小视图。 */
export interface ClientSessionRow {
  readonly id?: string;
  readonly title?: string;
  readonly origin?: string;
  readonly parentId?: string;
  readonly parentSession?: string;
  readonly retainedBy?: { readonly mainView?: number };
  readonly header?: {
    readonly id?: string;
    readonly title?: string;
    readonly origin?: string;
    readonly parentSession?: string;
  };
}

/** sessions.list() 可能返回数组或带 byId 的快照。 */
export type ClientSessionList =
  | readonly ClientSessionRow[]
  | {
      readonly byId?: Readonly<Record<string, ClientSessionRow>>;
      readonly sessions?: readonly ClientSessionRow[];
    };

function rowsOf(list: ClientSessionList | null | undefined): ClientSessionRow[] {
  if (!list) return [];
  if (Array.isArray(list)) return [...list];
  const snapshot = list as {
    readonly byId?: Readonly<Record<string, ClientSessionRow>>;
    readonly sessions?: readonly ClientSessionRow[];
  };
  if (Array.isArray(snapshot.sessions)) return [...snapshot.sessions];
  if (snapshot.byId && typeof snapshot.byId === 'object') return Object.values(snapshot.byId);
  return [];
}

function rowId(row: ClientSessionRow): string | null {
  const id = row.id ?? row.header?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

function rowOrigin(row: ClientSessionRow | undefined): string | undefined {
  const origin = row?.origin ?? row?.header?.origin;
  return typeof origin === 'string' ? origin : undefined;
}

function rowParent(row: ClientSessionRow | undefined): string | undefined {
  const parent = row?.parentId ?? row?.parentSession ?? row?.header?.parentSession;
  return typeof parent === 'string' && parent.trim() ? parent.trim() : undefined;
}

/** 当前主视图会话 id；没有 retain 时返回 null。 */
export function mainViewSessionId(list: ClientSessionList | null | undefined): string | null {
  for (const row of rowsOf(list)) {
    const count = row.retainedBy?.mainView;
    if (typeof count === 'number' && count > 0) {
      const id = rowId(row);
      if (id) return id;
    }
  }
  return null;
}

/** 把主视图会话解析为可见根；side 保持自身。 */
export function resolveVisibleRootId(list: ClientSessionList | null | undefined, sessionId: string): string {
  const byId = new Map<string, ClientSessionRow>();
  for (const row of rowsOf(list)) {
    const id = rowId(row);
    if (id) byId.set(id, row);
  }
  const seen = new Set<string>();
  let current = sessionId;
  for (let depth = 0; depth < 16; depth += 1) {
    if (seen.has(current)) return current;
    seen.add(current);
    const row = byId.get(current);
    const origin = rowOrigin(row);
    if (origin === 'side' || origin === 'rewind' || origin !== 'subagent') {
      if (origin !== 'subagent') return current;
    }
    const parent = rowParent(row);
    if (!parent) return current;
    current = parent;
  }
  return current;
}

/** 页面可见且窗口聚焦时，返回应清除未读的根会话。 */
export function viewedRootSessionId(
  list: ClientSessionList | null | undefined,
  visibilityState: string,
  hasFocus: boolean,
): string | null {
  if (visibilityState !== 'visible' || !hasFocus) return null;
  const mainId = mainViewSessionId(list);
  if (!mainId) return null;
  return resolveVisibleRootId(list, mainId);
}
