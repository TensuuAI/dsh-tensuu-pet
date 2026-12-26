/**
 * plan-review 桌面展示副本：在宿主入队前把 DSH 已知的固定英文文案替换为中文，
 * 并维护“展示选项 label → 原始选项 label”的答案还原映射。
 *
 * 只翻译固定字符串：未知或已本地化的文案保留原样，不翻译模型撰写的 plan 详情正文。
 * 答案必须保持协议值：桌面端按展示 label 作答，提交前经映射还原为原始 label。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/plan-review-desktop-copy
 */
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';

/** DSH plan-mode 在 `exit_plan_mode` 里发出的固定英文 header。 */
const PLAN_HEADER_EN = 'Plan review';
/** DSH plan-mode 固定英文题干。 */
const PLAN_QUESTION_EN = 'Approve this plan and leave plan mode?';

/** DSH plan-mode 固定英文选项的中文展示文案；enDescription 之外的原描述保持原样。 */
interface PlanOptionCopy {
  readonly display: string;
  readonly enDescription?: string;
  readonly zhDescription?: string;
}

/** 固定英文选项 label 到中文展示文案的映射；缺省选项保持原样。 */
const PLAN_OPTION_ZH: ReadonlyMap<string, PlanOptionCopy> = new Map([
  [
    'Approve',
    {
      display: '同意执行',
      enDescription: 'Leave plan mode; the plan is carried out from the next step.',
      zhDescription: '退出计划模式，从下一步开始执行这份计划。',
    },
  ],
  [
    'Keep planning',
    {
      display: '继续规划',
      enDescription: 'Stay in plan mode; feedback goes back to the model.',
      zhDescription: '留在计划模式；反馈会返回给模型。',
    },
  ],
]);

/** plan-review 桌面展示副本与答案还原映射。 */
export interface PlanReviewDesktopCopy {
  /** 展示用题目列表；未发生任何本地化时与原列表为同一引用。 */
  readonly questions: readonly AskUserQuestionItem[];
  /** 展示选项 label → 原始选项 label；未命中映射时原样返回。 */
  readonly restoreLabel: (questionId: string, displayLabel: string) => string;
}

/** 单题的翻译对：original 为协议选项 label，display 为桌面展示 label。 */
interface LabelPair {
  readonly original: string;
  readonly display: string;
  /** 仅当选项描述与该固定英文完全一致时才替换为中文描述。 */
  readonly enDescription?: string;
  readonly zhDescription?: string;
}

/**
 * 计算单题可安全使用的翻译对：仅翻译 DSH plan-mode 的固定英文选项 label；
 * 展示 label 与该题任一原始 label 重名时返回空列表，放弃选项本地化以避免还原歧义。
 */
function labelPairsOf(question: AskUserQuestionItem): readonly LabelPair[] | null {
  if (question.intent?.kind !== 'plan-review') return null;
  const originalLabels = new Set((question.options ?? []).map((option) => option.label));
  const pairs: LabelPair[] = [];
  for (const label of originalLabels) {
    const copy = PLAN_OPTION_ZH.get(label);
    if (copy === undefined) continue;
    if (originalLabels.has(copy.display)) return [];
    pairs.push({
      original: label,
      display: copy.display,
      ...(copy.enDescription === undefined ? {} : { enDescription: copy.enDescription }),
      ...(copy.zhDescription === undefined ? {} : { zhDescription: copy.zhDescription }),
    });
  }
  return pairs;
}

/** 计算单题的中文展示副本；题面与选项均无可翻译内容时返回 null，保持原样。 */
function localizedQuestionCopy(question: AskUserQuestionItem, pairs: readonly LabelPair[]): AskUserQuestionItem | null {
  const byOriginal = new Map(pairs.map((pair) => [pair.original, pair]));
  const options = question.options?.map((option) => {
    const pair = byOriginal.get(option.label);
    if (pair === undefined) return option;
    const description =
      pair.enDescription !== undefined && option.description === pair.enDescription
        ? pair.zhDescription
        : option.description;
    return {
      ...option,
      label: pair.display,
      ...(description === option.description ? {} : { description }),
    };
  });
  const header = question.header === PLAN_HEADER_EN ? '计划待审' : question.header;
  const text = question.question === PLAN_QUESTION_EN ? '同意执行这份计划并退出计划模式？' : question.question;
  const optionsChanged = pairs.length > 0;
  const intent = question.intent;
  let nextIntent = intent;
  if (intent?.kind === 'plan-review') {
    const display = byOriginal.get(intent.approve)?.display;
    if (display !== undefined && display !== intent.approve) {
      nextIntent = { ...intent, approve: display };
    }
  }
  if (!optionsChanged && header === question.header && text === question.question && nextIntent === intent) {
    return null;
  }
  return {
    ...question,
    header,
    question: text,
    ...(nextIntent === intent ? {} : { intent: nextIntent }),
    ...(optionsChanged ? { options } : {}),
  };
}

/** 按题目 id 反查唯一原始题目的翻译对；同 id 重复或题目缺失时不还原。 */
function restoreOriginalLabel(
  originalQuestions: readonly AskUserQuestionItem[],
  questionId: string,
  displayLabel: string,
): string {
  let original: AskUserQuestionItem | null = null;
  for (const question of originalQuestions) {
    if (question.id !== questionId) continue;
    if (original !== null) return displayLabel;
    original = question;
  }
  const hit = original ? labelPairsOf(original)?.find((pair) => pair.display === displayLabel) : undefined;
  return hit ? hit.original : displayLabel;
}

/**
 * 为宿主入队生成展示副本：翻译 DSH plan-mode 的固定英文文案，其余题目保持原样。
 * 原始题目对象不做任何修改。
 */
export function planReviewDesktopQuestions(originalQuestions: readonly AskUserQuestionItem[]): PlanReviewDesktopCopy {
  const copies = originalQuestions.map((question) => {
    const pairs = labelPairsOf(question);
    return pairs === null ? null : localizedQuestionCopy(question, pairs);
  });
  if (copies.every((copy) => copy === null)) {
    return { questions: originalQuestions, restoreLabel: (_id, label) => label };
  }
  return {
    questions: originalQuestions.map((question, index) => copies[index] ?? question),
    restoreLabel: (questionId, displayLabel) => restoreOriginalLabel(originalQuestions, questionId, displayLabel),
  };
}

/** 把展示 label 组成的桌面答案还原为原始协议值组成的答案；结构其余字段保持不变。 */
export function restoreAnswerLabels(copy: PlanReviewDesktopCopy, answer: AskUserQuestionAnswer): AskUserQuestionAnswer {
  return {
    answers: answer.answers.map((item) => ({
      ...item,
      selected: item.selected.map((label) => copy.restoreLabel(item.id, label)),
    })),
  };
}
