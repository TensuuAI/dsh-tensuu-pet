/**
 * 待办条目的可见根会话归属与聚合：展示层按根会话计数，原始队列保留发起会话。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/pending-roots
 */
import type { PendingInteraction } from '../../shared/interaction.ts';

/** 可见根会话的最小身份信息。 */
export interface RootSessionRef {
  readonly sessionId: string;
  readonly title: string | null;
}

/** 把发起待办的会话解析为可见根会话。 */
export type RootSessionResolver = (sessionId: string) => RootSessionRef;

/** 一个可见根会话下的待办分组，组内保持队列升序。 */
export interface PendingRootGroup {
  readonly root: RootSessionRef;
  readonly items: readonly PendingInteraction[];
}

/** 取待办所属根会话；根标题缺失时，仅同会话条目回退到自身标题。 */
export function rootOfInteraction(item: PendingInteraction, resolveRoot: RootSessionResolver): RootSessionRef {
  const resolved = resolveRoot(item.sessionId);
  const sameSession = resolved.sessionId === item.sessionId;
  return {
    sessionId: resolved.sessionId,
    title: resolved.title ?? (sameSession ? item.sessionTitle : null),
  };
}

/** 为发布给渲染端的待办副本附加根会话归属。 */
export function withRootAttribution(
  items: readonly PendingInteraction[],
  resolveRoot: RootSessionResolver,
): readonly PendingInteraction[] {
  return items.map((item) => {
    const root = rootOfInteraction(item, resolveRoot);
    return { ...item, rootSessionId: root.sessionId, rootSessionTitle: root.title };
  });
}

/** 按可见根会话聚合待办；子代理与嵌套子代理的待办并入同一根，条目顺序不变。 */
export function groupPendingByRoot(
  items: readonly PendingInteraction[],
  resolveRoot: RootSessionResolver,
): readonly PendingRootGroup[] {
  const groups = new Map<string, { root: RootSessionRef; items: PendingInteraction[] }>();
  for (const item of items) {
    const root = rootOfInteraction(item, resolveRoot);
    const existing = groups.get(root.sessionId);
    if (!existing) {
      groups.set(root.sessionId, { root, items: [item] });
      continue;
    }
    if (root.title) existing.root = { sessionId: root.sessionId, title: root.title };
    existing.items.push(item);
  }
  return [...groups.values()];
}
