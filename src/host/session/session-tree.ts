/**
 * 根会话树：记录会话头，并把子代理/嵌套子代理归到用户可见根会话。
 *
 * `origin: 'side'` 与 `'rewind'` 保持独立可见根；只有 `origin: 'subagent'`
 * 或 `delegationDepth > 0` 的会话沿 `parentSession` 上溯。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-tree
 */
import type { HostSessionHeaderLike, HostSessionLike } from '../context.ts';

/** 解析根会话所需的最小会话头。 */
export interface SessionTreeMeta {
  readonly id: string;
  readonly parentSession?: string;
  readonly origin?: string;
  readonly delegationDepth?: number;
  readonly title?: string | null;
}

/** 从宿主会话对象提取树元数据；缺少 id 时返回 null。 */
export function sessionMetaOf(session: HostSessionLike | undefined): SessionTreeMeta | null {
  const header = session?.header;
  const id = typeof header?.id === 'string' && header.id.trim() ? header.id.trim() : session?.id?.trim();
  if (!id) return null;
  return metaFromHeader(id, header, session);
}

function metaFromHeader(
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
  const title = typeof header?.title === 'string' && header.title.trim() ? header.title.trim() : null;
  return {
    id,
    ...(parent ? { parentSession: parent } : {}),
    ...(origin ? { origin } : {}),
    ...(depth !== undefined ? { delegationDepth: depth } : {}),
    title: title ?? (typeof session?.header?.title === 'string' ? session.header.title : null),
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
