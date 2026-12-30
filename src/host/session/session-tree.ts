/**
 * 根会话树：记录会话头，并把子代理/嵌套子代理归到用户可见根会话。
 *
 * `origin: 'side'` 与 `'rewind'` 保持独立可见根；只有 `origin: 'subagent'`
 * 或 `delegationDepth > 0` 的会话沿 `parentSession` 上溯。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-tree
 */
import type { HostContext, HostSessionHeaderLike, HostSessionLike } from '../context.ts';
import { resolvedSessionTitleOf } from './filters.ts';

/** 解析根会话所需的最小会话头。 */
export interface SessionTreeMeta {
  readonly id: string;
  readonly parentSession?: string;
  readonly origin?: string;
  readonly delegationDepth?: number;
  readonly title?: string | null;
}

/** 从宿主会话对象提取树元数据；缺少 id 时返回 null。 */
export function sessionMetaOf(ctx: HostContext, session: HostSessionLike | undefined): SessionTreeMeta | null {
  const header = session?.header;
  const id = typeof header?.id === 'string' && header.id.trim() ? header.id.trim() : session?.id?.trim();
  if (!id) return null;
  return metaFromHeader(ctx, id, header, session);
}

function metaFromHeader(
  ctx: HostContext,
  id: string,
  header: HostSessionHeaderLike | null | undefined,
  session: HostSessionLike | undefined,
): SessionTreeMeta {
  const parent =
    typeof header?.parentSession === 'string' && header.parentSession.trim() ? header.parentSession.trim() : undefined;
  const origin = typeof header?.origin === 'string' && header.origin.trim() ? header.origin.trim() : undefined;
  const depth =
    typeof header?.delegationDepth === 'number' && Number.isFinite(header.delegationDepth)
      ? header.delegationDepth
      : undefined;
  const title = resolvedSessionTitleOf(ctx, session);
  return {
    id,
    ...(parent ? { parentSession: parent } : {}),
    ...(origin ? { origin } : {}),
    ...(depth !== undefined ? { delegationDepth: depth } : {}),
    title,
  };
}

/** 子代理会话：自身事件只贡献存活，不单独成为可见根。 */
export function isSubagentSession(meta: SessionTreeMeta | undefined): boolean {
  if (!meta) return false;
  if (meta.origin === 'side' || meta.origin === 'rewind') return false;
  if (meta.origin === 'subagent') return true;
  return typeof meta.delegationDepth === 'number' && meta.delegationDepth > 0;
}

/** 用户可见根：普通会话、side、rewind。 */
export function isVisibleRoot(meta: SessionTreeMeta | undefined): boolean {
  return !isSubagentSession(meta);
}

/** 内存中的会话树索引。 */
export class SessionTree {
  private readonly nodes = new Map<string, SessionTreeMeta>();

  /** 写入或合并一条会话头。 */
  remember(meta: SessionTreeMeta): void {
    const prev = this.nodes.get(meta.id);
    this.nodes.set(meta.id, {
      id: meta.id,
      parentSession: meta.parentSession ?? prev?.parentSession,
      origin: meta.origin ?? prev?.origin,
      delegationDepth: meta.delegationDepth ?? prev?.delegationDepth,
      title: meta.title ?? prev?.title ?? null,
    });
  }

  /** 只在根会话上写标题；子会话事件不得把自身标题借给根。 */
  setTitle(sessionId: string, title: string | null): void {
    const existing = this.nodes.get(sessionId);
    if (title === null) {
      if (existing && existing.title !== null) this.nodes.set(sessionId, { ...existing, title: null });
      return;
    }
    this.remember({ id: sessionId, title });
  }

  /** 读取已记录的会话头。 */
  get(sessionId: string): SessionTreeMeta | undefined {
    return this.nodes.get(sessionId);
  }

  /**
   * 把任意会话解析到可见根。
   *
   * 父头尚未出现时，若已知 `parentSession`，先把该父 id 当作临时根，避免子代理事件丢失。
   */
  resolveRootId(sessionId: string): string {
    const seen = new Set<string>();
    let current = sessionId;
    for (let depth = 0; depth < 16; depth += 1) {
      if (seen.has(current)) return current;
      seen.add(current);
      const meta = this.nodes.get(current);
      if (!meta) return current;
      if (isVisibleRoot(meta)) return current;
      const parent = meta.parentSession;
      if (!parent) return current;
      current = parent;
    }
    return current;
  }
}
