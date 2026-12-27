/**
 * 提问与权限审批的共享交互契约：队列条目形状、提交请求体校验与响应结果。
 * @module @tensuuai/dsh-tensuu-pet/shared/interaction
 */
import { z } from 'zod';
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';

/** 桌面端可提交的审批决定（不含系统级 cancelled / unavailable）。 */
export type UserApprovalDecision = 'allowed-once' | 'rejected';

/** 提问条目的待答模式：foreground 走实时瀑布流，continued 走 ctx.userQuestions.answer。 */
export type QuestionWaitMode = 'foreground' | 'continued';

/** 一条挂起中的用户提问。 */
export interface PendingQuestionItem {
  readonly kind: 'question';
  /** 队列内唯一标识。 */
  readonly id: string;
  /** 所属 DSH 会话 ID。 */
  readonly sessionId: string;
  /** 所属会话可读标题；未知时为 null。 */
  readonly sessionTitle: string | null;
  /** 展示用：所属可见根会话 ID；原始队列条目不带该字段。 */
  readonly rootSessionId?: string;
  /** 展示用：所属可见根会话标题；未知时为 null。 */
  readonly rootSessionTitle?: string | null;
  /** 关联的 tool call ID；非 timed 阻塞提问可能为 null。 */
  readonly callId: string | null;
  /** 当前提问处于实时瀑布流等待还是已转入后台续答。 */
  readonly mode: QuestionWaitMode;
  /** 若携带阻塞超时句柄，记录其 ID 以便用户打开卡片时调用 holdTimeout。 */
  readonly timeoutId: string | null;
  /** 是否已经对阻塞超时调用过 holdTimeout。 */
  readonly timeoutHeld: boolean;
  /** 进入队列的时间戳（毫秒）。 */
  readonly createdAtMs: number;
  /** 完整题目与选项列表（含 plan-review / approval intent）。 */
  readonly questions: readonly AskUserQuestionItem[];
}

/** 一条挂起中的工具权限审批。 */
export interface PendingApprovalItem {
  readonly kind: 'approval';
  /** 队列内唯一标识。 */
  readonly id: string;
  /** 所属 DSH 会话 ID。 */
  readonly sessionId: string;
  /** 所属会话可读标题；未知时为 null。 */
  readonly sessionTitle: string | null;
  /** 展示用：所属可见根会话 ID；原始队列条目不带该字段。 */
  readonly rootSessionId?: string;
  /** 展示用：所属可见根会话标题；未知时为 null。 */
  readonly rootSessionTitle?: string | null;
  /** 关联的 tool call ID；缺失时为 null。 */
  readonly callId: string | null;
  /** 申请权限的工具名称。 */
  readonly toolName: string;
  /** 发起审批的原始理由；缺失时为 null。 */
  readonly reason: string | null;
  /** 已按中文优先提取的展示理由；缺失时为 null。 */
  readonly displayReason: string | null;
  /** 进入队列的时间戳（毫秒）。 */
  readonly createdAtMs: number;
}

/** 多会话待处理队列中的统一条目。 */
export type PendingInteraction = PendingQuestionItem | PendingApprovalItem;

/** 单个问题答案项的提交校验 schema。 */
export const questionAnswerItemSchema = z
  .object({
    id: z.string().min(1),
    selected: z.array(z.string()),
    custom: z.string().max(4000).optional(),
  })
  .strict()
  .transform((item) => ({
    id: item.id,
    selected: item.selected,
    ...(item.custom === undefined ? {} : { custom: item.custom }),
  }));

/** `POST /interactions/:id/answer` 请求体校验 schema。 */
export const questionAnswerBodySchema = z
  .object({
    answers: z.array(questionAnswerItemSchema).min(1),
  })
  .strict();

/** `POST /interactions/:id/approve` 请求体校验 schema。 */
export const approvalDecisionBodySchema = z
  .object({
    decision: z.enum(['allowed-once', 'rejected']),
  })
  .strict();

/** 提交提问或审批的统一返回结果。 */
export type InteractionSubmitResult =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: 'not-found' | 'invalid-answer' | 'already-settled' | 'agent-unavailable' | 'submit-failed';
        readonly message: string;
      };
    };

/** 从 `questionAnswerBodySchema` 解析出与 DSH 对齐的答案结构。 */
export function parseQuestionAnswerBody(
  raw: unknown,
): { readonly ok: true; readonly answer: AskUserQuestionAnswer } | { readonly ok: false; readonly message: string } {
  const result = questionAnswerBodySchema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    return { ok: false, message: first?.message ?? 'invalid answer payload' };
  }
  return { ok: true, answer: { answers: result.data.answers } };
}
