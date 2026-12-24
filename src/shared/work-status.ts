/**
 * 六档工作状态定义、展示优先级与默认状态文案。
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

/** 暴露给桌面渲染端的工作状态快照。 */
export interface WorkStatusSnapshot {
  /** 当前展示主档位；null 表示所有会话均为空闲。 */
  readonly state: WorkStatusState | null;
  /** 具体工具或 todo 进度描述；null 时由渲染端回落 DEFAULT_WORK_STATUS_TEXTS。 */
  readonly task: string | null;
  /** 对应会话 ID；空闲时为 null。 */
  readonly sessionId: string | null;
  /** 对应会话标题；未知或空闲时为 null。 */
  readonly sessionTitle: string | null;
  /** 最近一次状态变化时间戳（毫秒）。 */
  readonly updatedAtMs: number;
}
