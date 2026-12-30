/**
 * 会话事件过滤、元数据提取与 `continued` 提问解析辅助函数。
 * @module @tensuuai/dsh-tensuu-pet/host/session/filters
 */
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import type { HostContext, HostSessionLike, HostSessionTitleService } from '../context.ts';
import { resolveHostService } from '../context.ts';

/** 回复文本缓存上限（字符数），用于完成通知正文摘要。 */
const MAX_ASSISTANT_REPLY_CHARS = 2000;

/** 判定该会话是否为用户可见根会话；子代理事件仍会进入观察器，但会归到根上。 */
export function shouldTrackSession(session: HostSessionLike | undefined): boolean {
  const header = session?.header;
  if (!header) return true;
  if (header.origin === 'side' || header.origin === 'rewind') return true;
  if (header.origin === 'subagent') return false;
  if (
    typeof header.delegationDepth === 'number' &&
    Number.isFinite(header.delegationDepth) &&
    header.delegationDepth > 0
  ) {
    return false;
  }
  return true;
}

/** 提取会话 ID，缺失时返回 `'unknown'`。 */
export function sessionIdOf(session: HostSessionLike | undefined): string {
  const raw = session?.header?.id ?? session?.id;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : 'unknown';
}

/** 提取会话标题，空白或缺失时返回 null。 */
export function sessionTitleOf(session: HostSessionLike | undefined): string | null {
  const raw = session?.header?.title;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** 读取一条 `session/title` 日志事件中的标题文本；非该事件或空白返回 null。 */
export function sessionTitleEventOf(event: Record<string, unknown>): string | null {
  if (event.type !== 'session/title') return null;
  const raw = (event.data as { title?: unknown } | undefined)?.title;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/**
 * 按最新语义解析单个会话对象的标题：可选 `sessionTitle` 服务的日志快照优先于
 * `header.title`；旧版宿主没有该服务时保持 header 行为不变。
 *
 * 服务的 `get` 经会话投影折叠日志，要求会话暴露 `readonlyView`；不具备该视图的
 * 会话对象（如插件合成的会话事件）跳过服务读取，避免击穿观察器。
 */
export function resolvedSessionTitleOf(ctx: HostContext, session: HostSessionLike | undefined): string | null {
  if (!session) return null;
  const service = resolveHostService<HostSessionTitleService>(ctx, 'sessionTitle');
  const readable = typeof service?.get === 'function' && typeof session.readonlyView === 'function';
  const snapped = readable ? service.get?.(session) : undefined;
  const logged = typeof snapped?.title === 'string' ? snapped.title.trim() : '';
  if (logged) return logged;
  return sessionTitleOf(session);
}

/** 判断一条 `user/message` 事件是否来自定时自动化投递。 */
export function isAutomationUserMessage(event: Record<string, unknown>): boolean {
  if (event.type !== 'user/message') return false;
  const data = event.data as { source?: { kind?: unknown } } | undefined;
  return data?.source?.kind === 'schedule';
}

/** 从 `assistant/message` 事件提取最后一段纯文本回复。 */
export function extractAssistantReplyText(event: Record<string, unknown>): string | null {
  if (event.type !== 'assistant/message') return null;
  const content = (event.data as { message?: { content?: unknown } } | undefined)?.message?.content;
  if (!Array.isArray(content)) return null;
  for (let index = content.length - 1; index >= 0; index -= 1) {
    const block = content[index] as { type?: unknown; text?: unknown } | null;
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    const trimmed = block.text.trim();
    if (!trimmed) continue;
    return trimmed.length > MAX_ASSISTANT_REPLY_CHARS ? trimmed.slice(0, MAX_ASSISTANT_REPLY_CHARS) : trimmed;
  }
  return null;
}

/** 从 `ask_user_question` 的原始 JSON 参数中解析规范题目列表；失败返回 null。 */
export function parseAskUserQuestions(rawArgs: unknown): readonly AskUserQuestionItem[] | null {
  if (typeof rawArgs !== 'string') return null;
  try {
    const parsed = JSON.parse(rawArgs) as { questions?: unknown } | null;
    if (!Array.isArray(parsed?.questions) || parsed.questions.length === 0) return null;
    const items: AskUserQuestionItem[] = [];
    for (const rawItem of parsed.questions) {
      if (typeof rawItem !== 'object' || rawItem === null) return null;
      const record = rawItem as Record<string, unknown>;
      if (typeof record.id !== 'string' || !record.id || typeof record.question !== 'string' || !record.question) {
        return null;
      }
      const rawOptions = Array.isArray(record.options) ? record.options : undefined;
      const options = rawOptions
        ?.filter(
          (opt): opt is Record<string, unknown> =>
            typeof opt === 'object' && opt !== null && typeof (opt as Record<string, unknown>).label === 'string',
        )
        .map((opt) => ({
          label: String(opt.label),
          ...(typeof opt.description === 'string' && opt.description ? { description: opt.description } : {}),
        }));
      const multiSelect = record.multiSelect === true || record.multi_select === true;
      items.push({
        id: record.id,
        question: record.question,
        ...(typeof record.header === 'string' && record.header ? { header: record.header } : {}),
        ...(typeof record.detail === 'string' && record.detail ? { detail: record.detail } : {}),
        ...(options && options.length > 0 ? { options } : {}),
        ...(multiSelect ? { multiSelect: true } : {}),
      });
    }
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

/** 判断一条 `tool/result` 是否表示 timed `ask_user_question` 进入了 `continued` 后台等待。 */
export function isPendingQuestionToolResult(event: Record<string, unknown>): boolean {
  if (event.type !== 'tool/result') return false;
  const data = event.data as
    | {
        error?: { code?: unknown };
        message?: { content?: unknown };
      }
    | undefined;
  if (data?.error?.code === 'TOOL_OUTCOME_UNKNOWN') return true;
  const content = data?.message?.content;
  if (!Array.isArray(content)) return false;
  for (const block of content) {
    const item = block as { type?: unknown; text?: unknown } | null;
    if (item?.type !== 'text' || typeof item.text !== 'string') continue;
    try {
      const parsed = JSON.parse(item.text) as { pending?: unknown } | null;
      if (parsed?.pending === true) return true;
    } catch {
      /* 非 JSON 文本块 */
    }
  }
  return false;
}
