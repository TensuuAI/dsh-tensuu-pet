/**
 * 桌宠状态视图模型：从宿主快照推导气泡文案、待处理会话红点与四类工作流角标。
 * 存在桌面主窗口侧栏投影时（`state.sidebarAlignment` 非空），徽章计数与卡片分组消费同一份对齐结果；
 * 投影过期或未就绪时隐藏对齐计数，事件链仍提供动画与交互。没有投影段的旧宿主保持原口径。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/status-view
 */
(function attachStatusView(globalScope) {
  'use strict';

  const SIDEBAR_ALIGNMENT_STALE_MS = 24000;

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

  const ALIGNED_BADGE_ROWS = [
    { key: 'waitingCount', bucket: 'waiting', label: '待处理' },
    { key: 'runningCount', bucket: 'running', label: '处理中' },
    { key: 'completedUnreadCount', bucket: 'completed_unread', label: '未读' },
    { key: 'errorUnreadCount', bucket: 'error_unread', label: '有异常' },
  ];

  const EMPTY_COUNTS = { waiting: 0, running: 0, errorUnread: 0, completedUnread: 0 };

  function countOf(value) {
    return Math.max(0, Number(value) || 0);
  }

  function bubbleLabelOf(config) {
    const name = typeof config?.petName === 'string' ? config.petName.trim() : '';
    return name || '大肥鱼';
  }

  /**
   * 解析当前侧栏投影：没有投影段返回 null（旧宿主/旧版模式）；
   * 有投影段但过期或不可用返回空会话与零计数（隐藏对齐计数）。
   */
  function sidebarViewOf(state) {
    const raw = state?.sidebarAlignment;
    if (raw === null || raw === undefined) return null;
    const nowMs = Number.isFinite(state?.nowMs) ? state.nowMs : Date.now();
    const fresh =
      raw.ready === true && Number.isFinite(raw.receivedAtMs) && nowMs - raw.receivedAtMs <= SIDEBAR_ALIGNMENT_STALE_MS;
    if (!fresh) return { fresh: false, sessions: [], counts: EMPTY_COUNTS };
    const counts = raw.counts || {};
    return {
      fresh: true,
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      counts: {
        waiting: countOf(counts.waiting),
        running: countOf(counts.running),
        errorUnread: countOf(counts.errorUnread),
        completedUnread: countOf(counts.completedUnread),
      },
    };
  }

  /**
   * 当前对齐快照距离过期还有多少毫秒；未就绪、无快照或已过期返回 null。
   * 渲染层据此安排一次性定时器，在长轮询静默时也能按时隐藏对齐计数。
   */
  function alignmentExpiryDelayOf(snapshot, nowMs) {
    if (!snapshot || snapshot.ready !== true || !Number.isFinite(snapshot.receivedAtMs)) return null;
    const due = snapshot.receivedAtMs + SIDEBAR_ALIGNMENT_STALE_MS - nowMs;
    return due > 0 ? due : null;
  }

  /**
   * 卡片与角标共用的工作状态：对齐模式下以投影覆盖四类计数与根会话分组，动画档位保持事件链。
   */
  function effectiveWorkStatus(state) {
    const ws = state?.workStatus || {};
    const aligned = sidebarViewOf(state);
    if (aligned === null) return ws;
    const roots = aligned.sessions.map((item) => ({
      sessionId: item.sessionId,
      sessionTitle: item.title || null,
      bucket: item.bucket,
      state: null,
      task: null,
      reactivated: false,
    }));
    return {
      ...ws,
      waitingCount: aligned.counts.waiting,
      runningCount: aligned.counts.running,
      errorUnreadCount: aligned.counts.errorUnread,
      completedUnreadCount: aligned.counts.completedUnread,
      roots,
      aligned: true,
    };
  }

  /** 生成渲染层所需的全部状态决策；不读写 DOM。 */
  function statusViewOf(state) {
    const ws = effectiveWorkStatus(state);
    const aligned = sidebarViewOf(state) !== null;
    const activeState = ws.state || null;
    const waitingCount = countOf(ws.waitingCount);
    const hasWaiting = waitingCount > 0;
    const flashing =
      !aligned &&
      Array.isArray(ws.roots) &&
      ws.roots.some((item) => item.bucket === 'running' && item.state === 'error');
    const rows = aligned ? ALIGNED_BADGE_ROWS : WORKFLOW_BADGE_ROWS;
    const badges = [];
    let bucketTotal = 0;
    for (const row of rows) {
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
    const idle = !hasWaiting && !activeState && bucketTotal === 0;
    const bubbleMode = state?.config?.petBubbleMode === true;
    // 气泡模式没有鱼体入口，空闲时以宠物名标签保留点击/右键入口；普通模式空闲仍不显示气泡。
    const showBubble = !idle || bubbleMode;
    const activeText = hasWaiting
      ? ws.task || (waitingCount > 1 ? `${waitingCount} 个会话待处理` : '等你确认')
      : ws.task || STATE_DEFAULT_TEXT[activeState] || '';
    const text = idle && bubbleMode ? bubbleLabelOf(state?.config) : activeText;
    return {
      showBubble,
      badges,
      bubble: {
        waiting: hasWaiting || activeState === 'waiting',
        dotState: idle ? (bubbleMode ? 'idle' : 'waiting') : hasWaiting ? 'waiting' : activeState || 'waiting',
        text,
        badgeCount: waitingCount,
        badgeVisible: hasWaiting,
        attentionRing: hasWaiting,
      },
      menuPendingCount: countOf(state?.workStatus?.waitingCount),
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { statusViewOf, effectiveWorkStatus, alignmentExpiryDelayOf, SIDEBAR_ALIGNMENT_STALE_MS };
  }
  if (globalScope) {
    globalScope.TensuuStatusView = {
      statusViewOf,
      effectiveWorkStatus,
      alignmentExpiryDelayOf,
      SIDEBAR_ALIGNMENT_STALE_MS,
    };
  }
})(typeof window === 'undefined' ? null : window);
