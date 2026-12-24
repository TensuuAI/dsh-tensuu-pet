/**
 * DSH 会话事件观察器：把 `session/event` 与 `agent/error` 折叠为工作状态、系统通知与 `continued` 提问状态。
 *
 * 不直接拦截实时瀑布流（归 interaction/questions-bridge 与 approval-bridge），只观察会话事件流。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-watch
 */
import { randomUUID } from 'node:crypto';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import { TERMINAL_STATUS_TTL_MS, WORK_STATUS_STALE_MS, WORK_STATUS_WATCHDOG_TICK_MS } from '../../shared/constants.ts';
import type { NotifyFrame } from '../../shared/notify.ts';
import type { WorkStatusState } from '../../shared/work-status.ts';
import type { HostContext, HostSessionLike } from '../context.ts';
import type { InteractionQueue } from '../interaction/queue.ts';
import type { QuestionsBridge } from '../interaction/questions-bridge.ts';
import {
  extractAssistantReplyText,
  isAutomationUserMessage,
  isPendingQuestionToolResult,
  parseAskUserQuestions,
  sessionIdOf,
  sessionTitleOf,
  shouldTrackSession,
} from './filters.ts';
import { currentTodoTask, summarizeToolCall } from './tool-detail.ts';
import { WorkStatusStore } from './work-status-store.ts';

/** 完成态防抖窗口（毫秒）：避免多步/子代理交接瞬间误报任务完成。 */
const COMPLETION_SETTLE_MS = 1200;

/** 会话事件观察器依赖。 */
export interface SessionWatchDeps {
  readonly ctx: HostContext;
  readonly workStatus: WorkStatusStore;
  readonly queue: InteractionQueue;
  readonly questionsBridge: QuestionsBridge;
  readonly isAutomationSilent: () => boolean;
  readonly onWorkStatusChange: () => void;
  readonly onNotify: (frame: NotifyFrame) => void;
  readonly completionSettleMs?: number;
  readonly terminalTtlMs?: number;
  readonly staleMs?: number;
  readonly watchdogTickMs?: number;
}

/** 根据 `turn/end` 的 `reason.kind` 映射终态档位；aborted / blocked 返回 null（回空闲）。 */
function turnEndWorkState(kind: string): WorkStatusState | null {
  if (kind === 'completed') return 'success';
  if (kind === 'error' || kind === 'max-tokens' || kind === 'timeout') return 'error';
  return null;
}

/** 提取工具事件上的 callId。 */
function callIdOf(event: Record<string, unknown>): string | null {
  const data = event.data as
    | {
        callId?: unknown;
        message?: { toolCallId?: unknown; source?: { callId?: unknown } };
      }
    | undefined;
  const raw = data?.message?.toolCallId ?? data?.message?.source?.callId ?? data?.callId;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** 挂载会话事件观察器，并将全部清理句柄交由 `ctx.effect` 统一回收。 */
export function registerSessionWatch(deps: SessionWatchDeps): void {
  const { ctx, workStatus, queue, questionsBridge, isAutomationSilent, onWorkStatusChange, onNotify } = deps;
  const settleMs = deps.completionSettleMs ?? COMPLETION_SETTLE_MS;
  const terminalTtlMs = deps.terminalTtlMs ?? TERMINAL_STATUS_TTL_MS;
  const staleMs = deps.staleMs ?? WORK_STATUS_STALE_MS;
  const watchdogTickMs = deps.watchdogTickMs ?? WORK_STATUS_WATCHDOG_TICK_MS;

  const silentSessions = new Set<string>();
  const awaitingFirstMessage = new Set<string>();
  const lastTodoBySession = new Map<string, string | null>();
  const lastReplyBySession = new Map<string, string>();
  const inFlightTools = new Map<string, Map<string | symbol, string>>();
  const pendingAskCalls = new Map<string, Map<string, readonly AskUserQuestionItem[]>>();
  const settleTimers = new Map<string, NodeJS.Timeout>();
  const terminalTimers = new Map<string, NodeJS.Timeout>();

  const cancelSettle = (sessionId: string): void => {
    const timer = settleTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    settleTimers.delete(sessionId);
  };

  const cancelTerminal = (sessionId: string): void => {
    const timer = terminalTimers.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    terminalTimers.delete(sessionId);
  };

  const scheduleTerminalCleanup = (sessionId: string): void => {
    cancelTerminal(sessionId);
    const timer = setTimeout(() => {
      terminalTimers.delete(sessionId);
      if (workStatus.clear(sessionId)) onWorkStatusChange();
    }, terminalTtlMs);
    timer.unref?.();
    terminalTimers.set(sessionId, timer);
  };

  const resetSession = (sessionId: string): void => {
    cancelSettle(sessionId);
    cancelTerminal(sessionId);
    awaitingFirstMessage.delete(sessionId);
    silentSessions.delete(sessionId);
    lastTodoBySession.delete(sessionId);
    inFlightTools.delete(sessionId);
    if (workStatus.clear(sessionId)) onWorkStatusChange();
  };

  const handleSessionEvent = (session: HostSessionLike, event: Record<string, unknown>): void => {
    const type = typeof event.type === 'string' ? event.type : '';
    if (!type || !shouldTrackSession(session)) return;

    const sessionId = sessionIdOf(session);
    const title = sessionTitleOf(session) ?? queue.sessionTitleOf(sessionId);
    if (title) {
      queue.updateSessionTitle(sessionId, title);
      workStatus.setSessionTitle(sessionId, title);
    }
    workStatus.touch(sessionId);

    if (type === 'user/message') {
      const source = (event.data as { source?: { kind?: unknown; callId?: unknown } } | undefined)?.source;
      if (source?.kind === 'user-question-reply' && typeof source.callId === 'string') {
        questionsBridge.settleContinued(sessionId, source.callId);
      }
      if (isAutomationSilent() && isAutomationUserMessage(event)) {
        silentSessions.add(sessionId);
        resetSession(sessionId);
        silentSessions.add(sessionId);
        return;
      }
      if (awaitingFirstMessage.delete(sessionId)) {
        workStatus.setState(sessionId, 'thinking', Number(event.seq ?? 0), title);
        const todo = lastTodoBySession.get(sessionId);
        if (todo) workStatus.setTask(sessionId, todo);
        onWorkStatusChange();
      }
      return;
    }

    if (silentSessions.has(sessionId)) {
      if (type === 'turn/end') silentSessions.delete(sessionId);
      return;
    }

    cancelSettle(sessionId);
    const seq = Number(event.seq ?? 0);

    if (type === 'turn/start') {
      cancelTerminal(sessionId);
      awaitingFirstMessage.add(sessionId);
      lastTodoBySession.delete(sessionId);
      inFlightTools.delete(sessionId);
      workStatus.setTask(sessionId, null);
      onWorkStatusChange();
      return;
    }

    if (type === 'assistant/message') {
      const text = extractAssistantReplyText(event);
      if (text) lastReplyBySession.set(sessionId, text);
      return;
    }

    if (type === 'todo/write') {
      const task = currentTodoTask(event);
      lastTodoBySession.set(sessionId, task);
      if ((inFlightTools.get(sessionId)?.size ?? 0) === 0) {
        if (!workStatus.has(sessionId)) {
          workStatus.setState(sessionId, 'thinking', seq, title);
        }
        workStatus.setTask(sessionId, task);
        onWorkStatusChange();
      }
      return;
    }

    if (type === 'tool/call') {
      const data = event.data as { name?: unknown; arguments?: unknown } | undefined;
      const toolName = typeof data?.name === 'string' ? data.name : '';
      const callId = callIdOf(event);
      if (toolName === 'ask_user_question') {
        const parsedQuestions = parseAskUserQuestions(data?.arguments);
        if (callId && parsedQuestions) {
          let map = pendingAskCalls.get(sessionId);
          if (!map) {
            map = new Map();
            pendingAskCalls.set(sessionId, map);
          }
          map.set(callId, parsedQuestions);
        }
        cancelTerminal(sessionId);
        workStatus.setState(sessionId, 'waiting', seq, title);
        workStatus.setTask(sessionId, '等待你回答问题');
        onWorkStatusChange();
        return;
      }
      cancelTerminal(sessionId);
      workStatus.setState(sessionId, 'working', seq, title);
      const summary = summarizeToolCall(event);
      if (summary) {
        let ledger = inFlightTools.get(sessionId);
        if (!ledger) {
          ledger = new Map();
          inFlightTools.set(sessionId, ledger);
        }
        ledger.set(callId ?? Symbol(), summary);
        workStatus.setTask(sessionId, summary);
      }
      onWorkStatusChange();
      return;
    }

    if (type === 'tool/result') {
      const callId = callIdOf(event);
      if (callId) {
        const trackedQuestions = pendingAskCalls.get(sessionId)?.get(callId);
        if (trackedQuestions) {
          pendingAskCalls.get(sessionId)?.delete(callId);
          if (isPendingQuestionToolResult(event)) {
            questionsBridge.registerContinued(sessionId, callId, trackedQuestions);
          } else {
            questionsBridge.settleContinued(sessionId, callId);
          }
        }
      }
      const ledger = inFlightTools.get(sessionId);
      if (ledger) {
        const key = callId ?? [...ledger.keys()].find((k) => typeof k === 'symbol');
        if (key !== undefined) ledger.delete(key);
        const remaining = [...ledger.values()];
        if (ledger.size === 0) inFlightTools.delete(sessionId);
        const nextTask = remaining.pop() ?? lastTodoBySession.get(sessionId) ?? null;
        workStatus.setState(sessionId, ledger.size > 0 ? 'working' : 'result', seq, title);
        workStatus.setTask(sessionId, nextTask);
      } else {
        workStatus.setState(sessionId, 'result', seq, title);
        workStatus.setTask(sessionId, lastTodoBySession.get(sessionId) ?? null);
      }
      onWorkStatusChange();
      return;
    }

    if (type === 'approval/asked') {
      cancelTerminal(sessionId);
      const toolName = String((event.data as { toolName?: unknown } | undefined)?.toolName ?? '').trim();
      workStatus.setState(sessionId, 'waiting', seq, title);
      workStatus.setTask(sessionId, toolName ? `等待批准：${toolName}` : '等待你审批权限');
      onWorkStatusChange();
      return;
    }

    if (type === 'turn/end') {
      const reason = (event.data as { reason?: { kind?: unknown; error?: { message?: unknown } } } | undefined)?.reason;
      const kind = typeof reason?.kind === 'string' ? reason.kind : '';
      const nextState = turnEndWorkState(kind);
      if (nextState === null) {
        lastReplyBySession.delete(sessionId);
        resetSession(sessionId);
        return;
      }
      if (kind === 'completed') {
        const replyText = lastReplyBySession.get(sessionId) ?? '';
        lastReplyBySession.delete(sessionId);
        const timer = setTimeout(() => {
          settleTimers.delete(sessionId);
          workStatus.setState(sessionId, 'success', seq, title);
          workStatus.setTask(sessionId, null);
          onWorkStatusChange();
          scheduleTerminalCleanup(sessionId);
          onNotify({
            kind: 'done',
            id: `notify_done_${randomUUID()}`,
            sessionId,
            sessionTitle: title,
            replyText,
          });
        }, settleMs);
        timer.unref?.();
        settleTimers.set(sessionId, timer);
        return;
      }
      lastReplyBySession.delete(sessionId);
      workStatus.setState(sessionId, 'error', seq, title);
      workStatus.setTask(sessionId, null);
      onWorkStatusChange();
      scheduleTerminalCleanup(sessionId);
      if (kind === 'max-tokens') {
        onNotify({
          kind: 'truncated',
          id: `notify_trunc_${randomUUID()}`,
          sessionId,
          sessionTitle: title,
        });
      } else {
        const message = typeof reason?.error?.message === 'string' ? reason.error.message : '';
        onNotify({
          kind: 'error',
          id: `notify_err_${randomUUID()}`,
          sessionId,
          sessionTitle: title,
          message,
        });
      }
    }
  };

  ctx.effect(() => {
    const offSession = ctx.on('session/event', handleSessionEvent);
    const watchdog = setInterval(() => {
      const pendingSessions = new Set(queue.list().map((item) => item.sessionId));
      const expired = workStatus.expireStale(Date.now(), staleMs, (sessionId) => {
        if (pendingSessions.has(sessionId)) return true;
        return (inFlightTools.get(sessionId)?.size ?? 0) > 0;
      });
      if (expired.length > 0) onWorkStatusChange();
    }, watchdogTickMs);
    watchdog.unref?.();
    const offError = ctx.on('agent/error', (payload) => {
      const err = payload?.error;
      const message = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err ?? '未知错误');
      onNotify({
        kind: 'error',
        id: `notify_agent_${randomUUID()}`,
        sessionId: null,
        sessionTitle: null,
        message,
      });
    });
    return () => {
      offSession();
      offError();
      clearInterval(watchdog);
      for (const timer of settleTimers.values()) clearTimeout(timer);
      settleTimers.clear();
      for (const timer of terminalTimers.values()) clearTimeout(timer);
      terminalTimers.clear();
    };
  }, 'tensuu-pet: session watch');
}
