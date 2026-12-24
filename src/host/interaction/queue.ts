/**
 * 多会话待处理交互队列：统一管理来自各 DSH 会话的待回答提问与待审批请求。
 *
 * 只持有挂起条目与提交回调，不直接依赖 Cordis 事件循环；每次增删改通过 onChange 通知状态中枢。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/queue
 */
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import type {
  InteractionSubmitResult,
  PendingApprovalItem,
  PendingInteraction,
  PendingQuestionItem,
  QuestionWaitMode,
  UserApprovalDecision,
} from '../../shared/interaction.ts';
import { validateAnswerBatch } from './validate-answer.ts';

/** 注册一条挂起提问所需的回调与元数据。 */
export interface EnqueueQuestionInput {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle?: string | null;
  readonly callId?: string | null;
  readonly mode: QuestionWaitMode;
  readonly timeoutId?: string | null;
  readonly createdAtMs?: number;
  readonly questions: readonly AskUserQuestionItem[];
  readonly onSubmit: (answer: AskUserQuestionAnswer) => InteractionSubmitResult | Promise<InteractionSubmitResult>;
  readonly onHoldTimeout?: () => boolean;
}

/** 注册一条挂起审批所需的回调与元数据。 */
export interface EnqueueApprovalInput {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionTitle?: string | null;
  readonly callId?: string | null;
  readonly toolName: string;
  readonly reason?: string | null;
  readonly displayReason?: string | null;
  readonly createdAtMs?: number;
  readonly onSubmit: (decision: UserApprovalDecision) => InteractionSubmitResult | Promise<InteractionSubmitResult>;
}

interface StoredQuestionEntry {
  readonly kind: 'question';
  item: PendingQuestionItem;
  readonly onSubmit: EnqueueQuestionInput['onSubmit'];
  readonly onHoldTimeout?: () => boolean;
}

interface StoredApprovalEntry {
  readonly kind: 'approval';
  item: PendingApprovalItem;
  readonly onSubmit: EnqueueApprovalInput['onSubmit'];
}

type StoredEntry = StoredQuestionEntry | StoredApprovalEntry;

/** 多会话待处理提问与审批队列。 */
export class InteractionQueue {
  declare private readonly entries: Map<string, StoredEntry>;
  declare private readonly sessionTitles: Map<string, string>;
  declare private readonly onChange: (items: readonly PendingInteraction[]) => void;

  constructor(onChange: (items: readonly PendingInteraction[]) => void) {
    this.entries = new Map();
    this.sessionTitles = new Map();
    this.onChange = onChange;
  }

  /** 返回按进入时间升序排列的只读队列快照。 */
  list(): readonly PendingInteraction[] {
    return [...this.entries.values()]
      .map((entry) => entry.item)
      .sort((left, right) => left.createdAtMs - right.createdAtMs);
  }

  /** 当前队列中是否至少存在一条待处理事项。 */
  hasPending(): boolean {
    return this.entries.size > 0;
  }

  /** 查询某会话已缓存的可读标题。 */
  sessionTitleOf(sessionId: string): string | null {
    return this.sessionTitles.get(sessionId) ?? null;
  }

  /** 更新会话可读标题，并同步刷新队列中属于该会话的条目。 */
  updateSessionTitle(sessionId: string, rawTitle: string | null | undefined): void {
    const title = rawTitle?.trim() || '';
    if (!title) return;
    if (this.sessionTitles.get(sessionId) === title) return;
    this.sessionTitles.set(sessionId, title);
    let touched = false;
    for (const entry of this.entries.values()) {
      if (entry.item.sessionId !== sessionId || entry.item.sessionTitle === title) continue;
      entry.item = { ...entry.item, sessionTitle: title };
      touched = true;
    }
    if (touched) this.emitChange();
  }

  /** 入队一条提问（同 sessionId + callId 若已存在则原地替换，防止 foreground 与 continued 重复展示）。 */
  enqueueQuestion(input: EnqueueQuestionInput): PendingQuestionItem {
    if (input.callId) {
      this.deleteMatchingCall(input.sessionId, input.callId, 'question');
    }
    const resolvedTitle = input.sessionTitle?.trim() || this.sessionTitles.get(input.sessionId) || null;
    if (resolvedTitle) this.sessionTitles.set(input.sessionId, resolvedTitle);
    const item: PendingQuestionItem = {
      kind: 'question',
      id: input.id,
      sessionId: input.sessionId,
      sessionTitle: resolvedTitle,
      callId: input.callId ?? null,
      mode: input.mode,
      timeoutId: input.timeoutId ?? null,
      timeoutHeld: false,
      createdAtMs: input.createdAtMs ?? Date.now(),
      questions: input.questions,
    };
    this.entries.set(input.id, {
      kind: 'question',
      item,
      onSubmit: input.onSubmit,
      onHoldTimeout: input.onHoldTimeout,
    });
    this.emitChange();
    return item;
  }

  /** 入队一条权限审批。 */
  enqueueApproval(input: EnqueueApprovalInput): PendingApprovalItem {
    if (input.callId) {
      this.deleteMatchingCall(input.sessionId, input.callId, 'approval');
    }
    const resolvedTitle = input.sessionTitle?.trim() || this.sessionTitles.get(input.sessionId) || null;
    if (resolvedTitle) this.sessionTitles.set(input.sessionId, resolvedTitle);
    const item: PendingApprovalItem = {
      kind: 'approval',
      id: input.id,
      sessionId: input.sessionId,
      sessionTitle: resolvedTitle,
      callId: input.callId ?? null,
      toolName: input.toolName,
      reason: input.reason ?? null,
      displayReason: input.displayReason ?? null,
      createdAtMs: input.createdAtMs ?? Date.now(),
    };
    this.entries.set(input.id, {
      kind: 'approval',
      item,
      onSubmit: input.onSubmit,
    });
    this.emitChange();
    return item;
  }

  /** 按队列 ID 移除条目；存在且被移除时返回 true。 */
  remove(id: string): boolean {
    if (!this.entries.delete(id)) return false;
    this.emitChange();
    return true;
  }

  /** 按会话与 callId 移除（用于 continued 提问在网页端已作答时自动收敛）。 */
  removeByCall(sessionId: string, callId: string, kind?: PendingInteraction['kind']): boolean {
    const removed = this.deleteMatchingCall(sessionId, callId, kind);
    if (removed) this.emitChange();
    return removed;
  }

  /** 对指定提问提交结构化答案；校验通过后调用对应提交器并在成功后移出队列。 */
  async submitAnswer(id: string, answer: AskUserQuestionAnswer): Promise<InteractionSubmitResult> {
    const entry = this.entries.get(id);
    if (!entry || entry.kind !== 'question') {
      return { ok: false, error: { code: 'not-found', message: '该提问已处理或已过期' } };
    }
    const checked = validateAnswerBatch(entry.item.questions, answer);
    if (!checked.ok) {
      return { ok: false, error: { code: 'invalid-answer', message: checked.message } };
    }
    const result = await entry.onSubmit(checked.answer);
    if (result.ok) {
      this.remove(id);
    }
    return result;
  }

  /** 对指定审批提交批准或拒绝决定。 */
  async submitApproval(id: string, decision: UserApprovalDecision): Promise<InteractionSubmitResult> {
    const entry = this.entries.get(id);
    if (!entry || entry.kind !== 'approval') {
      return { ok: false, error: { code: 'not-found', message: '该审批已处理或已过期' } };
    }
    const result = await entry.onSubmit(decision);
    if (result.ok) {
      this.remove(id);
    }
    return result;
  }

  /** 暂停阻塞提问的倒计时（用户点开卡片阅读详情时调用）。 */
  holdTimeout(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.kind !== 'question' || entry.item.timeoutHeld || !entry.onHoldTimeout) return false;
    const held = entry.onHoldTimeout();
    if (!held) return false;
    entry.item = { ...entry.item, timeoutHeld: true };
    this.emitChange();
    return true;
  }

  /** 卸载时清空全部挂起条目。 */
  dispose(): void {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.emitChange();
  }

  private deleteMatchingCall(sessionId: string, callId: string, kind?: PendingInteraction['kind']): boolean {
    let removed = false;
    for (const [key, entry] of this.entries) {
      if (entry.item.sessionId !== sessionId || entry.item.callId !== callId) continue;
      if (kind !== undefined && entry.kind !== kind) continue;
      this.entries.delete(key);
      removed = true;
    }
    return removed;
  }

  private emitChange(): void {
    this.onChange(this.list());
  }
}
