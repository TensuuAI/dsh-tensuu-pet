/**
 * 工具权限审批直连桥接：前置拦截 Cordis `approval/request` 瀑布流并与 DSH 网页端竞速。
 *
 * 必须始终成立：网页端未连接（next 返回 `'unavailable'` 或抛错）时保留桌面宠等待；
 * 任一端返回明确决定（`'allowed-once' | 'rejected'`）或 signal 取消时立即收敛。
 * @module @tensuuai/dsh-tensuu-pet/host/interaction/approval-bridge
 */
import { randomUUID } from 'node:crypto';
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';
import type { InteractionSubmitResult, UserApprovalDecision } from '../../shared/interaction.ts';
import type { NotifyFrame } from '../../shared/notify.ts';
import type { HostAgentLike, HostContext, HostLogger } from '../context.ts';
import { resolveHostService } from '../context.ts';
import type { InteractionQueue } from './queue.ts';

/** 权限审批桥接依赖。 */
export interface ApprovalBridgeDeps {
  readonly ctx: HostContext;
  readonly queue: InteractionQueue;
  readonly logger: HostLogger;
  readonly onNotify: (frame: NotifyFrame) => void;
  /** 会话处于定时静默回合时为真；缺省视为不静默，请求照常入队。 */
  readonly isSessionSilent?: (sessionId: string) => boolean;
  readonly nowMs?: () => number;
}

/** 提取中文优先的本地化审批原因。 */
function localizedReasonOf(req: ApprovalRequestEvent): string | null {
  const display = req.displayReason;
  const localized = display?.zh ?? display?.['zh-CN'] ?? display?.en;
  const candidate = (localized ?? req.reason ?? '').trim();
  return candidate || null;
}

/** 按会话 id 从宿主注册表查标题；未提供注册表时返回 null。 */
function sessionTitleFromRegistry(ctx: HostContext, sessionId: string): string | null {
  const sessions = resolveHostService<{ get?(id: string): { header?: { title?: string } } | undefined }>(
    ctx,
    'sessions',
  );
  return sessions?.get?.(sessionId)?.header?.title?.trim() || null;
}

/** 挂载工具权限审批瀑布流拦截器。 */
export function registerApprovalBridge(deps: ApprovalBridgeDeps): void {
  const { ctx, queue, logger, onNotify } = deps;
  const nowMs = deps.nowMs ?? Date.now;
  const isSessionSilent = deps.isSessionSilent ?? (() => false);

  ctx.effect(() => {
    const dispose = ctx.on(
      'approval/request',
      (request: ApprovalRequestEvent, next: () => Promise<ApprovalOutcome>) => {
        if (request.signal?.aborted) return Promise.resolve('cancelled');

        const agent = request.agent as HostAgentLike | undefined;
        const session = agent?.session;
        const sessionId = String(session?.header?.id ?? session?.id ?? agent?.id ?? 'unknown');
        // 定时静默回合的审批只在网页端处理：透传给真实瀑布流，不入队、不通知、不触碰桌面宿主服务。
        if (isSessionSilent(sessionId)) return next();

        const id = `a_${randomUUID()}`;
        const sessionTitle = session?.header?.title?.trim() || sessionTitleFromRegistry(ctx, sessionId);
        const callId = request.callId ? String(request.callId) : null;
        const displayReason = localizedReasonOf(request);

        let settled = false;
        let resolveDesktop!: (outcome: ApprovalOutcome) => void;
        const desktopPromise = new Promise<ApprovalOutcome>((resolve) => {
          resolveDesktop = resolve;
        });

        const cleanup = (): void => {
          request.signal?.removeEventListener('abort', onAbort);
          queue.remove(id);
        };

        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolveDesktop('cancelled');
        };
        request.signal?.addEventListener('abort', onAbort, { once: true });

        const item = queue.enqueueApproval({
          id,
          sessionId,
          sessionTitle,
          callId,
          toolName: request.toolName,
          reason: request.reason ?? null,
          displayReason,
          createdAtMs: nowMs(),
          onSubmit: (decision: UserApprovalDecision): InteractionSubmitResult => {
            if (settled) {
              return { ok: false, error: { code: 'already-settled', message: '该权限申请已在别处处理' } };
            }
            settled = true;
            cleanup();
            resolveDesktop(decision);
            return { ok: true, id };
          },
        });

        onNotify({
          kind: 'approval',
          id: `notify_${id}`,
          interactionId: item.id,
          sessionId: item.sessionId,
          sessionTitle: item.sessionTitle,
          toolName: item.toolName,
          reason: item.displayReason ?? item.reason,
        });

        const downstream = Promise.resolve()
          .then(() => next())
          .then(
            (outcome): Promise<ApprovalOutcome> | ApprovalOutcome => {
              if (settled) return desktopPromise;
              // 网页端未连接或无消费方时 next 返回 unavailable：不提前失败，继续等待桌面宠审批。
              if (outcome === 'unavailable') {
                logger.debug?.(`[tensuu-pet] 网页端未提供审批结果，保留桌面宠等待 ${id}`);
                return desktopPromise;
              }
              settled = true;
              cleanup();
              return outcome;
            },
            () => {
              if (settled) return desktopPromise;
              return desktopPromise;
            },
          );

        return Promise.race([desktopPromise, downstream]);
      },
      { prepend: true },
    );
    return () => dispose();
  }, 'tensuu-pet: approval waterfall');
}
