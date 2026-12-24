/**
 * 通知帧到原生系统通知文案的纯函数映射。
 * @module @tensuuai/dsh-tensuu-pet/shared/notify
 */
import { NOTIFY_ICONS } from './constants.ts';

/** 通知正文最大码点数（含省略号）。 */
export const MAX_NOTIFY_BODY_CHARS = 84;

/** 通知标题最大码点数（含省略号）。 */
const MAX_NOTIFY_TITLE_CHARS = 32;

/** 宿主推送给桌面端的一条系统通知帧。 */
export type NotifyFrame =
  | {
      readonly kind: 'question';
      readonly id: string;
      readonly interactionId: string;
      readonly sessionId: string;
      readonly sessionTitle: string | null;
      readonly questionText: string;
      readonly questionCount: number;
    }
  | {
      readonly kind: 'approval';
      readonly id: string;
      readonly interactionId: string;
      readonly sessionId: string;
      readonly sessionTitle: string | null;
      readonly toolName: string;
      readonly reason: string | null;
    }
  | {
      readonly kind: 'done';
      readonly id: string;
      readonly sessionId: string;
      readonly sessionTitle: string | null;
      readonly replyText: string;
    }
  | {
      readonly kind: 'error';
      readonly id: string;
      readonly sessionId: string | null;
      readonly sessionTitle: string | null;
      readonly message: string;
    }
  | {
      readonly kind: 'truncated';
      readonly id: string;
      readonly sessionId: string;
      readonly sessionTitle: string | null;
    };

/** 桌面端原生系统通知展示载荷。 */
export interface DesktopNotificationPayload {
  readonly id: string;
  readonly kind: NotifyFrame['kind'];
  readonly title: string;
  readonly body: string;
  readonly icon: string;
  readonly sessionId: string | null;
  readonly interactionId: string | null;
}

/** 压平空白与换行。 */
function collapseSpaces(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** 按码点截断并在超出时追加省略号。 */
export function clipText(text: string, maxChars = MAX_NOTIFY_BODY_CHARS): string {
  const flat = collapseSpaces(text);
  const chars = Array.from(flat);
  if (chars.length <= maxChars) return flat;
  return `${chars
    .slice(0, Math.max(1, maxChars - 1))
    .join('')
    .trimEnd()}…`;
}

/** 去掉常见 Markdown 围栏与行内修饰，提取纯文本用于通知正文。 */
export function stripMarkdown(raw: string): string {
  const cleaned = raw
    .replace(/```[^\n]*\n[\s\S]*?```/gu, ' ')
    .replace(/~~~[^\n]*\n[\s\S]*?~~~/gu, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/[*_~>#]+/gu, ' ');
  return collapseSpaces(cleaned);
}

/** 生成通知标题：优先会话名，缺省回落事件标签。 */
function titleOf(sessionTitle: string | null, fallback: string): string {
  const trimmed = sessionTitle?.trim();
  return clipText(trimmed || fallback, MAX_NOTIFY_TITLE_CHARS);
}

/**
 * 把会话 ID 压成短通知 tag。
 *
 * Windows 通知 tag 过长会被系统丢弃，因此不用原始 sessionId。
 */
export function sessionNotifyTag(sessionId: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash ^= sessionId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).slice(0, 7);
}

/** 将宿主通知帧映射为桌面系统通知载荷。 */
export function frameToNotification(frame: NotifyFrame): DesktopNotificationPayload {
  switch (frame.kind) {
    case 'question': {
      const plain = stripMarkdown(frame.questionText);
      const suffix = frame.questionCount > 1 ? `（共 ${frame.questionCount} 题）` : '';
      return {
        id: frame.id,
        kind: frame.kind,
        title: titleOf(frame.sessionTitle, 'DSH 需要你回答'),
        body: clipText(plain ? `待回答${suffix}：${plain}` : `有 ${frame.questionCount} 个问题等待你的选择`),
        icon: NOTIFY_ICONS.question,
        sessionId: frame.sessionId,
        interactionId: frame.interactionId,
      };
    }
    case 'approval': {
      const reason = frame.reason ? stripMarkdown(frame.reason) : '';
      const detail = reason ? `工具「${frame.toolName}」：${reason}` : `工具「${frame.toolName}」申请执行权限`;
      return {
        id: frame.id,
        kind: frame.kind,
        title: titleOf(frame.sessionTitle, 'DSH 权限审批'),
        body: clipText(`需要批准：${detail}`),
        icon: NOTIFY_ICONS.approval,
        sessionId: frame.sessionId,
        interactionId: frame.interactionId,
      };
    }
    case 'done': {
      const plain = stripMarkdown(frame.replyText);
      return {
        id: frame.id,
        kind: frame.kind,
        title: titleOf(frame.sessionTitle, 'DSH 任务完成'),
        body: clipText(plain || '本轮任务已完成'),
        icon: NOTIFY_ICONS.done,
        sessionId: frame.sessionId,
        interactionId: null,
      };
    }
    case 'error': {
      const plain = stripMarkdown(frame.message);
      return {
        id: frame.id,
        kind: frame.kind,
        title: titleOf(frame.sessionTitle, 'DSH 执行失败'),
        body: clipText(plain ? `执行失败：${plain}` : '任务执行遇到错误'),
        icon: NOTIFY_ICONS.error,
        sessionId: frame.sessionId,
        interactionId: null,
      };
    }
    case 'truncated': {
      return {
        id: frame.id,
        kind: frame.kind,
        title: titleOf(frame.sessionTitle, 'DSH 输出已截断'),
        body: '本轮输出已达到 token 上限，请查看会话',
        icon: NOTIFY_ICONS.truncated,
        sessionId: frame.sessionId,
        interactionId: null,
      };
    }
  }
}
