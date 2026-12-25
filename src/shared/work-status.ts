/**
 * 六档工作状态定义、根会话四类计数与默认状态文案。
 * @module @tensuuai/dsh-tensuu-pet/shared/work-status
 */

/** 工作状态六档（与 WORK_STATUS_ANIMATIONS 键集合一致）。 */
export const WORK_STATUS_STATES = ['thinking', 'working', 'result', 'waiting', 'success', 'error'] as const;

/** 工作状态枚举值。 */
export type WorkStatusState = (typeof WORK_STATUS_STATES)[number];

/** 展示优先级：等待用户拍板最高，其次出错、完成、工作中、思考、整理。 */
export const WORK_STATUS_PRIORITY: Readonly<Record<WorkStatusState, number>> = {
  waiting: 60,
  error: 50,
  success: 45,
  working: 40,
  thinking: 30,
  result: 25,
};

/** 每档工作状态的精简工作风默认提示文案。 */
export const DEFAULT_WORK_STATUS_TEXTS: Readonly<Record<WorkStatusState, string>> = {
  thinking: '正在思考下一步…',
  working: '正在执行任务…',
  result: '已完成一步，正在整理…',
  waiting: '有待确认事项，等你处理',
  success: '这一轮任务已完成',
  error: '执行遇到异常，请查看',
};

/** 根会话互斥展示桶：待处理 > 处理中 > 异常未读 > 已完成。 */
export const ROOT_BUCKETS = ['waiting', 'running', 'error_unread', 'completed_unread'] as const;

/** 根会话展示桶。 */
export type RootBucket = (typeof ROOT_BUCKETS)[number];

/** 桌宠卡片里的一条根会话摘要。 */
export interface RootSessionView {
  readonly sessionId: string;
  readonly sessionTitle: string | null;
  readonly bucket: RootBucket;
  readonly state: WorkStatusState | null;
  readonly task: string | null;
  readonly reactivated: boolean;
}

/** 暴露给桌面渲染端的工作状态快照。 */
export interface WorkStatusSnapshot {
  /** 当前展示主档位；null 表示所有根会话均为空闲。 */
  readonly state: WorkStatusState | null;
  /** 具体工具或 todo 进度描述；null 时由渲染端回落 DEFAULT_WORK_STATUS_TEXTS。 */
  readonly task: string | null;
  /** 对应根会话 ID；空闲时为 null。 */
  readonly sessionId: string | null;
  /** 对应根会话标题；未知或空闲时为 null。 */
  readonly sessionTitle: string | null;
  /** 最近一次状态变化时间戳（毫秒）。 */
  readonly updatedAtMs: number;
  /** 待处理根会话数（提问或审批）。 */
  readonly waitingCount: number;
  /** 处理中根会话数（含子代理、Team、Job、工作流与 4 秒宽限）。 */
  readonly runningCount: number;
  /** 异常未读根会话数。 */
  readonly errorUnreadCount: number;
  /** 已完成未读根会话数。 */
  readonly completedUnreadCount: number;
  /** 当前非空闲根会话列表，供卡片分组展示。 */
  readonly roots: readonly RootSessionView[];
}

/** 空闲快照，供状态中枢初始化。 */
export function emptyWorkStatusSnapshot(): WorkStatusSnapshot {
  return {
    state: null,
    task: null,
    sessionId: null,
    sessionTitle: null,
    updatedAtMs: 0,
    waitingCount: 0,
    runningCount: 0,
    errorUnreadCount: 0,
    completedUnreadCount: 0,
    roots: [],
  };
}
