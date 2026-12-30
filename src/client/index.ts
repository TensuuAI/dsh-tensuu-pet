/**
 * DSH 前端客户端：会话跳转桥，以及设置页里的桌宠配置面板。
 *
 * 1. 长轮询 `/dsh-tensuu-pet/state`，收到 `focusSession` 时切回原会话，并同步会话标题；
 * 2. 在 `settings.section` 渲染桌宠开关、即时动作与实际生效的配置项。
 * @module @tensuuai/dsh-tensuu-pet/client
 */
import { viewedRootSessionId, type ClientSessionList } from './active-session.ts';
import { alignmentCapable, startSidebarAlignment } from './sidebar-projection.ts';
import { DEFAULT_PET_NAME, PACKAGE_ID, ROUTE_PREFIX } from '../shared/constants.ts';
import {
  PET_SIZE_MAX_PERCENT,
  PET_SIZE_MIN_PERCENT,
  PET_SIZE_PRESETS_PX,
  parseSizePercentInput,
  sizePercentToPx,
  sizePxToPercent,
} from '../shared/pet-size.ts';

interface ClientSessionRecord {
  readonly id?: string;
  readonly title?: string;
  readonly header?: { readonly id?: string; readonly title?: string };
}

interface ReactApi {
  createElement(name: string, props: object | null, ...children: unknown[]): unknown;
  useState<T>(value: T): [T, (value: T | ((current: T) => T)) => void];
  useEffect(effect: () => () => void, deps: unknown[]): void;
  useRef<T>(value: T): { current: T };
}

interface ClientContext {
  slots: {
    inject(name: string, init: () => () => void): () => void;
    register(options: object, render: () => unknown): () => void;
  };
  effect(callback: () => void | (() => void), label?: string): () => void;
  get(service: 'uiWorkspace'): { openSession?: (sessionId: string) => void } | undefined;
  get(service: 'sessions'):
    | {
        list?: () => ClientSessionList | ClientSessionRecord[];
        sessions?: ClientSessionRecord[];
      }
    | undefined;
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

interface PetPanelConfig {
  enabled: boolean;
  petBubbleMode: boolean;
  petName: string;
  sizePx: number;
  badgeAlign: 'left' | 'center' | 'right';
  autoExpandCard: boolean;
  notificationsEnabled: boolean;
  clickSoundEnabled: boolean;
  automationSilent: boolean;
  trayEnabled: boolean;
  idleRandomAnimations: boolean;
  idleAnimationIntervalSec: number;
  alwaysOnTop: boolean;
  hideOnFullscreen: boolean;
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

const STRINGS = {
  zh: {
    title: '天枢桌宠',
    lead: '这些选项会立刻写回桌宠。右键菜单或托盘里的改动也会同步到这里。',
    loading: '正在读取配置',
    loadFailed: '暂时读不到配置',
    status: '运行状态',
    enabled: '启用桌宠',
    enabledHint: '关闭后桌宠窗口会退出，设置仍会保留。',
    actions: '快捷操作',
    show: '显示桌宠',
    reset: '重置位置',
    restart: '重启桌宠',
    retry: '重试启动',
    card: '切换交互卡片',
    appearance: '外观与窗口',
    petBubbleMode: '气泡模式',
    petBubbleModeHint: '隐藏鱼动画及其响应区域，仅保留状态气泡；卡片、菜单、点击气泡与拖动照常。',
    size: '桌宠尺寸',
    sizeHint: '100% 为默认大小。可拖动滑动条，或直接输入百分比。',
    sizePercent: '尺寸百分比',
    petName: '宠物名称',
    petNameHint: `用于空闲气泡；留空时显示“${DEFAULT_PET_NAME}”，最长 32 字。`,
    petNamePlaceholder: `默认：${DEFAULT_PET_NAME}`,
    sizeSmall: '小',
    sizeMedium: '中',
    sizeLarge: '大',
    badgeAlign: '角标对齐',
    badgeAlignHint: '状态气泡和四类计数一起对齐。居右保持当前位置，居中对齐人物中线，居左按居右位置相对人物中线镜像。',
    badgeAlignLeft: '居左',
    badgeAlignCenter: '居中',
    badgeAlignRight: '居右',
    alwaysOnTop: '窗口置顶',
    alwaysOnTopHint: '关闭后普通窗口可以盖住桌宠。',
    hideOnFullscreen: '全屏时隐藏',
    hideOnFullscreenHint: '前台窗口全屏时自动隐藏桌宠。',
    trayEnabled: '系统托盘',
    trayEnabledHint: '在系统托盘保留快捷菜单。',
    interaction: '提醒与互动',
    autoExpandCard: '提问/审批自动弹卡',
    autoExpandCardHint: '关闭后只亮提醒，点击气泡或桌宠再展开。',
    notificationsEnabled: '系统通知提醒',
    notificationsEnabledHint: '同一会话只保留最新一条通知。',
    clickSoundEnabled: '点击反馈音效',
    clickSoundEnabledHint: '点击桌宠时播放内置音效。',
    automationSilent: '忽略定时任务回合',
    automationSilentHint: '定时任务触发的回合不显示工作状态、不计入待办、不发通知；其中的提问与审批只在网页端处理。',
    idle: '空闲动画',
    idleRandomAnimations: '空闲随机动作',
    idleRandomAnimationsHint: '空闲时从素材库轮播轻松小动作；关闭后只循环待机动作。',
    idleInterval: '空闲动作间隔',
    idleIntervalHint: '单位秒，范围 8 到 300。',
    saved: '已保存',
    saveFailed: '没有保存',
    connecting: '正在连接',
    connectFailed: '连接失败',
  },
  en: {
    title: 'Tensuu Pet',
    lead: 'Changes write back to the pet immediately. Edits from the context menu or tray also refresh here.',
    loading: 'Loading settings',
    loadFailed: 'Could not load settings',
    status: 'Status',
    enabled: 'Enable pet',
    enabledHint: 'Turning this off closes the pet window and keeps your settings.',
    actions: 'Quick actions',
    show: 'Show pet',
    reset: 'Reset position',
    restart: 'Restart pet',
    retry: 'Retry launch',
    card: 'Toggle work card',
    appearance: 'Appearance and window',
    petBubbleMode: 'Bubble mode',
    petBubbleModeHint:
      'Hide the pet animation and its hit area; keep the status bubble, cards, menus, bubble clicks, and dragging.',
    size: 'Pet size',
    sizeHint: '100% is the default size. Drag the slider or type a percentage.',
    sizePercent: 'Size percentage',
    petName: 'Pet name',
    petNameHint: `Shown on the idle bubble. Leave blank for "${DEFAULT_PET_NAME}"; up to 32 characters.`,
    petNamePlaceholder: `Default: ${DEFAULT_PET_NAME}`,
    sizeSmall: 'Small',
    sizeMedium: 'Medium',
    sizeLarge: 'Large',
    badgeAlign: 'Badge alignment',
    badgeAlignHint:
      'The status bubble and four counters share one alignment. Right stays where it is, center follows the character midline, and left mirrors the right placement across that midline.',
    badgeAlignLeft: 'Left',
    badgeAlignCenter: 'Center',
    badgeAlignRight: 'Right',
    alwaysOnTop: 'Always on top',
    alwaysOnTopHint: 'When off, ordinary windows can cover the pet.',
    hideOnFullscreen: 'Hide in fullscreen',
    hideOnFullscreenHint: 'Hide the pet while the foreground window is fullscreen.',
    trayEnabled: 'System tray',
    trayEnabledHint: 'Keep a shortcut menu in the system tray.',
    interaction: 'Alerts and interaction',
    autoExpandCard: 'Auto-open question cards',
    autoExpandCardHint: 'When off, the pet only shows a badge until you click it.',
    notificationsEnabled: 'System notifications',
    notificationsEnabledHint: 'Each session keeps only the latest notification.',
    clickSoundEnabled: 'Click sound',
    clickSoundEnabledHint: 'Play the built-in sound when the pet is clicked.',
    automationSilent: 'Ignore scheduled turns',
    automationSilentHint:
      'Scheduled turns skip pet status, todos, and notifications; questions and approvals appear only in the web UI.',
    idle: 'Idle animation',
    idleRandomAnimations: 'Random idle actions',
    idleRandomAnimationsHint:
      'Play light idle animations while nothing is running; when off, only the idle action loops.',
    idleInterval: 'Idle action interval',
    idleIntervalHint: 'Seconds, from 8 to 300.',
    saved: 'Saved',
    saveFailed: 'Not saved',
    connecting: 'Connecting',
    connectFailed: 'Connection failed',
  },
} as const;

type Copy = { [K in keyof (typeof STRINGS)['zh']]: string };

const pageStyle = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '28px',
  width: '100%',
  maxWidth: '880px',
  minWidth: 0,
  boxSizing: 'border-box',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'inherit',
};
const stackStyle = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '10px', width: '100%', minWidth: 0 };
const cardStyle = {
  border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4))',
  background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2))',
  borderRadius: 'var(--dsw-radius-xl, 20px)',
  padding: '4px 16px',
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
};
const titleStyle = { margin: 0, fontSize: '14px', lineHeight: '22px', fontWeight: 500 };
const detailStyle = {
  margin: '2px 0 0',
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: '12px',
  lineHeight: '18px',
};
const hintStyle = { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', lineHeight: '20px' };
const groupTitleStyle = { margin: 0, fontSize: '13px', lineHeight: '22px', fontWeight: 500 };
const fieldStyle = {
  height: '32px',
  maxWidth: '120px',
  padding: '0 10px',
  border: '0.5px solid var(--dsw-alias-border-l3)',
  borderRadius: 'var(--dsw-radius-sm, 8px)',
  background: 'var(--dsw-alias-bg-layer-1)',
  color: 'var(--dsw-alias-label-primary)',
  fontSize: '13px',
  boxSizing: 'border-box',
};

function detectLang(): 'zh' | 'en' {
  const raw = `${document.documentElement.lang || ''} ${navigator.language || ''}`.toLowerCase();
  return raw.includes('zh') ? 'zh' : 'en';
}

function asPanelConfig(raw: unknown): PetPanelConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled !== false,
    petBubbleMode: value.petBubbleMode === true,
    petName: typeof value.petName === 'string' ? value.petName : '',
    sizePx: Number(value.sizePx) || 340,
    badgeAlign: value.badgeAlign === 'left' || value.badgeAlign === 'center' ? value.badgeAlign : 'right',
    autoExpandCard: value.autoExpandCard === true,
    notificationsEnabled: value.notificationsEnabled !== false,
    clickSoundEnabled: value.clickSoundEnabled !== false,
    automationSilent: value.automationSilent === true,
    trayEnabled: value.trayEnabled !== false,
    idleRandomAnimations: value.idleRandomAnimations !== false,
    idleAnimationIntervalSec: Number(value.idleAnimationIntervalSec) || 18,
    alwaysOnTop: value.alwaysOnTop !== false,
    hideOnFullscreen: value.hideOnFullscreen !== false,
  };
}

function ensureSizeSliderStyle(): void {
  if (document.getElementById('tensuu-pet-size-slider-style')) return;
  const style = document.createElement('style');
  style.id = 'tensuu-pet-size-slider-style';
  style.textContent = `
    input[data-pet-size-slider] {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: 4px;
      margin: 0;
      border-radius: 999px;
      background: var(--dsw-alias-border-l3);
      outline: none;
    }
    input[data-pet-size-slider]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 16px;
      height: 16px;
      border-radius: 999px;
      background: var(--dsw-alias-brand-primary);
      border: 0;
      cursor: pointer;
    }
    input[data-pet-size-slider]::-moz-range-thumb {
      width: 16px;
      height: 16px;
      border-radius: 999px;
      background: var(--dsw-alias-brand-primary);
      border: 0;
      cursor: pointer;
    }
  `;
  document.head.appendChild(style);
}

/** 从客户端 sessions 服务提取 `{ sessionId: title }` 映射。 */
function collectSessionTitles(ctx: ClientContext): Record<string, string> {
  const service = ctx.get('sessions');
  const listed = typeof service?.list === 'function' ? service.list() : service?.sessions;
  const rawList = Array.isArray(listed)
    ? listed
    : listed && typeof listed === 'object' && 'byId' in listed && listed.byId
      ? Object.values(listed.byId)
      : Array.isArray(service?.sessions)
        ? service.sessions
        : [];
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

    let lastViewedRoot: string | null | undefined;
    const reportViewedRoot = async (): Promise<void> => {
      try {
        // 严格对齐模式下已读由 DSH 主视图确认，旧版 active-session 轮询只留给兼容模式。
        if (alignmentCapable(ctx)) return;
        const service = ctx.get('sessions');
        const listed = typeof service?.list === 'function' ? service.list() : service?.sessions;
        const rootId = viewedRootSessionId(
          (listed ?? null) as ClientSessionList | null,
          document.visibilityState,
          document.hasFocus(),
        );
        if (rootId === lastViewedRoot) return;
        lastViewedRoot = rootId;
        await fetch(`${ROUTE_PREFIX}/active-session`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: rootId }),
          signal: controller.signal,
        });
      } catch {
        /* 连接中断时静默忽略 */
      }
    };

    const titleTimer = setInterval(() => void syncTitles(), 10_000);
    const viewTimer = setInterval(() => void reportViewedRoot(), 1500);
    const onViewChange = () => {
      void reportViewedRoot();
    };
    document.addEventListener('visibilitychange', onViewChange);
    window.addEventListener('focus', onViewChange);
    window.addEventListener('blur', onViewChange);
    void pollLoop();
    void reportViewedRoot();
    const stopSidebarAlignment = startSidebarAlignment(ctx, ROUTE_PREFIX);

    return () => {
      disposed = true;
      clearInterval(titleTimer);
      clearInterval(viewTimer);
      document.removeEventListener('visibilitychange', onViewChange);
      window.removeEventListener('focus', onViewChange);
      window.removeEventListener('blur', onViewChange);
      controller.abort();
      stopSidebarAlignment();
    };
  }, 'tensuu-pet: headless client jump bridge');
}

function PetSettings(React: ReactApi) {
  const h = React.createElement;
  return function TensuuPetSettings() {
    const t: Copy = STRINGS[detectLang()];
    const [status, setStatus] = React.useState<string>(t.connecting);
    const [config, setConfig] = React.useState<PetPanelConfig | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [actionError, setActionError] = React.useState<string | null>(null);
    const [saveState, setSaveState] = React.useState<'idle' | 'saved' | 'failed'>('idle');
    const [intervalDraft, setIntervalDraft] = React.useState('18');
    const [nameDraft, setNameDraft] = React.useState('');
    const editingName = React.useRef(false);
    const [sizePercentDraft, setSizePercentDraft] = React.useState('100');
    const [sizeSliderPercent, setSizeSliderPercent] = React.useState(100);
    const editingInterval = React.useRef(false);
    const editingSize = React.useRef(false);
    const busyRef = React.useRef(false);
    const sizeCommitTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    async function refreshStatus(): Promise<void> {
      try {
        const response = await fetch(`${ROUTE_PREFIX}/desktop`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setStatus(String((await response.json()).status ?? t.connectFailed));
      } catch (error) {
        setStatus(`${t.connectFailed}：${String(error)}`);
      }
    }

    async function refreshConfig(): Promise<void> {
      if (busyRef.current) return;
      try {
        const response = await fetch(`${ROUTE_PREFIX}/config`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const next = asPanelConfig(await response.json());
        if (!next) throw new Error('invalid config');
        setConfig(next);
        if (!editingName.current) setNameDraft(next.petName);
        if (!editingInterval.current) setIntervalDraft(String(next.idleAnimationIntervalSec));
        if (!editingSize.current) {
          const percent = sizePxToPercent(next.sizePx);
          setSizePercentDraft(String(percent));
          setSizeSliderPercent(percent);
        }
      } catch {
        setConfig((current: PetPanelConfig | null) => {
          if (!current) setSaveState('failed');
          return current;
        });
      }
    }

    async function patchConfig(patch: Partial<PetPanelConfig>): Promise<void> {
      busyRef.current = true;
      setBusy(true);
      setSaveState('idle');
      try {
        const response = await fetch(`${ROUTE_PREFIX}/config`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const payload = (await response.json()) as { ok?: boolean; config?: unknown };
        if (!response.ok || payload.ok === false) throw new Error(`HTTP ${response.status}`);
        const next = asPanelConfig(payload.config ?? payload);
        if (next) {
          setConfig(next);
          if (!editingName.current) setNameDraft(next.petName);
          if (!editingInterval.current) setIntervalDraft(String(next.idleAnimationIntervalSec));
          if (!editingSize.current) {
            const percent = sizePxToPercent(next.sizePx);
            setSizePercentDraft(String(percent));
            setSizeSliderPercent(percent);
          }
        }
        setSaveState('saved');
        void refreshStatus();
      } catch {
        setSaveState('failed');
        void refreshConfig();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    }

    async function runAction(action: string): Promise<void> {
      setBusy(true);
      setActionError(null);
      try {
        const response = await fetch(`${ROUTE_PREFIX}/desktop`, {
          method: 'POST',
          headers: { 'x-pet-control': '1' },
          body: action,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error?.message || `HTTP ${response.status}`);
        setStatus(String(payload?.status ?? t.connectFailed));
      } catch (error) {
        setActionError(`${t.connectFailed}：${String(error)}`);
      } finally {
        setBusy(false);
      }
    }

    React.useEffect(() => {
      void refreshStatus();
      void refreshConfig();
      const timer = setInterval(() => {
        void refreshStatus();
        void refreshConfig();
      }, 3000);
      const onFocus = () => {
        void refreshStatus();
        void refreshConfig();
      };
      window.addEventListener('focus', onFocus);
      ensureSizeSliderStyle();
      return () => {
        clearInterval(timer);
        if (sizeCommitTimer.current) clearTimeout(sizeCommitTimer.current);
        window.removeEventListener('focus', onFocus);
      };
    }, []);

    const toggle = (name: string, label: string, checked: boolean, onChange: (value: boolean) => void) =>
      h(
        'button',
        {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          'data-pet-switch': name,
          disabled: busy,
          onClick: () => onChange(!checked),
          style: {
            width: '36px',
            height: '20px',
            border: 0,
            borderRadius: '999px',
            padding: '2px',
            background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l3)',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.5 : 1,
            flex: '0 0 auto',
          },
        },
        h('span', {
          style: {
            display: 'block',
            width: '16px',
            height: '16px',
            borderRadius: '999px',
            background: checked
              ? 'var(--dsw-alias-label-primary-foreground)'
              : 'var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground))',
            transform: checked ? 'translateX(16px)' : 'translateX(0)',
            transition: 'transform 120ms ease',
          },
        }),
      );

    const row = (body: unknown[], control: unknown, first = false) =>
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            padding: '12px 0',
            borderTop: first ? 0 : '0.5px solid var(--dsw-alias-border-l3)',
          },
        },
        h('div', { style: { flex: '1 1 0%', minWidth: 0 } }, ...body),
        control,
      );

    const actionButton = (label: string, action: string, primary = false) =>
      h(
        'button',
        {
          type: 'button',
          disabled: busy || (action !== 'restart' && status === '已停用'),
          onClick: () => void runAction(action),
          style: {
            height: '32px',
            padding: '0 12px',
            border: 0,
            borderRadius: 'var(--dsw-radius-md, 12px)',
            fontSize: '13px',
            fontWeight: 500,
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.45 : 1,
            color: primary ? 'var(--dsw-alias-label-primary-foreground)' : 'var(--dsw-alias-label-primary)',
            background: primary ? 'var(--dsw-alias-button-primary-fill)' : 'transparent',
            boxShadow: primary ? 'none' : 'inset 0 0 0 0.5px var(--dsw-alias-border-l3)',
          },
        },
        label,
      );

    const commitSizePercent = (percent: number) => {
      const sizePx = sizePercentToPx(percent);
      const nextPercent = sizePxToPercent(sizePx);
      setSizeSliderPercent(nextPercent);
      setSizePercentDraft(String(nextPercent));
      if (!config || sizePx !== config.sizePx) void patchConfig({ sizePx });
    };

    const scheduleSizeCommit = (percent: number) => {
      if (sizeCommitTimer.current) clearTimeout(sizeCommitTimer.current);
      sizeCommitTimer.current = setTimeout(() => {
        sizeCommitTimer.current = null;
        editingSize.current = false;
        commitSizePercent(percent);
      }, 160);
    };

    const commitName = () => {
      editingName.current = false;
      const trimmed = nameDraft.trim().slice(0, 32);
      if (config && trimmed !== config.petName) void patchConfig({ petName: trimmed });
      else setNameDraft(trimmed);
    };

    const segments = (value: number, onChange: (next: number) => void) =>
      h(
        'div',
        {
          role: 'radiogroup',
          'aria-label': t.size,
          style: {
            display: 'flex',
            gap: '2px',
            padding: '4px',
            borderRadius: 'var(--dsw-radius-md, 12px)',
            background: 'var(--dsw-alias-interactive-bg-hover)',
          },
        },
        (
          [
            [PET_SIZE_PRESETS_PX[0], t.sizeSmall],
            [PET_SIZE_PRESETS_PX[1], t.sizeMedium],
            [PET_SIZE_PRESETS_PX[2], t.sizeLarge],
          ] as const
        ).map(([size, label]) => {
          const selected = value === size;
          return h(
            'button',
            {
              key: String(size),
              type: 'button',
              role: 'radio',
              'aria-checked': selected,
              disabled: busy,
              onClick: () => onChange(size),
              style: {
                height: '28px',
                padding: '0 10px',
                border: 0,
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                fontSize: '13px',
                fontWeight: 500,
                cursor: busy ? 'default' : 'pointer',
                color: selected ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                background: selected ? 'var(--dsw-alias-bg-layer-1)' : 'transparent',
                boxShadow: selected ? 'var(--dsw-elevation-soft, 0 1px 2px rgb(0 0 0 / 8%))' : 'none',
              },
            },
            label,
          );
        }),
      );

    const alignSegments = (
      value: PetPanelConfig['badgeAlign'],
      onChange: (next: PetPanelConfig['badgeAlign']) => void,
    ) =>
      h(
        'div',
        {
          role: 'radiogroup',
          'aria-label': t.badgeAlign,
          'data-pet-badge-align': value,
          style: {
            display: 'flex',
            gap: '2px',
            padding: '4px',
            borderRadius: 'var(--dsw-radius-md, 12px)',
            background: 'var(--dsw-alias-interactive-bg-hover)',
          },
        },
        (
          [
            ['left', t.badgeAlignLeft],
            ['center', t.badgeAlignCenter],
            ['right', t.badgeAlignRight],
          ] as const
        ).map(([align, label]) => {
          const selected = value === align;
          return h(
            'button',
            {
              key: align,
              type: 'button',
              role: 'radio',
              'aria-checked': selected,
              disabled: busy,
              onClick: () => onChange(align),
              style: {
                height: '28px',
                padding: '0 10px',
                border: 0,
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                fontSize: '13px',
                fontWeight: 500,
                cursor: busy ? 'default' : 'pointer',
                color: selected ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                background: selected ? 'var(--dsw-alias-bg-layer-1)' : 'transparent',
                boxShadow: selected ? 'var(--dsw-elevation-soft, 0 1px 2px rgb(0 0 0 / 8%))' : 'none',
              },
            },
            label,
          );
        }),
      );

    if (!config) {
      return h(
        'section',
        { 'data-pet-settings': 'loading', style: pageStyle },
        h('h2', { style: { margin: 0, fontSize: '18px', lineHeight: '28px' } }, t.title),
        h('p', { style: hintStyle }, saveState === 'failed' ? t.loadFailed : t.loading),
      );
    }

    const failed = Boolean(actionError) || /失败|退出|failed|exit/i.test(status);
    const shownStatus = actionError ?? status;
    return h(
      'section',
      { 'data-pet-settings': 'yes', 'data-pet-save-state': saveState, style: pageStyle },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' } },
        h('h2', { style: { margin: 0, fontSize: '18px', lineHeight: '28px' } }, t.title),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('span', { style: hintStyle }, t.enabled),
          toggle('enabled', t.enabled, config.enabled, (value) => void patchConfig({ enabled: value })),
        ),
      ),
      h('p', { style: hintStyle }, t.lead),
      h(
        'div',
        { style: stackStyle },
        h('h3', { style: groupTitleStyle }, t.status),
        h(
          'div',
          { style: cardStyle },
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.status),
              h('p', { key: 'detail', style: detailStyle, role: 'status' }, shownStatus),
            ],
            null,
            true,
          ),
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '0 0 12px' } },
            actionButton(t.show, 'show', true),
            actionButton(t.reset, 'reset'),
            actionButton(failed ? t.retry : t.restart, 'restart'),
            actionButton(t.card, 'card'),
          ),
        ),
      ),
      h(
        'div',
        { style: stackStyle },
        h('h3', { style: groupTitleStyle }, t.appearance),
        h(
          'div',
          { style: cardStyle },
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.petBubbleMode),
              h('p', { key: 'detail', style: detailStyle }, t.petBubbleModeHint),
            ],
            toggle(
              'petBubbleMode',
              t.petBubbleMode,
              config.petBubbleMode,
              (value) => void patchConfig({ petBubbleMode: value }),
            ),
            true,
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.petName),
              h('p', { key: 'detail', style: detailStyle }, t.petNameHint),
            ],
            h('input', {
              type: 'text',
              maxLength: 64,
              value: nameDraft,
              disabled: busy,
              placeholder: t.petNamePlaceholder,
              'aria-label': t.petName,
              'data-pet-name-input': 'yes',
              onFocus: () => {
                editingName.current = true;
              },
              onChange: (event: { target: { value: string } }) => setNameDraft(event.target.value),
              onKeyDown: (event: { key: string; currentTarget: { blur: () => void } }) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              },
              onBlur: commitName,
              style: fieldStyle,
            }),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.size),
              h('p', { key: 'detail', style: detailStyle }, t.sizeHint),
            ],
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: '0 0 auto' } },
              h('input', {
                type: 'number',
                min: PET_SIZE_MIN_PERCENT,
                max: PET_SIZE_MAX_PERCENT,
                step: 1,
                value: sizePercentDraft,
                disabled: busy,
                'aria-label': t.sizePercent,
                'data-pet-size-percent': 'yes',
                onFocus: () => {
                  editingSize.current = true;
                },
                onChange: (event: { target: { value: string } }) => setSizePercentDraft(event.target.value),
                onKeyDown: (event: { key: string; currentTarget: { blur: () => void } }) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                },
                onBlur: () => {
                  editingSize.current = false;
                  const parsed = parseSizePercentInput(sizePercentDraft);
                  if (parsed === null) {
                    const percent = sizePxToPercent(config.sizePx);
                    setSizePercentDraft(String(percent));
                    setSizeSliderPercent(percent);
                    setSaveState('failed');
                    return;
                  }
                  commitSizePercent(parsed);
                },
                style: { ...fieldStyle, maxWidth: '72px' },
              }),
              h('span', { style: hintStyle }, '%'),
            ),
          ),
          h(
            'div',
            { style: { display: 'grid', gap: '10px', padding: '0 0 12px' } },
            h('input', {
              type: 'range',
              min: PET_SIZE_MIN_PERCENT,
              max: PET_SIZE_MAX_PERCENT,
              step: 1,
              value: sizeSliderPercent,
              disabled: busy,
              'aria-label': t.size,
              'data-pet-size-slider': 'yes',
              onPointerDown: () => {
                editingSize.current = true;
              },
              onInput: (event: { target: { value: string } }) => {
                const percent = Number(event.target.value);
                setSizeSliderPercent(percent);
                setSizePercentDraft(String(percent));
              },
              onChange: (event: { target: { value: string } }) => {
                const percent = Number(event.target.value);
                setSizeSliderPercent(percent);
                setSizePercentDraft(String(percent));
                scheduleSizeCommit(percent);
              },
              onPointerUp: (event: { target: { value: string } }) => {
                scheduleSizeCommit(Number(event.target.value));
              },
            }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' } },
              segments(config.sizePx, (sizePx) => {
                const percent = sizePxToPercent(sizePx);
                setSizeSliderPercent(percent);
                setSizePercentDraft(String(percent));
                void patchConfig({ sizePx });
              }),
              h('span', { style: detailStyle }, `${config.sizePx}px`),
            ),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.badgeAlign),
              h('p', { key: 'detail', style: detailStyle }, t.badgeAlignHint),
            ],
            alignSegments(config.badgeAlign, (badgeAlign) => void patchConfig({ badgeAlign })),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.alwaysOnTop),
              h('p', { key: 'detail', style: detailStyle }, t.alwaysOnTopHint),
            ],
            toggle(
              'alwaysOnTop',
              t.alwaysOnTop,
              config.alwaysOnTop,
              (value) => void patchConfig({ alwaysOnTop: value }),
            ),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.hideOnFullscreen),
              h('p', { key: 'detail', style: detailStyle }, t.hideOnFullscreenHint),
            ],
            toggle(
              'hideOnFullscreen',
              t.hideOnFullscreen,
              config.hideOnFullscreen,
              (value) => void patchConfig({ hideOnFullscreen: value }),
            ),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.trayEnabled),
              h('p', { key: 'detail', style: detailStyle }, t.trayEnabledHint),
            ],
            toggle(
              'trayEnabled',
              t.trayEnabled,
              config.trayEnabled,
              (value) => void patchConfig({ trayEnabled: value }),
            ),
          ),
        ),
      ),
      h(
        'div',
        { style: stackStyle },
        h('h3', { style: groupTitleStyle }, t.interaction),
        h(
          'div',
          { style: cardStyle },
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.autoExpandCard),
              h('p', { key: 'detail', style: detailStyle }, t.autoExpandCardHint),
            ],
            toggle(
              'autoExpandCard',
              t.autoExpandCard,
              config.autoExpandCard,
              (value) => void patchConfig({ autoExpandCard: value }),
            ),
            true,
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.notificationsEnabled),
              h('p', { key: 'detail', style: detailStyle }, t.notificationsEnabledHint),
            ],
            toggle(
              'notificationsEnabled',
              t.notificationsEnabled,
              config.notificationsEnabled,
              (value) => void patchConfig({ notificationsEnabled: value }),
            ),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.clickSoundEnabled),
              h('p', { key: 'detail', style: detailStyle }, t.clickSoundEnabledHint),
            ],
            toggle(
              'clickSoundEnabled',
              t.clickSoundEnabled,
              config.clickSoundEnabled,
              (value) => void patchConfig({ clickSoundEnabled: value }),
            ),
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.automationSilent),
              h('p', { key: 'detail', style: detailStyle }, t.automationSilentHint),
            ],
            toggle(
              'automationSilent',
              t.automationSilent,
              config.automationSilent,
              (value) => void patchConfig({ automationSilent: value }),
            ),
          ),
        ),
      ),
      h(
        'div',
        { style: stackStyle },
        h('h3', { style: groupTitleStyle }, t.idle),
        h(
          'div',
          { style: cardStyle },
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.idleRandomAnimations),
              h('p', { key: 'detail', style: detailStyle }, t.idleRandomAnimationsHint),
            ],
            toggle(
              'idleRandomAnimations',
              t.idleRandomAnimations,
              config.idleRandomAnimations,
              (value) => void patchConfig({ idleRandomAnimations: value }),
            ),
            true,
          ),
          row(
            [
              h('div', { key: 'name', style: titleStyle }, t.idleInterval),
              h('p', { key: 'detail', style: detailStyle }, t.idleIntervalHint),
            ],
            h('input', {
              type: 'number',
              min: 8,
              max: 300,
              step: 1,
              value: intervalDraft,
              disabled: busy,
              'aria-label': t.idleInterval,
              'aria-invalid':
                !Number.isInteger(Number(intervalDraft)) || Number(intervalDraft) < 8 || Number(intervalDraft) > 300,
              onFocus: () => {
                editingInterval.current = true;
              },
              onChange: (event: { target: { value: string } }) => setIntervalDraft(event.target.value),
              onBlur: () => {
                editingInterval.current = false;
                const next = Number(intervalDraft);
                if (!Number.isInteger(next) || next < 8 || next > 300) {
                  setIntervalDraft(String(config.idleAnimationIntervalSec));
                  setSaveState('failed');
                  return;
                }
                if (next !== config.idleAnimationIntervalSec) void patchConfig({ idleAnimationIntervalSec: next });
              },
              style: fieldStyle,
            }),
          ),
        ),
      ),
      saveState === 'idle'
        ? null
        : h(
            'p',
            {
              style: {
                margin: 0,
                fontSize: '13px',
                lineHeight: '20px',
                color:
                  saveState === 'saved'
                    ? 'var(--dsw-alias-state-success-primary)'
                    : 'var(--dsw-alias-state-error-primary)',
              },
            },
            saveState === 'saved' ? t.saved : t.saveFailed,
          ),
    );
  };
}

window.__ModuleLoader__?.load({
  id: PACKAGE_ID,
  factory: (require) => ({
    inject: ['slots'],
    apply(ctx) {
      applyClient(ctx);
      const React = require('react');
      ctx.effect(() =>
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-tensuu-pet',
              label: () => STRINGS[detectLang()].title,
              order: 81,
            },
            PetSettings(React),
          ),
        ),
      );
    },
  }),
});
