/**
 * 提问直连桥接：前置拦截 Cordis `user-questions/request` 瀑布流并与 DSH 网页端竞速，
 * 同时支持 timed 模式超时转入 `continued` 后的 `ctx.userQuestions.answer` 后台续答。
 *
 * 必须始终成立：网页端未连接（next 抛出 NO_PROVIDER）时不得中断桌面宠等待；
 * 任一端率先完成作答或请求被 signal 取消时，另一端必须立刻收敛且不留下未处理 Promise。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/questions-bridge
 */
import { randomUUID } from 'node:crypto';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionItem,
  AskUserQuestionRequestEvent,
} from '@deepseek-ai/dsh-user-questions/types';
import type { InteractionSubmitResult } from '../../shared/interaction.ts';
import type { NotifyFrame } from '../../shared/notify.ts';
import type {
  HostAgentLike,
  HostContext,
  HostLogger,
  HostAgentsService,
  HostUserQuestionsService,
} from '../context.ts';
import { resolveHostService } from '../context.ts';
import { planReviewDesktopQuestions, restoreAnswerLabels } from './plan-review-desktop-copy.ts';
import type { InteractionQueue } from './queue.ts';

/** 提问桥接依赖。 */
export interface QuestionsBridgeDeps {
  readonly ctx: HostContext;
  readonly queue: InteractionQueue;
  readonly logger: HostLogger;
  readonly onNotify: (frame: NotifyFrame) => void;
  /** 会话处于定时静默回合时为真；缺省视为不静默，请求照常入队。 */
  readonly isSessionSilent?: (sessionId: string) => boolean;
  readonly nowMs?: () => number;
}

/** 提问桥接句柄：供 session-watch 登记或收敛 `continued` 提问。 */
export interface QuestionsBridge {
  /** 将已转入 `continued` 状态的 timed 提问登记到桌面待处理队列。 */
  registerContinued(sessionId: string, callId: string, questions: readonly AskUserQuestionItem[]): void;
  /** 当会话日志确认该提问已由别处回答时，从队列中移除。 */
  settleContinued(sessionId: string, callId: string): void;
}

/** 提取错误上的稳定业务错误码。 */
function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/** 从宿主会话注册表按 id 查会话标题；注册表未提供时返回 null。 */
function sessionTitleFromRegistry(ctx: HostContext, sessionId: string): string | null {
  const sessions = resolveHostService<{ get?(id: string): { header?: { title?: string } } | undefined }>(
    ctx,
    'sessions',
  );
  return sessions?.get?.(sessionId)?.header?.title?.trim() || null;
}

/** 从提问请求里的 Agent 提取所属会话 ID。 */
function sessionIdOf(agent: HostAgentLike | undefined): string {
  const session = agent?.session;
  return String(session?.header?.id ?? session?.id ?? agent?.id ?? 'unknown');
}

/** 从提问请求里的 Agent 推断所属会话标题；请求头缺失时回查宿主会话注册表。 */
function sessionTitleOf(ctx: HostContext, agent: HostAgentLike | undefined, sessionId: string): string | null {
  const fromHeader = agent?.session?.header?.title?.trim();
  if (fromHeader) return fromHeader;
  return sessionTitleFromRegistry(ctx, sessionId);
}

/** 取首道题目的可读题干，用于原生系统通知正文。 */
function firstQuestionText(questions: readonly AskUserQuestionItem[]): string {
  const first = questions[0];
  if (!first) return '';
  const localized = first.intent?.kind === 'approval' ? first.intent.display?.question : undefined;
  return localized?.zh ?? localized?.['zh-CN'] ?? localized?.en ?? first.question;
}

/**
 * 挂载提问瀑布流拦截器与 `continued` 续答能力。
 *
 * @param deps - 宿主上下文、待处理队列、日志与通知回调。
 * @returns 用于联动 `continued` 提问的桥接句柄。
 */
export function registerQuestionsBridge(deps: QuestionsBridgeDeps): QuestionsBridge {
  const { ctx, queue, logger, onNotify } = deps;
  const nowMs = deps.nowMs ?? Date.now;
  const isSessionSilent = deps.isSessionSilent ?? (() => false);

  ctx.effect(() => {
    const dispose = ctx.on(
      'user-questions/request',
      (request: AskUserQuestionRequestEvent, next: () => Promise<AskUserQuestionAnswer>) => {
        if (request.signal?.aborted) {
          return Promise.reject(request.signal.reason ?? new Error('ask_user_question aborted'));
        }
        const id = `q_${randomUUID()}`;
        const agent = request.agent as HostAgentLike | undefined;
        const sessionId = sessionIdOf(agent);
        // 定时静默回合的提问只在网页端处理：先于标题解析、队列与宿主服务读取直接透传真实瀑布流。
        if (isSessionSilent(sessionId)) return next();
        const sessionTitle = sessionTitleOf(ctx, agent, sessionId);
        const callId = request.wait?.callId ? String(request.wait.callId) : null;
        const timeoutId = request.timeout?.id ?? null;

        let settled = false;
        let resolveDesktop!: (answer: AskUserQuestionAnswer) => void;
        let rejectDesktop!: (reason: unknown) => void;
        const desktopPromise = new Promise<AskUserQuestionAnswer>((resolve, reject) => {
          resolveDesktop = resolve;
          rejectDesktop = reject;
        });

        // Cordis waterfall 的 next() 复用同一请求对象且不接收参数：只能在调用前就地
        // 把 request.signal 换成原 signal 与 relay 的合成 signal，桌宠先答时 abort relay，
        // 让已读入 request.signal 的 DSH 网关与网页端卡片按同一语义收敛。
        // 本桥自身的 abort 监听、cleanup 与拒绝理由仍绑定原 signal，relay.abort 不会误伤桌宠等待。
        const originalSignal = request.signal;
        let relayController: AbortController | null = null;
        if (originalSignal !== undefined) {
          relayController = new AbortController();
          request.signal = AbortSignal.any([originalSignal, relayController.signal]);
        }

        const cleanup = (): void => {
          originalSignal?.removeEventListener('abort', onAbort);
          queue.remove(id);
        };

        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          rejectDesktop(originalSignal?.reason ?? new Error('ask_user_question aborted'));
        };

        originalSignal?.addEventListener('abort', onAbort, { once: true });

        const displayCopy = planReviewDesktopQuestions(request.questions);
        const hostUserQuestions = resolveHostService<HostUserQuestionsService>(ctx, 'userQuestions');
        const item = queue.enqueueQuestion({
          id,
          sessionId,
          sessionTitle,
          callId,
          mode: 'foreground',
          timeoutId: timeoutId ? String(timeoutId) : null,
          createdAtMs: nowMs(),
          questions: displayCopy.questions,
          onSubmit: (submitted): InteractionSubmitResult => {
            if (settled) {
              return { ok: false, error: { code: 'already-settled', message: '该提问已在别处完成作答' } };
            }
            settled = true;
            cleanup();
            const answer = restoreAnswerLabels(displayCopy, submitted);
            resolveDesktop(answer);
            // 必须在 resolveDesktop 之后 abort：先取消会让竞速先取到 downstream 的 reject。
            relayController?.abort();
            return { ok: true, id };
          },
          onHoldTimeout:
            timeoutId && agent && typeof hostUserQuestions?.holdTimeout === 'function'
              ? () => {
                  try {
                    return hostUserQuestions?.holdTimeout?.(agent, timeoutId) === true;
                  } catch {
                    return false;
                  }
                }
              : undefined,
        });

        onNotify({
          kind: 'question',
          id: `notify_${id}`,
          interactionId: item.id,
          sessionId: item.sessionId,
          sessionTitle: item.sessionTitle,
          questionText: firstQuestionText(item.questions),
          questionCount: item.questions.length,
        });

        // 同时放行给 DSH 网页端：网页端先答则桌宠自动收敛；若网页端未连接（NO_PROVIDER）则静默等待桌宠作答。
        const downstream = Promise.resolve()
          .then(() => next())
          .then(
            (answer) => {
              if (!settled) {
                settled = true;
                cleanup();
              }
              return answer;
            },
            (error: unknown) => {
              if (settled) return desktopPromise;
              if (errorCodeOf(error) === 'NO_PROVIDER') {
                logger.debug?.(`[tensuu-pet] 网页端未连接，保留桌面宠等待提问 ${id}`);
                return desktopPromise;
              }
              settled = true;
              cleanup();
              throw error;
            },
          );

        // 防止胜出方返回后，另一路滞后 reject 成为 unhandledRejection。
        void desktopPromise.catch(() => undefined);
        void downstream.catch(() => undefined);

        return Promise.race([desktopPromise, downstream]);
      },
      { prepend: true },
    );
    return () => dispose();
  }, 'tensuu-pet: user-questions waterfall');

  return {
    registerContinued(sessionId, callId, questions) {
      if (questions.length === 0 || isSessionSilent(sessionId)) return;
      const id = `qc_${sessionId}_${callId}`;
      const title = sessionTitleFromRegistry(ctx, sessionId);
      const item = queue.enqueueQuestion({
        id,
        sessionId,
        sessionTitle: title,
        callId,
        mode: 'continued',
        createdAtMs: nowMs(),
        questions,
        onSubmit: (answer): InteractionSubmitResult => {
          const userQuestions = resolveHostService<HostUserQuestionsService>(ctx, 'userQuestions');
          const agents = resolveHostService<HostAgentsService>(ctx, 'agents');
          const liveAgent = (agents as { get?: (sid: string) => unknown } | undefined)?.get?.(sessionId);
          if (!liveAgent) {
            return {
              ok: false,
              error: { code: 'agent-unavailable', message: '原会话当前未处于活跃运行状态，请跳转到会话查看' },
            };
          }
          const answerFn = (
            userQuestions as { answer?: (a: unknown, c: string, ans: AskUserQuestionAnswer) => boolean } | undefined
          )?.answer;
          if (typeof answerFn !== 'function') {
            return {
              ok: false,
              error: { code: 'submit-failed', message: '当前 DSH 版本不支持后台提问续答接口' },
            };
          }
          try {
            const accepted = answerFn.call(userQuestions, liveAgent, callId, answer);
            if (!accepted) {
              return { ok: false, error: { code: 'already-settled', message: '该提问已关闭或已在网页端作答' } };
            }
            return { ok: true, id };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.warn(`[tensuu-pet] 后台提问续答失败 (${callId})：${message}`);
            return { ok: false, error: { code: 'submit-failed', message } };
          }
        },
      });
      onNotify({
        kind: 'question',
        id: `notify_${id}`,
        interactionId: item.id,
        sessionId: item.sessionId,
        sessionTitle: item.sessionTitle,
        questionText: firstQuestionText(item.questions),
        questionCount: item.questions.length,
      });
    },
    settleContinued(sessionId, callId) {
      queue.removeByCall(sessionId, callId, 'question');
    },
  };
}
