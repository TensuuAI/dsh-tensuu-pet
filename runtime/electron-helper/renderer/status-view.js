/**
 * 桌宠状态视图模型：从宿主快照推导气泡文案、待处理会话红点与四类工作流角标。
 * 气泡红点与「待处理」角标共用 `workStatus.waitingCount`，按可见根会话计数。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/status-view
 */
(function attachStatusView(globalScope) {
  'use strict';

  const STATE_DEFAULT_TEXT = {
    thinking: '思考中…',
    working: '执行工具中…',
    result: '整理结果…',
    waiting: '等你确认',
    success: '任务完成',
    error: '运行出错',
  };

  const WORKFLOW_BADGE_ROWS = [
    { key: 'waitingCount', bucket: 'waiting', label: '待处理' },
    { key: 'completedUnreadCount', bucket: 'completed_unread', label: '已完成' },
    { key: 'errorUnreadCount', bucket: 'error_unread', label: '有异常' },
    { key: 'runningCount', bucket: 'running', label: '处理中' },
  ];

  function countOf(value) {
    return Math.max(0, Number(value) || 0);
  }

  /** 生成渲染层所需的全部状态决策；不读写 DOM。 */
  function statusViewOf(state) {
    const ws = state?.workStatus || {};
    const activeState = ws.state || null;
    const waitingCount = countOf(ws.waitingCount);
    const hasWaiting = waitingCount > 0;
    const flashing =
      Array.isArray(ws.roots) && ws.roots.some((item) => item.bucket === 'running' && item.state === 'error');
    const badges = [];
    let bucketTotal = 0;
    for (const row of WORKFLOW_BADGE_ROWS) {
      const count = countOf(ws[row.key]);
      bucketTotal += count;
      if (count <= 0) continue;
      badges.push({
        key: row.key,
        bucket: row.bucket,
        label: row.label,
        count,
        text: `${count} ${row.label}`,
        flashError: row.bucket === 'running' && flashing,
      });
    }
    const showBubble = hasWaiting || Boolean(activeState) || bucketTotal > 0;
    const text = hasWaiting
      ? ws.task || (waitingCount > 1 ? `${waitingCount} 个会话待处理` : '等你确认')
      : ws.task || STATE_DEFAULT_TEXT[activeState] || '';
    return {
      showBubble,
      badges,
      bubble: {
        waiting: hasWaiting || activeState === 'waiting',
        dotState: hasWaiting ? 'waiting' : activeState || 'waiting',
        text,
        badgeCount: waitingCount,
        badgeVisible: hasWaiting,
        attentionRing: hasWaiting,
      },
      menuPendingCount: waitingCount,
    };
  }

  if (typeof module === 'object' && module.exports) module.exports = { statusViewOf };
  if (globalScope) globalScope.TensuuStatusView = { statusViewOf };
})(typeof window === 'undefined' ? null : window);
