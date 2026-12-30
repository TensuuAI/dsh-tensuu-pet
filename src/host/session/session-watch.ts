/**
 * DSH 会话事件观察器：把根会话与子孙会话的事件折叠为统一工作流状态。
 *
 * 子代理事件不再丢弃，而是归到可见根会话。完成通知只在整棵树静止并经过宽限后发出。
 * @module @tensuuai/dsh-tensuu-pet/host/session/session-watch
 */
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions';
import { WORK_STATUS_STALE_MS, WORK_STATUS_WATCHDOG_TICK_MS } from '../../shared/constants.ts';
import type { NotifyFrame } from '../../shared/notify.ts';
import type { HostContext, HostSessionLike } from '../context.ts';
import { resolveHostService } from '../context.ts';
import type { InteractionQueue } from '../interaction/queue.ts';
import type { QuestionsBridge } from '../interaction/questions-bridge.ts';
import type { RootSessionRef } from '../interaction/pending-roots.ts';
import {
  extractAssistantReplyText,
  isPendingQuestionToolResult,
  parseAskUserQuestions,
  resolvedSessionTitleOf,
  sessionTitleEventOf,
} from './filters.ts';
import { RootWorkflowStore, type RootSettledEvent } from './root-workflow-store.ts';
import { isSubagentSession, SessionTree, sessionMetaOf } from './session-tree.ts';
import { summarizeToolCall } from './tool-detail.ts';
import { isRealUserMessage, isRelayOrSystemUserMessage, isScheduleUserMessage } from './user-message.ts';

/** 会话事件观察器依赖。 */
export interface SessionWatchDeps {
  readonly ctx: HostContext;
  readonly workflow: RootWorkflowStore;
  readonly queue: InteractionQueue;
  readonly questionsBridge: QuestionsBridge;
  readonly isAutomationSilent: () => boolean;
  readonly onWorkStatusChange: () => void;
  readonly onNotify: (frame: NotifyFrame) => void;
  readonly staleMs?: number;
  readonly watchdogTickMs?: number;
}

/** 会话事件观察器句柄：向提问/审批桥接暴露静默定时回合状态。 */
export interface SessionWatchHandle {
  /** 会话或其子代理位于未解除的定时静默回合内时为真。 */
  readonly isSilentSession: (sessionId: string) => boolean;
  /** 解析会话所属的可见根会话及其可读标题。 */
  readonly resolveRoot: (sessionId: string) => RootSessionRef;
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function stringField(record: Record<string, unknown> | null, key: string): string | null {
  const raw = record?.[key];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function agentSessionId(payload: unknown): string | null {
  const record = asRecord(payload);
  const agent = asRecord(record?.agent);
  const session = asRecord(agent?.session);
  const header = asRecord(session?.header);
  return stringField(header, 'id') ?? stringField(session, 'id') ?? stringField(agent, 'id');
}

function inboxTokenOf(actorId: string, payload: unknown): string {
  const message = asRecord(asRecord(payload)?.message);
  const messageId = stringField(message, 'id');
  return `${actorId}:${messageId ?? 'inbox'}`;
}

function listen(ctx: HostContext, event: string, listener: (...args: unknown[]) => void): () => void {
  try {
    return ctx.on(event as 'session/event', listener as never);
  } catch {
    return () => undefined;
  }
}

/** 挂载会话事件观察器，返回句柄并将全部清理句柄交由 `ctx.effect` 统一回收。 */
export function registerSessionWatch(deps: SessionWatchDeps): SessionWatchHandle {
  const { ctx, workflow, queue, questionsBridge, isAutomationSilent, onWorkStatusChange, onNotify } = deps;
  const staleMs = deps.staleMs ?? WORK_STATUS_STALE_MS;
  const watchdogTickMs = deps.watchdogTickMs ?? WORK_STATUS_WATCHDOG_TICK_MS;

  const tree = new SessionTree();
  const silentRoots = new Set<string>();
  const pendingAskCalls = new Map<string, Map<string, readonly AskUserQuestionItem[]>>();
  const inflightKeys = new Map<string, Set<string>>();

  const rememberSession = (session: HostSessionLike): { actorId: string; rootId: string; title: string | null } => {
    const meta = sessionMetaOf(ctx, session);
    const previousRootId = meta ? tree.resolveRootId(meta.id) : null;
    if (meta) tree.remember(meta);
    const actorId = meta?.id ?? 'unknown';
    const parentId = session.header?.parentSession;
    if (parentId) {
      const sessions = resolveHostService<{ get?(id: string): HostSessionLike | undefined }>(ctx, 'sessions');
      const parent = sessions?.get?.(parentId);
      const parentMeta = sessionMetaOf(ctx, parent);
      if (parentMeta) tree.remember(parentMeta);
    }
    const rootId = tree.resolveRootId(actorId);
    if (previousRootId !== null && previousRootId !== rootId) workflow.migrateRoot(previousRootId, rootId);
    const rootMeta = tree.get(rootId);
    const ownTitle = actorId === rootId ? resolvedSessionTitleOf(ctx, session) : null;
    const title = rootMeta?.title ?? ownTitle ?? queue.sessionTitleOf(rootId);
    return { actorId, rootId, title };
  };

  const handleSessionEvent = (session: HostSessionLike, event: Record<string, unknown>): void => {
    const type = typeof event.type === 'string' ? event.type : '';
    if (!type) return;

    const { actorId, rootId, title } = rememberSession(session);
    const actorMeta = tree.get(actorId);
    const child = isSubagentSession(actorMeta);
    if (title) {
      queue.updateSessionTitle(rootId, title);
      workflow.setTitle(rootId, title);
    }
    workflow.touch(rootId);

    if (type === 'session/title') {
      const loggedTitle = sessionTitleEventOf(event);
      if (loggedTitle) tree.setTitle(actorId, loggedTitle);
      const title = tree.get(rootId)?.title ?? queue.sessionTitleOf(rootId);
      if (title) {
        queue.updateSessionTitle(rootId, title);
        workflow.setTitle(rootId, title);
      }
      onWorkStatusChange();
      return;
    }

    if (type === 'user/message') {
      const source = (event.data as { source?: { kind?: unknown; callId?: unknown } } | undefined)?.source;
      if (source?.kind === 'user-question-reply' && typeof source.callId === 'string') {
        questionsBridge.settleContinued(actorId, source.callId);
      }
      if (isAutomationSilent() && isScheduleUserMessage(event) && !child) {
        silentRoots.add(rootId);
        const unread = workflow
          .snapshot()
          .roots.some(
            (item) =>
              item.sessionId === rootId && (item.bucket === 'completed_unread' || item.bucket === 'error_unread'),
          );
        if (!unread) workflow.closeTurn(rootId, actorId, 'idle');
        onWorkStatusChange();
        return;
      }
      if (!child && isRealUserMessage(event)) {
        silentRoots.delete(rootId);
        workflow.noteRealUserTurn(rootId, title);
        workflow.openTurn(rootId, actorId, title);
        onWorkStatusChange();
        return;
      }
      if (isRelayOrSystemUserMessage(event) || child) {
        workflow.markRunning(rootId, title, 'thinking', null);
        onWorkStatusChange();
      }
      return;
    }

    if (silentRoots.has(rootId)) {
      if (type === 'turn/end' && actorId === rootId) silentRoots.delete(rootId);
      return;
    }

    if (type === 'turn/start') {
      workflow.openTurn(rootId, actorId, title);
      onWorkStatusChange();
      return;
    }

    if (type === 'assistant/message') {
      if (!child) {
        const text = extractAssistantReplyText(event);
        if (text) workflow.setReply(rootId, text);
      }
      return;
    }

    if (type === 'todo/write') {
      // 模型任务清单只是处理中事件，不写入气泡，也不覆盖人工待办。
      return;
    }

    if (type === 'tool/call') {
      const data = event.data as { name?: unknown; arguments?: unknown } | undefined;
      const toolName = typeof data?.name === 'string' ? data.name : '';
      const callId = callIdOf(event) ?? `${actorId}:${String(event.seq ?? '')}`;
      if (toolName === 'ask_user_question') {
        const parsedQuestions = parseAskUserQuestions(data?.arguments);
        if (callId && parsedQuestions) {
          let map = pendingAskCalls.get(actorId);
          if (!map) {
            map = new Map();
            pendingAskCalls.set(actorId, map);
          }
          map.set(callId, parsedQuestions);
        }
        workflow.setWaiting(rootId, true, title, '等待你回答问题');
        onWorkStatusChange();
        return;
      }
      let keys = inflightKeys.get(actorId);
      if (!keys) {
        keys = new Set();
        inflightKeys.set(actorId, keys);
      }
      keys.add(callId);
      const summary = summarizeToolCall(event);
      workflow.addInflight(rootId, actorId, title, summary);
      onWorkStatusChange();
      return;
    }

    if (type === 'tool/result') {
      const callId = callIdOf(event);
      if (callId) {
        const trackedQuestions = pendingAskCalls.get(actorId)?.get(callId);
        if (trackedQuestions) {
          pendingAskCalls.get(actorId)?.delete(callId);
          if (isPendingQuestionToolResult(event)) {
            questionsBridge.registerContinued(actorId, callId, trackedQuestions);
          } else {
            questionsBridge.settleContinued(actorId, callId);
            workflow.setWaiting(
              rootId,
              queue.list().some((item) => item.sessionId === rootId || item.sessionId === actorId),
            );
          }
        }
        inflightKeys.get(actorId)?.delete(callId);
      }
      workflow.removeInflight(rootId, actorId, null);
      onWorkStatusChange();
      return;
    }

    if (type === 'approval/asked') {
      const toolName = String((event.data as { toolName?: unknown } | undefined)?.toolName ?? '').trim();
      workflow.setWaiting(rootId, true, title, toolName ? `等待批准：${toolName}` : '等待你审批权限');
      onWorkStatusChange();
      return;
    }

    if (type === 'job/registered') {
      const data = asRecord(event.data);
      const jobId = stringField(data, 'jobId');
      if (jobId) workflow.beginHandle(rootId, 'job', jobId, title);
      onWorkStatusChange();
      return;
    }

    if (type === 'job/settled') {
      const data = asRecord(event.data);
      const jobId = stringField(data, 'jobId');
      if (jobId) workflow.endHandle(rootId, 'job', jobId);
      onWorkStatusChange();
      return;
    }

    if (type === 'tool-workflow/run-start') {
      const data = asRecord(event.data);
      const runId = stringField(data, 'runId');
      if (runId) workflow.beginHandle(rootId, 'workflow', runId, title);
      onWorkStatusChange();
      return;
    }

    if (type === 'tool-workflow/run-end') {
      const data = asRecord(event.data);
      const runId = stringField(data, 'runId');
      if (runId) workflow.endHandle(rootId, 'workflow', runId);
      onWorkStatusChange();
      return;
    }

    if (type === 'turn/end') {
      const reason = (
        event.data as
          | { reason?: { kind?: unknown; reason?: { kind?: unknown }; error?: { message?: unknown } } }
          | undefined
      )?.reason;
      const kind = typeof reason?.kind === 'string' ? reason.kind : '';
      const cancelKind = typeof reason?.reason?.kind === 'string' ? reason.reason.kind : '';

      if (child) {
        workflow.closeTurn(rootId, actorId, null);
        if (kind === 'error' || kind === 'max-tokens' || kind === 'timeout') {
          workflow.flashSubagentError(rootId, title);
        }
        onWorkStatusChange();
        return;
      }

      if (kind === 'aborted' || kind === 'blocked' || kind === 'forked' || kind === 'interrupted') {
        if (cancelKind === 'parent') {
          workflow.closeTurn(rootId, actorId, null);
        } else {
          workflow.closeTurn(rootId, actorId, 'idle');
        }
        onWorkStatusChange();
        return;
      }

      if (kind === 'completed') {
        workflow.closeTurn(rootId, actorId, 'completed');
        onWorkStatusChange();
        return;
      }

      if (kind === 'error' || kind === 'max-tokens' || kind === 'timeout') {
        workflow.closeTurn(rootId, actorId, kind === 'max-tokens' ? 'truncated' : 'error');
        onWorkStatusChange();
      }
    }
  };

  // 定时回合静默状态唯一存在于 silentRoots，句柄经闭包实时读取，不维护第二份集合。
  const isSilentSession = (sessionId: string): boolean => silentRoots.has(tree.resolveRootId(sessionId));
  const resolveRoot = (sessionId: string): RootSessionRef => {
    const rootId = tree.resolveRootId(sessionId);
    const title = tree.get(rootId)?.title ?? queue.sessionTitleOf(rootId) ?? null;
    return { sessionId: rootId, title };
  };

  const handleSubagentStart = (payload: unknown): void => {
    const record = asRecord(payload);
    const runId = stringField(record, 'runId');
    const childId = stringField(record, 'id');
    const parentSessionId = stringField(record, 'parentSessionId');
    if (!runId || !parentSessionId) return;
    if (childId) {
      const previousRootId = tree.resolveRootId(childId);
      tree.remember({ id: childId, parentSession: parentSessionId, origin: 'subagent' });
      const childRootId = tree.resolveRootId(childId);
      if (previousRootId !== childRootId) workflow.migrateRoot(previousRootId, childRootId);
    }
    const rootId = tree.resolveRootId(parentSessionId);
    workflow.beginHandle(rootId, 'subagent', runId, tree.get(rootId)?.title ?? null);
    onWorkStatusChange();
  };

  const handleSubagentEnd = (payload: unknown): void => {
    const record = asRecord(payload);
    const runId = stringField(record, 'runId');
    const parentSessionId = stringField(record, 'parentSessionId');
    const childId = stringField(record, 'id');
    if (!runId) return;
    const rootId = tree.resolveRootId(parentSessionId ?? childId ?? runId);
    workflow.endHandle(rootId, 'subagent', runId);
    const stopReason = stringField(record, 'stopReason');
    if (stopReason === 'error' || stopReason === 'max-tokens' || stopReason === 'refusal') {
      workflow.flashSubagentError(rootId, tree.get(rootId)?.title ?? null);
    }
    onWorkStatusChange();
  };

  ctx.effect(() => {
    const offSession = ctx.on('session/event', handleSessionEvent);
    const offs = [
      listen(ctx, 'agent/status', (payload) => {
        const record = asRecord(payload);
        const actorId = agentSessionId(payload);
        const status = stringField(record, 'status');
        if (!actorId || (status !== 'running' && status !== 'idle')) return;
        const rootId = tree.resolveRootId(actorId);
        workflow.setAgentRunning(rootId, actorId, status === 'running', tree.get(rootId)?.title ?? null);
        onWorkStatusChange();
      }),
      listen(ctx, 'agent/created', (payload) => {
        const actorId = agentSessionId(payload);
        if (!actorId) return;
        const agent = asRecord(asRecord(payload)?.agent);
        const session = asRecord(agent?.session) as HostSessionLike | undefined;
        if (session) rememberSession(session);
        onWorkStatusChange();
      }),
      listen(ctx, 'agent/disposed', (payload) => {
        const actorId = agentSessionId(payload);
        if (!actorId) return;
        const rootId = tree.resolveRootId(actorId);
        workflow.setAgentRunning(rootId, actorId, false, tree.get(rootId)?.title ?? null);
        workflow.clearInbox(rootId, actorId);
        onWorkStatusChange();
      }),
      listen(ctx, 'agent/inbox/inserted', (payload) => {
        const actorId = agentSessionId(payload);
        if (!actorId) return;
        const rootId = tree.resolveRootId(actorId);
        workflow.noteInbox(rootId, inboxTokenOf(actorId, payload), true, tree.get(rootId)?.title ?? null);
        onWorkStatusChange();
      }),
      listen(ctx, 'agent/inbox/claimed', (payload) => {
        const actorId = agentSessionId(payload);
        if (!actorId) return;
        const rootId = tree.resolveRootId(actorId);
        workflow.noteInbox(rootId, inboxTokenOf(actorId, payload), false);
        onWorkStatusChange();
      }),
      listen(ctx, 'agent/inbox/discarded', (payload) => {
        const actorId = agentSessionId(payload);
        if (!actorId) return;
        const rootId = tree.resolveRootId(actorId);
        workflow.noteInbox(rootId, inboxTokenOf(actorId, payload), false);
        onWorkStatusChange();
      }),
      listen(ctx, 'subagent/start', handleSubagentStart),
      listen(ctx, 'subagent/end', handleSubagentEnd),
    ];

    const watchdog = setInterval(() => {
      const pendingSessions = new Set(queue.list().map((item) => tree.resolveRootId(item.sessionId)));
      const expired = workflow.expireStale(Date.now(), staleMs);
      if (expired.length > 0 || pendingSessions.size > 0) onWorkStatusChange();
    }, watchdogTickMs);
    watchdog.unref?.();

    const offError = ctx.on('agent/error', (payload) => {
      const err = payload?.error;
      const message = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err ?? '未知错误');
      onNotify({
        kind: 'error',
        id: `notify_agent_${Date.now()}`,
        sessionId: null,
        sessionTitle: null,
        message,
      });
    });

    return () => {
      offSession();
      offError();
      for (const off of offs) off();
      clearInterval(watchdog);
      workflow.dispose();
    };
  }, 'tensuu-pet: session watch');

  return { isSilentSession, resolveRoot };
}
/** 把宽限结束事件映射为系统通知帧。 */
export function settledEventToNotify(event: RootSettledEvent, id: string): NotifyFrame | null {
  if (event.outcome === 'completed') {
    return {
      kind: 'done',
      id,
      sessionId: event.sessionId,
      sessionTitle: event.sessionTitle,
      replyText: event.replyText,
    };
  }
  if (event.outcome === 'truncated') {
    return {
      kind: 'truncated',
      id,
      sessionId: event.sessionId,
      sessionTitle: event.sessionTitle,
    };
  }
  return {
    kind: 'error',
    id,
    sessionId: event.sessionId,
    sessionTitle: event.sessionTitle,
    message: '',
  };
}
