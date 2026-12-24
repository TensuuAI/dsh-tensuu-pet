/**
 * DSH 前端无头跳转桥：不渲染任何界面元素（桌宠只运行在系统桌面）。
 *
 * 仅承担两项轻量工作：
 * 1. 长轮询 `/dsh-tensuu-pet/state`，收到 `focusSession` 信号时调用 `uiWorkspace.openSession` 一键切回原会话；
 * 2. 将当前会话列表的标题定期同步回宿主，使桌面卡片与通知能显示可读会话名称。
 * @module @tensuuai/dsh-tensuu-pet/client
 */
import { PACKAGE_ID, ROUTE_PREFIX } from '../shared/constants.ts';

interface ClientSessionRecord {
  readonly id?: string;
  readonly title?: string;
  readonly header?: { readonly id?: string; readonly title?: string };
}

interface ReactApi {
  createElement(name: string, props: object | null, ...children: unknown[]): unknown;
  useState<T>(value: T): [T, (value: T) => void];
  useEffect(effect: () => () => void, deps: unknown[]): void;
}

interface ClientContext {
  slots: {
    inject(name: string, init: () => () => void): () => void;
    register(options: object, render: () => unknown): () => void;
  };
  effect(callback: () => void | (() => void), label?: string): () => void;
  get(service: 'uiWorkspace'): { openSession?: (sessionId: string) => void } | undefined;
  get(service: 'sessions'): { list?: () => ClientSessionRecord[]; sessions?: ClientSessionRecord[] } | undefined;
  get(service: string): unknown;
}

interface StatePollPayload {
  readonly counter?: number;
  readonly sections?: {
    readonly focusSession?: {
      readonly counter: number;
      readonly data: { readonly sessionId: string } | null;
    };
  };
}

declare global {
  interface Window {
    __ModuleLoader__?: {
      load(entry: {
        id: string;
        factory: (require: (name: string) => ReactApi) => { inject: string[]; apply: (ctx: ClientContext) => void };
      }): void;
    };
  }
}

/** 从客户端 sessions 服务提取 `{ sessionId: title }` 映射。 */
function collectSessionTitles(ctx: ClientContext): Record<string, string> {
  const service = ctx.get('sessions');
  const rawList =
    typeof service?.list === 'function' ? service.list() : Array.isArray(service?.sessions) ? service.sessions : [];
  const titles: Record<string, string> = {};
  for (const item of rawList) {
    const id = item?.id ?? item?.header?.id;
    const title = item?.title ?? item?.header?.title;
    if (typeof id === 'string' && id && typeof title === 'string' && title.trim()) {
      titles[id] = title.trim();
    }
  }
  return titles;
}

function applyClient(ctx: ClientContext): void {
  ctx.effect(() => {
    let disposed = false;
    let lastCounter = 0;
    let lastFocusCounter = -1;
    let lastTitlesDigest = '';
    const controller = new AbortController();

    const syncTitles = async (): Promise<void> => {
      try {
        const titles = collectSessionTitles(ctx);
        const digest = JSON.stringify(titles);
        if (digest === lastTitlesDigest || Object.keys(titles).length === 0) return;
        lastTitlesDigest = digest;
        await fetch(`${ROUTE_PREFIX}/session-titles`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ titles }),
          signal: controller.signal,
        });
      } catch {
        /* 连接中断时静默忽略 */
      }
    };

    const pollLoop = async (): Promise<void> => {
      while (!disposed) {
        try {
          const query = lastCounter > 0 ? `?since=${lastCounter}&timeout=8000` : '';
          const res = await fetch(`${ROUTE_PREFIX}/state${query}`, {
            method: 'GET',
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!res.ok) {
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }
          const data = (await res.json()) as StatePollPayload;
          if (typeof data.counter === 'number') lastCounter = data.counter;
          const focusLeaf = data.sections?.focusSession;
          if (focusLeaf && typeof focusLeaf.counter === 'number') {
            if (lastFocusCounter >= 0 && focusLeaf.counter > lastFocusCounter && focusLeaf.data?.sessionId) {
              ctx.get('uiWorkspace')?.openSession?.(focusLeaf.data.sessionId);
            }
            lastFocusCounter = focusLeaf.counter;
          }
          void syncTitles();
        } catch {
          if (disposed) break;
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    };

    const titleTimer = setInterval(() => void syncTitles(), 10_000);
    void pollLoop();

    return () => {
      disposed = true;
      clearInterval(titleTimer);
      controller.abort();
    };
  }, 'tensuu-pet: headless client jump bridge');
}

window.__ModuleLoader__?.load({
  id: PACKAGE_ID,
  factory: (require) => ({
    inject: ['slots'],
    apply(ctx) {
      applyClient(ctx);
      const React = require('react');
      const h = React.createElement;
      ctx.effect(() =>
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-tensuu-pet',
              label: () => '天枢桌宠',
              order: 81,
            },
            function PetSettings() {
              const [status, setStatus] = React.useState('正在连接');
              const [busy, setBusy] = React.useState(false);
              async function update(action?: string) {
                if (action) setBusy(true);
                try {
                  const response = await fetch(
                    `${ROUTE_PREFIX}/desktop`,
                    action
                      ? {
                          method: 'POST',
                          headers: { 'x-pet-control': '1' },
                          body: action,
                        }
                      : { cache: 'no-store' },
                  );
                  if (!response.ok) throw new Error(`HTTP ${response.status}`);
                  setStatus((await response.json()).status);
                } catch (error) {
                  setStatus(`连接失败：${String(error)}`);
                } finally {
                  if (action) setBusy(false);
                }
              }
              React.useEffect(() => {
                void update();
                const timer = setInterval(() => void update(), 3000);
                return () => clearInterval(timer);
              }, []);
              const button = (label: string, action: string) =>
                h(
                  'button',
                  {
                    disabled: busy || status === '已停用',
                    onClick: () => void update(action),
                  },
                  label,
                );
              return h(
                'section',
                null,
                h('p', { role: 'status' }, `运行状态：${status}`),
                h(
                  'div',
                  { style: { display: 'flex', gap: 12 } },
                  button('显示桌宠', 'show'),
                  button('重置位置', 'reset'),
                  button(/失败|退出/.test(status) ? '重试启动' : '重启桌宠', 'restart'),
                ),
              );
            },
          ),
        ),
      );
    },
  }),
});
