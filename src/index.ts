/**
 * DSH 工作型桌面宠物插件（`@tensuuai/dsh-tensuu-pet`）的 Cordis Host 入口。
 *
 * 严格遵循功能型插件导出规范：导出 `name`、`inject`、`Config`、`apply`（不导出 default）。
 * 聚焦五大工作能力：模型提问桌面直答、工具审批桌面直批、六档工作状态动画、多会话待办队列、系统通知与一键跳回原会话。
 * @module @tensuuai/dsh-tensuu-pet
 */
import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import Schema from '@deepseek-ai/schemastery';
import { BADGE_ALIGNS, defaultPetConfig, PET_CORNERS, type PetConfig } from './shared/config.ts';
import { PLUGIN_NAME, ROUTE_PREFIX } from './shared/constants.ts';
import { frameToNotification, type NotifyFrame } from './shared/notify.ts';
import { ConfigStore } from './host/config-store.ts';
import { resolveHostLogger, resolveHostService, type HostContext, type HostLogger } from './host/context.ts';
import { DesktopPetLauncher } from './host/desktop/launcher.ts';
import { registerApprovalBridge } from './host/interaction/approval-bridge.ts';
import { humanTodoBubbleText, latestPendingInteraction } from './host/interaction/human-todo-text.ts';
import {
  groupPendingByRoot,
  rootOfInteraction,
  withRootAttribution,
  type RootSessionResolver,
} from './host/interaction/pending-roots.ts';
import { InteractionQueue } from './host/interaction/queue.ts';
import { registerQuestionsBridge } from './host/interaction/questions-bridge.ts';
import { PACKAGE_ROOT, userConfigPath } from './host/paths.ts';
import { createRouteHandler, type RouteResult } from './host/routes/router.ts';
import { RootWorkflowStore } from './host/session/root-workflow-store.ts';
import {
  initialSidebarAlignmentSnapshot,
  SidebarAlignmentStore,
  strictAlignmentCapable,
} from './host/session/sidebar-alignment.ts';
import { registerSessionWatch, settledEventToNotify } from './host/session/session-watch.ts';
import { StateHub } from './host/state-hub.ts';

/** 请求体上限（字节），防止畸形大包耗尽内存。 */
const MAX_HTTP_BODY_BYTES = 128 * 1024;

const DEFAULTS = defaultPetConfig();

/** 插件名称（供 Cordis 日志与依赖识别）。 */
export const name = PLUGIN_NAME;

/** 插件无强依赖服务；`webServer` 等宿主可选能力在 `apply()` 内按需热挂接。 */
export const inject: readonly string[] = [];

/** DSH 设置页可编辑的插件配置 Schema（与 `src/shared/config.ts` 及 `locale/*.json` 严格对齐）。 */
export const Config = Schema.object({
  enabled: Schema.boolean().default(DEFAULTS.enabled),
  petBubbleMode: Schema.boolean().default(DEFAULTS.petBubbleMode),
  petName: Schema.string().default(DEFAULTS.petName),
  sizePx: Schema.number().min(180).max(640).step(10).default(DEFAULTS.sizePx),
  badgeAlign: Schema.union([...BADGE_ALIGNS]).default(DEFAULTS.badgeAlign),
  corner: Schema.union([...PET_CORNERS]).default(DEFAULTS.corner),
  marginXPx: Schema.number().min(0).max(400).step(4).default(DEFAULTS.marginXPx),
  marginYPx: Schema.number().min(0).max(400).step(4).default(DEFAULTS.marginYPx),
  autoExpandCard: Schema.boolean().default(DEFAULTS.autoExpandCard),
  notificationsEnabled: Schema.boolean().default(DEFAULTS.notificationsEnabled),
  clickSoundEnabled: Schema.boolean().default(DEFAULTS.clickSoundEnabled),
  automationSilent: Schema.boolean().default(DEFAULTS.automationSilent),
  trayEnabled: Schema.boolean().default(DEFAULTS.trayEnabled),
  confineToScreen: Schema.boolean().default(DEFAULTS.confineToScreen),
  idleRandomAnimations: Schema.boolean().default(DEFAULTS.idleRandomAnimations),
  idleAnimationIntervalSec: Schema.number().min(8).max(300).step(1).default(DEFAULTS.idleAnimationIntervalSec),
  alwaysOnTop: Schema.boolean().default(DEFAULTS.alwaysOnTop),
  hideOnFullscreen: Schema.boolean().default(DEFAULTS.hideOnFullscreen),
  revealScheme: Schema.string().default(DEFAULTS.revealScheme),
});

interface ElectronBrowserWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

interface ElectronModuleLike {
  BrowserWindow?: {
    getAllWindows?: () => readonly ElectronBrowserWindowLike[];
  };
}

/** 读取 HTTP 请求体文本（受 128 KB 上限保护）。 */
function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_HTTP_BODY_BYTES) {
        req.destroy();
        reject(new Error('request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function controlFailureStatus(code: string): number {
  if (code === 'invalid-action') return 400;
  if (code === 'launcher-disabled') return 409;
  if (code === 'helper-timeout') return 504;
  return 503;
}

/** 将静态素材文件按 HTTP Range 或整文件流式写回响应。 */
function streamAssetFile(req: IncomingMessage, res: ServerResponse, result: RouteResult): void {
  const filePath = result.file;
  if (!filePath) return;
  let size = 0;
  try {
    size = statSync(filePath).size;
  } catch {
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: { code: 'not-found', message: 'asset missing' } }));
    return;
  }
  const contentType = result.contentType ?? 'application/octet-stream';
  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(size - 1, Number.parseInt(match[2], 10)) : size - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && end < size) {
        res.writeHead(206, {
          'content-type': contentType,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${size}`,
          'content-length': String(end - start + 1),
          'cache-control': 'public, max-age=3600',
        });
        createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }
  res.writeHead(200, {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'content-length': String(size),
    'cache-control': 'public, max-age=3600',
  });
  createReadStream(filePath).pipe(res);
}

/** 尝试将 DSH 桌面主窗口唤起至前台（仅在 Electron 主进程宿主内生效）。 */
function revealHostWindow(logger: HostLogger): void {
  if (typeof process.versions.electron !== 'string') return;
  try {
    const req = createRequire(import.meta.url);
    const mod = req('electron') as ElectronModuleLike | undefined;
    const windows = mod?.BrowserWindow?.getAllWindows?.() ?? [];
    const mainWin = windows.find((win) => !win.isDestroyed());
    if (!mainWin) return;
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
  } catch (error) {
    logger.debug?.(`[tensuu-pet] revealHostWindow skipped: ${String(error)}`);
  }
}

/**
 * Cordis 插件主挂载函数。
 *
 * 初始化配置存储、状态广播中心、提问/审批直连桥、会话状态观察器、HTTP 路由以及桌面 Electron 子进程，
 * 并在插件停用或重载时通过 `ctx.effect` 彻底释放所有监听与子进程。
 */
export function apply(ctx: HostContext, hostConfig?: Partial<PetConfig>): void {
  const logger = resolveHostLogger(ctx, PLUGIN_NAME);
  const configStore = new ConfigStore(userConfigPath(), logger);
  if (hostConfig && typeof hostConfig.enabled === 'boolean' && hostConfig.enabled !== configStore.get().enabled) {
    configStore.update({ enabled: hostConfig.enabled });
  }
  const stateHub = new StateHub(configStore.get());

  const emitNotify = (frame: NotifyFrame): void => {
    stateHub.publishNotify(frameToNotification(frame));
  };

  let publishing = false;
  let activeRootResolver: RootSessionResolver | null = null;
  const resolveRoot: RootSessionResolver = (sessionId) =>
    activeRootResolver?.(sessionId) ?? { sessionId, title: queue.sessionTitleOf(sessionId) };
  const workflow = new RootWorkflowStore({
    onChange: () => publishEffectiveWorkStatus(),
    onSettled: (event) => {
      const frame = settledEventToNotify(event, `notify_${event.outcome}_${event.sessionId}_${event.generation}`);
      if (frame) emitNotify(frame);
    },
  });

  /** 当存在待处理提问或审批时，强制将桌宠展示状态锁定在 `waiting`。 */
  function publishEffectiveWorkStatus(): void {
    if (publishing) return;
    publishing = true;
    try {
      const pending = queue.list();
      if (pending.length > 0) {
        const attributed = withRootAttribution(pending, resolveRoot);
        if (JSON.stringify(attributed) !== JSON.stringify(stateHub.snapshot().sections.pendingQueue.data)) {
          stateHub.publishPendingQueue(attributed);
        }
      }
      const groups = groupPendingByRoot(pending, resolveRoot);
      const pendingRootIds = new Set(groups.map((group) => group.root.sessionId));
      for (const root of workflow.snapshot().roots) {
        if (!pendingRootIds.has(root.sessionId) && root.bucket === 'waiting') {
          workflow.setWaiting(root.sessionId, false, root.sessionTitle);
        }
      }
      for (const group of groups) {
        const newest = group.items[group.items.length - 1];
        if (newest) workflow.setWaiting(group.root.sessionId, true, group.root.title, humanTodoBubbleText(newest));
      }
      const next = workflow.snapshot();
      const latest = latestPendingInteraction(pending);
      if (latest) {
        const root = rootOfInteraction(latest, resolveRoot);
        stateHub.publishWorkStatus({
          ...next,
          state: 'waiting',
          task: humanTodoBubbleText(latest),
          sessionId: root.sessionId,
          sessionTitle: root.title,
          updatedAtMs: Date.now(),
        });
        return;
      }
      stateHub.publishWorkStatus(next);
    } finally {
      publishing = false;
    }
  }

  const queue = new InteractionQueue((items) => {
    stateHub.publishPendingQueue(withRootAttribution(items, resolveRoot));
    publishEffectiveWorkStatus();
  });

  // session-watch 晚于桥接注册：经装配根的可变引用接入，请求到达时才解引用，注册顺序不再影响请求路径。
  let isSessionSilent: ((sessionId: string) => boolean) | null = null;
  const questionsBridge = registerQuestionsBridge({
    ctx,
    queue,
    logger,
    onNotify: emitNotify,
    isSessionSilent: (sessionId) => isSessionSilent?.(sessionId) ?? false,
  });

  registerApprovalBridge({
    ctx,
    queue,
    logger,
    onNotify: emitNotify,
    isSessionSilent: (sessionId) => isSessionSilent?.(sessionId) ?? false,
  });

  const sessionWatch = registerSessionWatch({
    ctx,
    workflow,
    queue,
    questionsBridge,
    isAutomationSilent: () => configStore.get().automationSilent,
    onWorkStatusChange: publishEffectiveWorkStatus,
    onNotify: emitNotify,
  });
  isSessionSilent = sessionWatch.isSilentSession;
  activeRootResolver = sessionWatch.resolveRoot;

  let launcher: DesktopPetLauncher | null = null;
  const sidebarAlignment = new SidebarAlignmentStore();

  const handleRoute = createRouteHandler({
    configStore,
    stateHub,
    queue,
    packageRoot: PACKAGE_ROOT,
    onRevealHost: () => revealHostWindow(logger),
    onConfigChanged: () => {
      launcher?.syncEnabled(configStore.get().enabled);
    },
    onMarkRead: (sessionId) => {
      if (sidebarAlignment.hasSource()) return;
      workflow.markRead(sessionId);
      publishEffectiveWorkStatus();
    },
    onActiveSession: (sessionId) => {
      if (sidebarAlignment.hasSource()) return;
      workflow.setViewedRoot(sessionId);
      publishEffectiveWorkStatus();
    },
    onSidebarProjection: (frame) => {
      const outcome = sidebarAlignment.apply(frame, Date.now());
      if (outcome.accepted) stateHub.publishSidebarAlignment(outcome.snapshot);
      return outcome;
    },
  });

  // 支持严格对齐的 0.4 宿主在首个客户端帧到达前发布「未就绪」快照：桌宠隐藏对齐计数而保留旧事件链动画与交互。
  // 探测只读宿主自身的客户端插件图（clientModules.clientPath），不采信浏览器页面自报。
  const initializeSidebarAlignment = (scope: HostContext): void => {
    if (sidebarAlignment.hasSource()) return;
    if (!strictAlignmentCapable(scope)) return;
    stateHub.publishSidebarAlignment(initialSidebarAlignmentSnapshot());
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['clientModules'], initializeSidebarAlignment);
  } else {
    initializeSidebarAlignment(ctx);
  }

  // 挂载到 DSH webServer（优先使用 ctx.inject 动态热挂接，兼容 webServer 晚于本插件启动或热重载）
  const mountWebServer = (scope: HostContext): void => {
    const server = resolveHostService<HostContext['webServer']>(scope, 'webServer');
    if (!server) return;
    scope.effect(() => {
      const unregister = server.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        auth: 'required',
        handler: async (req, res, peer) => {
          const controller = new AbortController();
          res.once('close', () => controller.abort());
          try {
            const method = req.method ?? 'GET';
            const body =
              method === 'POST' || method === 'PUT' || method === 'PATCH' ? await readRequestBody(req) : undefined;
            if (req.url === `${ROUTE_PREFIX}/desktop` && launcher && (method === 'GET' || method === 'POST')) {
              if (method === 'POST') {
                if (
                  req.headers['x-pet-control'] !== '1' ||
                  !body ||
                  !['show', 'reset', 'restart', 'card'].includes(body)
                ) {
                  res.writeHead(400);
                  res.end();
                  return;
                }
                const control = await launcher.control(body, controller.signal);
                if (res.writableEnded || res.destroyed) return;
                if (!control.ok) {
                  res.writeHead(controlFailureStatus(control.error.code), {
                    'content-type': 'application/json; charset=utf-8',
                    'cache-control': 'no-store',
                  });
                  res.end(JSON.stringify({ ok: false, error: control.error, status: launcher.status() }));
                  return;
                }
                res.writeHead(control.delivery === 'dispatched' ? 202 : 200, {
                  'content-type': 'application/json; charset=utf-8',
                  'cache-control': 'no-store',
                });
                res.end(JSON.stringify({ ok: true, delivery: control.delivery, status: launcher.status() }));
                return;
              }
              res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
              res.end(JSON.stringify({ status: launcher.status() }));
              return;
            }
            const result = await handleRoute(req.url ?? ROUTE_PREFIX, method, body, controller.signal, {
              channel: 'web',
              authenticated: peer !== undefined && peer !== null,
            });
            if (res.writableEnded) return;
            if (result.file) {
              streamAssetFile(req, res, result);
              return;
            }
            res.writeHead(result.status, {
              'content-type': result.contentType ?? 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            });
            res.end(result.body ?? '');
          } catch (error) {
            if (res.writableEnded) return;
            const message = error instanceof Error ? error.message : String(error);
            const status = message === 'request body too large' ? 413 : 500;
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: { code: 'http-error', message } }));
          }
        },
      });
      return () => unregister?.();
    }, 'tensuu-pet: webServer route');
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], mountWebServer);
  } else {
    mountWebServer(ctx);
  }

  // 启动并托管独立的 Electron 桌面宠物子进程
  launcher = new DesktopPetLauncher({
    logger,
    handleRoute,
    packageRoot: PACKAGE_ROOT,
    resolveHostOrigin: () => {
      const server = resolveHostService<HostContext['webServer']>(ctx, 'webServer');
      if (server?.getOrigin) return server.getOrigin();
      if (typeof server?.port === 'number' && server.port > 0) return `http://127.0.0.1:${server.port}`;
      return '';
    },
  });
  ctx.effect(() => {
    if (configStore.get().enabled) {
      launcher?.start();
    }
    return () => {
      queue.dispose();
      stateHub.dispose();
      void launcher?.stop();
    };
  }, 'tensuu-pet: desktop launcher');
}
