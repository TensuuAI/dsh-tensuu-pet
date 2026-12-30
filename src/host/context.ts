/**
 * DSH 宿主上下文的受控结构化接口：避免把 any 泄漏到业务模块。
 * @module @tensuuai/dsh-tensuu-pet/host/context
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AskUserQuestionAnswer,
  AskUserQuestionRequestEvent,
  QuestionTimeoutId,
} from '@deepseek-ai/dsh-user-questions/types';
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types';

/** 宿主日志接口。 */
export interface HostLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug?(message: string): void;
}

/** DSH 宿主会话头部的最小视图。 */
export interface HostSessionHeaderLike {
  readonly id?: string;
  readonly title?: string;
  readonly origin?: string;
  readonly parentSession?: string;
  readonly delegationDepth?: number;
}

/** DSH 宿主会话对象的最小视图。 */
export interface HostSessionLike {
  readonly id?: string;
  readonly header?: HostSessionHeaderLike | null;
  /** 0.4.0 起的日志只读视图；存在时 `sessionTitle.get` 才可安全折叠。 */
  readonlyView?: () => unknown;
}

/** DSH 宿主活体 Agent 的最小视图。 */
export interface HostAgentLike {
  readonly id?: string;
  readonly session?: HostSessionLike | null;
}

/** DSH 宿主路由放行后附带的已认证 Peer 最小视图。 */
export interface HostPeerLike {
  readonly id?: string;
  readonly principal?: { readonly kind?: string };
}

/** DSH 宿主 `webServer` 服务的最小视图（0.4 起 handler 第三参数携带已认证 Peer）。 */
export interface HostWebServer {
  readonly port?: number;
  getOrigin?(): string;
  register(route: {
    readonly kind: 'prefix' | 'exact';
    readonly path: string;
    readonly auth?: 'required' | 'none';
    readonly handler: (req: IncomingMessage, res: ServerResponse, peer?: HostPeerLike) => void | Promise<void>;
  }): () => void;
}

/** DSH 宿主 `clientModules` 服务的最小视图：查询客户端插件图。 */
export interface HostClientModulesService {
  clientPath?(entryId: string): string | undefined;
}

/** DSH 宿主 `userQuestions` 服务的最小视图。 */
export interface HostUserQuestionsService {
  answer?(agent: unknown, callId: string, answer: AskUserQuestionAnswer): boolean;
  holdTimeout?(agent: unknown, id: QuestionTimeoutId): boolean;
}

/** DSH 宿主 `agents` 注册表的最小视图。 */
export interface HostAgentsService {
  get?(sessionId: string): HostAgentLike | undefined;
}

/** DSH 宿主 `sessions` 注册表的最小视图。 */
export interface HostSessionsService {
  get?(sessionId: string): HostSessionLike | undefined;
  list?(): readonly HostSessionLike[];
}

/** DSH 宿主 `sessionTitle` 服务的最小视图（0.4.0-rc.1 起可选提供）。 */
export interface HostSessionTitleService {
  get?(session: HostSessionLike): { readonly title?: string } | undefined;
  rename?(session: HostSessionLike, title: string): unknown;
  refresh?(session: HostSessionLike, signal?: AbortSignal): Promise<unknown>;
}

/** DSH 宿主 `connection` 服务的最小视图（用于拼接已鉴权站点地址）。 */
export interface HostConnectionService {
  authenticatedUrl?(origin: string): string;
}

/** 宿主事件监听选项。 */
export interface HostListenerOptions {
  readonly prepend?: boolean;
  readonly global?: boolean;
}

/** 宿主上下文最小契约（与 Cordis Context 运行时兼容）。 */
export interface HostContext {
  readonly webServer?: HostWebServer;
  readonly userQuestions?: HostUserQuestionsService;
  readonly agents?: HostAgentsService;
  readonly sessions?: HostSessionsService;
  readonly sessionTitle?: HostSessionTitleService;
  readonly connection?: HostConnectionService;
  readonly clientModules?: HostClientModulesService;
  logger?(name: string): HostLogger;
  get?<T = unknown>(name: string): T | undefined;
  effect(callback: () => (() => void) | void, label?: string): () => void;
  inject?(deps: readonly string[], callback: (scope: HostContext) => void): unknown;
  waterfall?(event: string, ...args: unknown[]): Promise<unknown>;
  on(
    event: 'user-questions/request',
    listener: (
      request: AskUserQuestionRequestEvent,
      next: () => Promise<AskUserQuestionAnswer>,
    ) => Promise<AskUserQuestionAnswer>,
    options?: HostListenerOptions,
  ): () => void;
  on(
    event: 'approval/request',
    listener: (request: ApprovalRequestEvent, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome>,
    options?: HostListenerOptions,
  ): () => void;
  on(
    event: 'session/event',
    listener: (session: HostSessionLike, event: Record<string, unknown>) => void,
    options?: HostListenerOptions,
  ): () => void;
  on(
    event: 'agent/error',
    listener: (payload: { readonly error?: unknown } | undefined) => void,
    options?: HostListenerOptions,
  ): () => void;
  on(event: string, listener: (...args: never[]) => void, options?: HostListenerOptions): () => void;
}

/** 宿主是否为 DSH Electron 桌面应用。 */
export function isDesktopHost(): boolean {
  return Boolean(process.versions.electron);
}

/**
 * 按名读取未注入的宿主可选服务。
 *
 * Cordis Context 代理对未注入服务的属性读取直接抛错，可选链没有保护作用；
 * `ctx.get` 经 `reflect.get` 查不到时返回 undefined，是唯一安全的动态读取入口。
 * 本插件保持 `inject: []`，所有可选服务读取必须经此函数。
 */
export function resolveHostService<T>(ctx: HostContext, name: string): T | undefined {
  return ctx.get?.<T>(name);
}

/** 从宿主上下文获取带插件前缀的结构化日志器。 */
export function resolveHostLogger(ctx: HostContext, scope: string): HostLogger {
  const fromCtx = typeof ctx.logger === 'function' ? ctx.logger(scope) : undefined;
  if (fromCtx) return fromCtx;
  return {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
}
