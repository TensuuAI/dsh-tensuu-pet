/**
 * 用户提交答案的严格领域校验：对照原题目列表校验题号、单选/多选、选项白名单与 intent 约束。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/validate-answer
 */
import type {
  AskUserQuestionAnswer,
  AskUserQuestionAnswerItem,
  AskUserQuestionItem,
} from '@deepseek-ai/dsh-user-questions';

/** 答案校验结果。 */
export type AnswerValidationResult =
  | { readonly ok: true; readonly answer: AskUserQuestionAnswer }
  | { readonly ok: false; readonly message: string };

/** 校验单个题目的作答是否符合题目定义与 intent 规则。 */
function validateSingleItem(
  question: AskUserQuestionItem,
  submitted: AskUserQuestionAnswerItem,
):
  | { readonly ok: true; readonly normalized: AskUserQuestionAnswerItem }
  | { readonly ok: false; readonly message: string } {
  const options = question.options ?? [];
  const allowedLabels = new Set(options.map((opt) => opt.label));
  const selected = Array.from(new Set(submitted.selected));
  const custom = submitted.custom?.trim() || undefined;

  if (options.length > 0) {
    const unknown = selected.find((label) => !allowedLabels.has(label));
    if (unknown !== undefined) {
      return { ok: false, message: `题目「${question.id}」包含不存在的选项：${unknown}` };
    }
  }

  if (question.intent?.kind === 'approval') {
    if (selected.length !== 1 || custom !== undefined) {
      return { ok: false, message: `审批题「${question.id}」必须且只能选择一个固定操作` };
    }
    return { ok: true, normalized: { id: question.id, selected } };
  }

  const allowMultiple = question.multiSelect === true;
  if (!allowMultiple && selected.length > 1) {
    return { ok: false, message: `单选题「${question.id}」不能同时选择多个选项` };
  }

  if (selected.length === 0 && custom === undefined) {
    return { ok: false, message: `题目「${question.id}」尚未选择选项或填写自定义回答` };
  }

  return {
    ok: true,
    normalized: {
      id: question.id,
      selected,
      ...(custom === undefined ? {} : { custom }),
    },
  };
}

/**
 * 对照题目定义校验并归一化整批答案，确保与 DSH `UserQuestionService` 契约完全一致。
 *
 * @param questions - 挂起中的题目定义列表。
 * @param answer - 桌面端提交的结构化答案批次。
 * @returns 归一化后的安全答案，或可读的校验失败原因。
 */
export function validateAnswerBatch(
  questions: readonly AskUserQuestionItem[],
  answer: AskUserQuestionAnswer,
): AnswerValidationResult {
  const byId = new Map<string, AskUserQuestionAnswerItem>();
  for (const item of answer.answers) {
    if (byId.has(item.id)) {
      return { ok: false, message: `题目「${item.id}」重复提交了答案` };
    }
    byId.set(item.id, item);
  }
  if (byId.size !== questions.length) {
    return {
      ok: false,
      message: `需要回答全部 ${questions.length} 道题，当前仅收到 ${byId.size} 道`,
    };
  }
  const normalized: AskUserQuestionAnswerItem[] = [];
  for (const question of questions) {
    const submitted = byId.get(question.id);
    if (submitted === undefined) {
      return { ok: false, message: `缺少题目「${question.id}」的答案` };
    }
    const checked = validateSingleItem(question, submitted);
    if (!checked.ok) return checked;
    normalized.push(checked.normalized);
  }
  return { ok: true, answer: { answers: normalized } };
}
