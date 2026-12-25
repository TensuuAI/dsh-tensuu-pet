/**
 * 区分真人用户消息与 relay / 定时 / 提问回答等系统投递。
 * @module @tensuuai/dsh-tensuu-pet/host/session/user-message
 */

const NON_USER_SOURCE_KINDS = new Set([
  'retry',
  'agent-message',
  'subagent-settled',
  'team-message',
  'schedule',
  'user-question-reply',
  'tool-jobs',
]);

/** 读取 `user/message` 的 `data.source.kind`。 */
export function userMessageSourceKind(event: Record<string, unknown>): string | null {
  if (event.type !== 'user/message') return null;
  const data = event.data as { source?: { kind?: unknown; form?: unknown } } | undefined;
  const kind = data?.source?.kind;
  return typeof kind === 'string' && kind.trim() ? kind.trim() : null;
}

/** 仅 `source.kind === 'user'` 视为真人回合；缺省 kind 不当作用户输入。 */
export function isRealUserMessage(event: Record<string, unknown>): boolean {
  return userMessageSourceKind(event) === 'user';
}

/** 定时自动化投递。 */
export function isScheduleUserMessage(event: Record<string, unknown>): boolean {
  return userMessageSourceKind(event) === 'schedule';
}

/** 子代理、Team、Job、提问回答等非真人来源。 */
export function isRelayOrSystemUserMessage(event: Record<string, unknown>): boolean {
  const kind = userMessageSourceKind(event);
  if (!kind) return false;
  if (NON_USER_SOURCE_KINDS.has(kind)) return true;
  const form = (event.data as { source?: { form?: unknown } } | undefined)?.source?.form;
  return form === 'relay';
}
