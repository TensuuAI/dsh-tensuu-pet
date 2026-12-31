/**
 * 统一内部路由处理器：DSH `webServer` 与 Electron Helper 的 `bridge` 通道共用同一套路由逻辑。
 *
 * 所有输入在入口完成校验；静态素材仅返回已通过白名单与前缀校验的绝对路径（bridge 直接读盘，HTTP 流式返回）。
 * @module @tensuuai/dsh-tensuu-pet/host/routes/router
 */
import { extname } from 'node:path';
import { z } from 'zod';
import { CORE_ANIMATIONS, ROUTE_PREFIX, WORK_STATUS_ANIMATIONS } from '../../shared/constants.ts';
import { approvalDecisionBodySchema, parseQuestionAnswerBody } from '../../shared/interaction.ts';
import {
  SIDEBAR_BUCKETS,
  SIDEBAR_SURFACES,
  SIDEBAR_TITLE_MAX_LENGTH,
  type SidebarAlignmentFrame,
} from '../../shared/sidebar-alignment.ts';
import type { ConfigStore } from '../config-store.ts';
import type { InteractionQueue } from '../interaction/queue.ts';
import { listWebmAnimations, resolveAssetPath, type AssetBucket } from '../paths.ts';
import type { StateHub } from '../state-hub.ts';

/** 路由响应的统一结构（可直接适配 Node HTTP 与 Electron Bridge）。 */
export interface RouteResult {
  readonly status: number;
  readonly contentType?: string;
  readonly body?: string;
  /** 静态素材的绝对路径（存在时优先由调用方直接读盘/Range 流式回传）。 */
  readonly file?: string;
}

/** 路由处理器依赖。 */
export interface RouterDeps {
  readonly configStore: ConfigStore;
  readonly stateHub: StateHub;
  readonly queue: InteractionQueue;
  readonly onRevealHost: () => void;
  readonly onConfigChanged?: () => void;
  readonly onMarkRead?: (sessionId: string) => void;
  readonly onActiveSession?: (sessionId: string | null) => void;
  readonly onSidebarProjection?: (frame: SidebarAlignmentFrame) => { readonly accepted: boolean };
  readonly packageRoot?: string;
}

/** 路由入口携带的请求上下文最小视图（由 DSH webServer 路由处理器传入）。 */
export interface RouteRequestHeaders {
  /** 请求到达的通道：仅 DSH 认证 webServer 通道可为 web；助手本地桥不携带。 */
  readonly channel?: 'web' | 'bridge';
  /** 请求是否由 DSH webServer 以已认证的活体 Peer 放行。 */
  readonly authenticated?: boolean;
}

const focusSessionBodySchema = z
  .object({
    sessionId: z.string().trim().min(1).max(200),
  })
  .strict();

const sessionTitlesBodySchema = z
  .object({
    titles: z.record(z.string().min(1).max(200), z.string().max(200)),
  })
  .strict();

const sidebarProjectionBodySchema = z
  .object({
    ready: z.boolean(),
    surface: z.enum(SIDEBAR_SURFACES),
    instanceId: z.string().trim().min(1).max(100),
    startedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    sessions: z
      .array(
        z
          .object({
            sessionId: z.string().trim().min(1).max(200),
            title: z.string().max(SIDEBAR_TITLE_MAX_LENGTH),
            bucket: z.enum(SIDEBAR_BUCKETS),
            runningSubagentCount: z.number().int().min(0).max(9999),
          })
          .strict(),
      )
      .max(2000),
  })
  .strict();

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.json': 'application/json; charset=utf-8',
};

const ALLOWED_BUCKETS: ReadonlySet<string> = new Set<AssetBucket>(['webm', 'pic', 'sound', 'root', 'foot-index']);

function jsonResponse(status: number, payload: unknown): RouteResult {
  return {
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(payload),
  };
}

function parseJsonBody(
  raw: string | undefined,
): { readonly ok: true; readonly data: unknown } | { readonly ok: false } {
  if (!raw || !raw.trim()) return { ok: true, data: {} };
  try {
    return { ok: true, data: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

/** 去掉前缀路由并规范化路径。 */
function stripRoutePrefix(pathname: string): string | null {
  if (pathname === ROUTE_PREFIX || pathname === `${ROUTE_PREFIX}/`) return '/';
  if (pathname.startsWith(`${ROUTE_PREFIX}/`)) return pathname.slice(ROUTE_PREFIX.length);
  return null;
}

/** 构造统一路由分发函数。 */
export function createRouteHandler(deps: RouterDeps) {
  const {
    configStore,
    stateHub,
    queue,
    onRevealHost,
    onConfigChanged,
    onMarkRead,
    onActiveSession,
    onSidebarProjection,
    packageRoot,
  } = deps;

  return async function handleRoute(
    rawUrl: string,
    rawMethod = 'GET',
    rawBody?: string,
    signal?: AbortSignal,
    headers?: RouteRequestHeaders,
  ): Promise<RouteResult> {
    const method = rawMethod.toUpperCase();
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    } catch {
      return jsonResponse(400, { ok: false, error: { code: 'bad-url', message: 'invalid request url' } });
    }
    const path = stripRoutePrefix(parsedUrl.pathname);
    if (path === null) {
      return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'route not found' } });
    }

    if (method === 'GET' && path === '/health') {
      return jsonResponse(200, { ok: true, plugin: 'tensuu-pet' });
    }

    if (method === 'GET' && path === '/state') {
      const sinceRaw = parsedUrl.searchParams.get('since');
      const timeoutRaw = parsedUrl.searchParams.get('timeout');
      if (sinceRaw !== null && timeoutRaw !== null) {
        const since = Number.parseInt(sinceRaw, 10);
        const timeout = Number.parseInt(timeoutRaw, 10);
        if (Number.isFinite(since) && Number.isFinite(timeout) && timeout > 0) {
          const waited = await stateHub.waitSince(since, timeout, signal);
          return jsonResponse(200, waited);
        }
      }
      return jsonResponse(200, stateHub.snapshot());
    }

    if (method === 'GET' && path === '/config') {
      return jsonResponse(200, configStore.get());
    }

    if (method === 'PUT' && path === '/config') {
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok)
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });
      const updated = configStore.update(parsed.data);
      if (!updated.ok) return jsonResponse(400, updated);
      stateHub.publishConfig(updated.config);
      onConfigChanged?.();
      return jsonResponse(200, updated);
    }

    if (method === 'POST' && path === '/config/reset') {
      const reset = configStore.reset();
      if (!reset.ok) return jsonResponse(500, reset);
      stateHub.publishConfig(reset.config);
      onConfigChanged?.();
      return jsonResponse(200, reset);
    }

    if (method === 'GET' && path === '/animations') {
      return jsonResponse(200, {
        all: listWebmAnimations(packageRoot),
        workStatus: WORK_STATUS_ANIMATIONS,
        core: CORE_ANIMATIONS,
      });
    }

    if (method === 'GET' && path === '/interactions') {
      return jsonResponse(200, { items: queue.list() });
    }

    const interactionMatch = /^\/interactions\/([^/]+)\/(answer|approve|hold)$/u.exec(path);
    if (method === 'POST' && interactionMatch) {
      const interactionId = decodeURIComponent(interactionMatch[1] ?? '');
      const action = interactionMatch[2];
      if (action === 'hold') {
        const held = queue.holdTimeout(interactionId);
        return jsonResponse(200, { ok: true, held });
      }
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok)
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });

      if (action === 'answer') {
        const bodyCheck = parseQuestionAnswerBody(parsed.data);
        if (!bodyCheck.ok) {
          return jsonResponse(400, { ok: false, error: { code: 'invalid-answer', message: bodyCheck.message } });
        }
        const outcome = await queue.submitAnswer(interactionId, bodyCheck.answer);
        if (!outcome.ok) {
          const status = outcome.error.code === 'not-found' ? 404 : outcome.error.code === 'invalid-answer' ? 400 : 409;
          return jsonResponse(status, outcome);
        }
        return jsonResponse(200, outcome);
      }

      const decisionCheck = approvalDecisionBodySchema.safeParse(parsed.data);
      if (!decisionCheck.success) {
        return jsonResponse(400, {
          ok: false,
          error: { code: 'invalid-decision', message: 'decision must be allowed-once or rejected' },
        });
      }
      const outcome = await queue.submitApproval(interactionId, decisionCheck.data.decision);
      if (!outcome.ok) {
        const status = outcome.error.code === 'not-found' ? 404 : 409;
        return jsonResponse(status, outcome);
      }
      return jsonResponse(200, outcome);
    }

    if (method === 'POST' && path === '/focus-session') {
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok)
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });
      const checked = focusSessionBodySchema.safeParse(parsed.data);
      if (!checked.success) {
        return jsonResponse(400, { ok: false, error: { code: 'invalid-session', message: 'sessionId is required' } });
      }
      stateHub.publishFocusSession(checked.data.sessionId);
      onMarkRead?.(checked.data.sessionId);
      onRevealHost();
      return jsonResponse(200, { ok: true, sessionId: checked.data.sessionId });
    }

    if (method === 'POST' && (path === '/mark-read' || path === '/active-session')) {
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok)
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });
      const body = parsed.data as { sessionId?: unknown };
      if (
        path === '/active-session' &&
        (body.sessionId === null || body.sessionId === undefined || body.sessionId === '')
      ) {
        onActiveSession?.(null);
        return jsonResponse(200, { ok: true, sessionId: null });
      }
      const checked = focusSessionBodySchema.safeParse({ sessionId: body.sessionId });
      if (!checked.success) {
        return jsonResponse(400, { ok: false, error: { code: 'invalid-session', message: 'sessionId is required' } });
      }
      if (path === '/mark-read') onMarkRead?.(checked.data.sessionId);
      else onActiveSession?.(checked.data.sessionId);
      return jsonResponse(200, { ok: true, sessionId: checked.data.sessionId });
    }

    if (method === 'POST' && path === '/reveal') {
      onRevealHost();
      return jsonResponse(200, { ok: true });
    }

    if (method === 'POST' && path === '/sidebar-projection') {
      if (headers?.channel !== 'web' || headers?.authenticated !== true) {
        return jsonResponse(403, {
          ok: false,
          error: {
            code: 'unauthenticated-channel',
            message: 'projection is accepted from an authenticated DSH web Peer only',
          },
        });
      }
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok) {
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });
      }
      const checked = sidebarProjectionBodySchema.safeParse(parsed.data);
      if (!checked.success) {
        return jsonResponse(400, {
          ok: false,
          error: { code: 'invalid-projection', message: 'invalid sidebar projection' },
        });
      }
      const outcome = onSidebarProjection?.(checked.data);
      return jsonResponse(200, { ok: true, accepted: outcome?.accepted === true });
    }

    if (method === 'POST' && path === '/session-titles') {
      const parsed = parseJsonBody(rawBody);
      if (!parsed.ok)
        return jsonResponse(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } });
      const checked = sessionTitlesBodySchema.safeParse(parsed.data);
      if (!checked.success) {
        return jsonResponse(400, { ok: false, error: { code: 'invalid-titles', message: 'invalid titles map' } });
      }
      for (const [sessionId, title] of Object.entries(checked.data.titles)) {
        queue.updateSessionTitle(sessionId, title);
      }
      return jsonResponse(200, { ok: true });
    }

    const assetMatch = /^\/assets\/([^/]+)\/([^/]+)$/u.exec(path);
    if (method === 'GET' && assetMatch) {
      const bucket = assetMatch[1] ?? '';
      let fileName = '';
      try {
        fileName = decodeURIComponent(assetMatch[2] ?? '');
      } catch {
        return jsonResponse(400, { ok: false, error: { code: 'bad-asset', message: 'malformed asset name' } });
      }
      if (!ALLOWED_BUCKETS.has(bucket)) {
        return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'unknown asset bucket' } });
      }
      const resolved = resolveAssetPath(bucket as AssetBucket, fileName, packageRoot);
      if (!resolved) {
        return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'asset not found' } });
      }
      const contentType = MIME_BY_EXT[extname(resolved).toLowerCase()] ?? 'application/octet-stream';
      return { status: 200, contentType, file: resolved };
    }

    return jsonResponse(404, { ok: false, error: { code: 'not-found', message: 'route not found' } });
  };
}
