/**
 * 工作流待办只覆盖需要人工介入的提问、审批、方案确认与续答。
 * 模型 `todo/write` 清单不走这里。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/human-todo-text
 */
import type { PendingInteraction, PendingQuestionItem } from '../../shared/interaction.ts';

function trimmed(value: string | undefined): string {
  return value?.trim() || '';
}

function approvalQuestionText(question: PendingQuestionItem['questions'][number] | undefined): string {
  const display = question?.intent?.kind === 'approval' ? question.intent.display?.question : undefined;
  return (
    trimmed(display?.zh) ||
    trimmed(display?.['zh-CN']) ||
    trimmed(display?.en) ||
    trimmed(question?.question) ||
    trimmed(question?.header)
  );
}

/** 底部气泡展示的一条人工待办文案。 */
export function humanTodoBubbleText(item: PendingInteraction): string {
  if (item.kind === 'approval') {
    return item.toolName ? `等待批准：${item.toolName}` : '等待你审批权限';
  }
  const question = item.questions[0];
  const questionText = trimmed(question?.question);
  const body = trimmed(question?.header) || questionText || '等待你回答问题';
  if (question?.intent?.kind === 'plan-review') return `方案确认：${questionText || body}`;
  if (question?.intent?.kind === 'approval') {
    return `高风险确认：${approvalQuestionText(question) || '等待你回答问题'}`;
  }
  if (item.mode === 'continued') return `待补答：${body}`;
  return body;
}

/** 队列按进入时间升序；最新一条人工待办在末尾。 */
export function latestPendingInteraction(items: readonly PendingInteraction[]): PendingInteraction | undefined {
  return items.length > 0 ? items[items.length - 1] : undefined;
}
