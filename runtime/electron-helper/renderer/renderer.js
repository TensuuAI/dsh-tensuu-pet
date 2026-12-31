/**
 * 天枢工作桌宠渲染层主控制器：长轮询 `StateHub` 快照、WebM 动画循环、气泡/徽标、卡片展开、拖拽、原生通知与点击穿透上报。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/main
 */
(function startPetRenderer() {
  'use strict';

  const bridge = window.tensuuPet;
  if (!bridge) return;
  const API = bridge.apiBase;
  let petHidden = false;

  const workCardEl = document.getElementById('work-card');
  const bubbleWrapEl = document.getElementById('bubble-wrap');
  const statusBubbleEl = document.getElementById('status-bubble');
  const bubbleDotEl = document.getElementById('bubble-dot');
  const bubbleTextEl = document.getElementById('bubble-text');
  const bubbleBadgeEl = document.getElementById('bubble-badge');
  const petStageEl = document.getElementById('pet-stage');
  const petVideoEl = document.getElementById('pet-video');
  const attentionRingEl = document.getElementById('attention-ring');
  const petCornerBadgeEl = document.getElementById('pet-corner-badge');
  const workflowBadgesEl = document.getElementById('workflow-badges');
  const contextMenuEl = document.getElementById('context-menu');

  // 逐帧读取视频像素要求媒体源不污染 canvas；dsh-pet 协议允许匿名跨域加载。
  petVideoEl.crossOrigin = 'anonymous';

  const picker = new window.TensuuAnimationPicker();
  const clickAudio = new Audio(`${API}/assets/sound/click-duck.wav`);
  clickAudio.preload = 'auto';

  let state = {
    counter: 0,
    counters: {
      config: -1,
      workStatus: -1,
      pendingQueue: -1,
      sidebarAlignment: -1,
      notify: -1,
    },
    nowMs: 0,
    sidebarAlignment: null,
    config: {
      enabled: true,
      petBubbleMode: false,
      petName: '',
      sizePx: 340,
      badgeAlign: 'right',
      autoExpandCard: false,
      notificationsEnabled: true,
      clickSoundEnabled: true,
      idleRandomAnimations: true,
      idleAnimationIntervalSec: 18,
      alwaysOnTop: true,
      hideOnFullscreen: true,
      automationSilent: false,
    },
    workStatus: {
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
    },
    pendingQueue: [],
  };

  let cardOpen = false;
  let menuOpen = false;
  let dragging = false;
  // 气泡模式只隐藏鱼视觉与命中区域：该模式下视频始终不启动，鱼拖动在切换时终止。
  let petBubbleMode = false;
  let bubbleDragging = false;
  let bubbleClickSuppressed = false;
  let dragMoved = false;
  let dragStartScreenX = 0;
  let dragStartScreenY = 0;
  let currentAnimation = '';
  let oneShotAnimation = false;
  let idleRandomTimer = null;
  let seenNotifyCounter = -1;
  let seenInteractionIds = new Set();

  function sizeClassOf(sizePx) {
    const px = Number(sizePx) || 340;
    if (px <= 280) return 'size-small';
    if (px >= 400) return 'size-large';
    return 'size-medium';
  }

  function playAnimation(name, oneShot = false) {
    if (petBubbleMode) return;
    if (!name) return;
    if (name === picker.forDrag()) void fetchDragFootIndex(name);
    oneShotAnimation = oneShot;
    const sameLoop = currentAnimation === name && !oneShot;
    if (sameLoop) {
      if (!petVideoEl.paused && !petVideoEl.ended) return;
    } else {
      currentAnimation = name;
      petVideoEl.loop = !oneShot;
      stopDragFootTracking();
      petVideoEl.src = `${API}/assets/webm/${encodeURIComponent(name)}.webm`;
    }
    petVideoEl.play().catch(() => {
      /* 忽略自动播放竞争 */
    });
  }

  /** 拖拽素材悬停段脚底相对待机大约上移 32 源像素（640 源宽）；这一差值用作默认脚底基线的抬升量。 */
  const FOOT_LIFT_SOURCE_PX = 32;
  const FOOT_LIFT_SOURCE_WIDTH_PX = 640;
  /** 待机素材在 640×360 源画布上 alpha>=128 的鞋底最底行，拖拽帧按此行对齐。 */
  const FOOT_BASELINE_SOURCE_ROW = 329;
  const FOOT_BASELINE_SOURCE_HEIGHT_PX = 360;
  const FOOT_ALPHA_THRESHOLD = 128;

  const dragFootIndexCache = window.TensuuDragFootIndex.createDragFootIndexCache({
    apiBase: API,
    fetchImpl: (url, init) => fetch(url, init),
    getIndexedAssets: () => {
      const names = [picker.forDrag()];
      const idleName = picker.core && picker.core.idle;
      if (idleName) names.push(idleName);
      return names;
    },
  });

  function fetchDragFootIndex(assetName) {
    return dragFootIndexCache.fetchIndex(assetName);
  }

  function lookupDragFootRow(assetName, mediaTime) {
    return dragFootIndexCache.lookup(assetName, mediaTime);
  }

  function prefetchDragFootIndex() {
    dragFootIndexCache.prefetch();
  }

  let footCanvas = null;
  let footCanvasContext = null;
  let dragFootRow = null;
  let dragFootCallbackId = null;
  let dragFootUnavailable = false;

  /** 驻留与单次让位的决策集中在动画状态机；此处只做接线、DOM 与视频播放。 */
  const animationState = window.TensuuAnimationStateMachine.createAnimationStateMachine({
    dwellMs: window.TensuuAnimationStateMachine.ANIMATION_DWELL_MS,
    onDwellAdvance: (visual) => {
      if (!dragging) applyAnimationVisual(visual);
    },
  });

  function applyAnimationVisual(visual) {
    if (petHidden) return;
    if (petBubbleMode) return;
    if (dragging) {
      playAnimation(picker.forDrag(), false);
      syncDragAlign();
      return;
    }
    syncDragAlign();
    if (!visual || visual.mode === 'oneshot') return;
    playAnimation(picker.forWorkState(visual.workState), false);
  }

  function currentSizePx() {
    const cfg = state.config || {};
    return Math.min(640, Math.max(180, Number(cfg.sizePx) || 340));
  }

  /** 把悬空素材的脚底抬升量按当前显示宽度换算为 CSS 像素。 */
  function footLiftPxFor(sizePx) {
    return Math.round((FOOT_LIFT_SOURCE_PX * sizePx) / FOOT_LIFT_SOURCE_WIDTH_PX);
  }

  function dragFootTrackingActive() {
    return dragging && dragMoved && !dragFootUnavailable;
  }

  function applyDragFootOffset(sourceRow) {
    if (sourceRow === null || !dragFootTrackingActive()) {
      petVideoEl.classList.remove('is-drag-aligned');
      petVideoEl.style.removeProperty('--drag-align-y');
      return;
    }
    const videoWidth = petVideoEl.videoWidth || FOOT_LIFT_SOURCE_WIDTH_PX;
    const videoHeight = petVideoEl.videoHeight || FOOT_BASELINE_SOURCE_HEIGHT_PX;
    const baselineRow = (FOOT_BASELINE_SOURCE_ROW * videoHeight) / FOOT_BASELINE_SOURCE_HEIGHT_PX;
    const offsetPx = ((baselineRow - sourceRow) * currentSizePx()) / videoWidth;
    petVideoEl.style.setProperty('--drag-align-y', `${offsetPx.toFixed(3)}px`);
    petVideoEl.classList.add('is-drag-aligned');
  }

  function stopDragFootTracking() {
    if (dragFootCallbackId !== null) {
      petVideoEl.cancelVideoFrameCallback(dragFootCallbackId);
      dragFootCallbackId = null;
    }
    dragFootRow = null;
    applyDragFootOffset(null);
  }

  function measureDragFootRow() {
    const videoWidth = petVideoEl.videoWidth;
    const videoHeight = petVideoEl.videoHeight;
    if (!videoWidth || !videoHeight) return null;
    if (!footCanvas) {
      footCanvas = document.createElement('canvas');
      footCanvasContext = footCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!footCanvasContext) return null;
    if (footCanvas.width !== videoWidth || footCanvas.height !== videoHeight) {
      footCanvas.width = videoWidth;
      footCanvas.height = videoHeight;
    }
    footCanvasContext.clearRect(0, 0, videoWidth, videoHeight);
    footCanvasContext.drawImage(petVideoEl, 0, 0, videoWidth, videoHeight);
    const pixels = footCanvasContext.getImageData(0, 0, videoWidth, videoHeight).data;
    for (let y = videoHeight - 1; y >= 0; y -= 1) {
      const rowStart = y * videoWidth * 4;
      for (let x = 0; x < videoWidth; x += 1) {
        if (pixels[rowStart + x * 4 + 3] >= FOOT_ALPHA_THRESHOLD) return y;
      }
    }
    return null;
  }

  function armDragFootTracking() {
    if (!dragFootTrackingActive() || dragFootCallbackId !== null) return;
    if (typeof petVideoEl.requestVideoFrameCallback !== 'function') {
      dragFootUnavailable = true;
      return;
    }
    dragFootCallbackId = petVideoEl.requestVideoFrameCallback(onDragFootFrame);
  }

  function onDragFootFrame(_now, metadata) {
    dragFootCallbackId = null;
    if (!dragFootTrackingActive()) {
      dragFootRow = null;
      applyDragFootOffset(null);
      return;
    }
    if (!dragFootUnavailable) {
      const assetName = currentAnimation || picker.forDrag();
      const mediaTime = metadata && Number.isFinite(metadata.mediaTime) ? metadata.mediaTime : petVideoEl.currentTime;
      let row = lookupDragFootRow(assetName, mediaTime);
      if (row === null) {
        void fetchDragFootIndex(assetName);
        try {
          row = measureDragFootRow();
        } catch {
          dragFootUnavailable = true;
          row = null;
        }
      }
      dragFootRow = row;
    }
    applyDragFootOffset(dragFootRow);
    armDragFootTracking();
  }

  function syncDragAlign() {
    if (!dragFootTrackingActive()) {
      if (dragFootCallbackId !== null || dragFootRow !== null || petVideoEl.classList.contains('is-drag-aligned')) {
        stopDragFootTracking();
      }
      return;
    }
    applyDragFootOffset(dragFootRow);
    armDragFootTracking();
  }

  function syncAnimation() {
    if (petBubbleMode) {
      if (!petVideoEl.paused) petVideoEl.pause();
      if (petVideoEl.hasAttribute('src')) {
        petVideoEl.removeAttribute('src');
        currentAnimation = '';
        petVideoEl.load();
      }
      return;
    }
    if (dragging) {
      playAnimation(picker.forDrag(), false);
      syncDragAlign();
      return;
    }
    syncDragAlign();
    if (!petHidden) {
      applyAnimationVisual(animationState.requestWorkState(state.workStatus?.state || null));
    }
  }

  petVideoEl.addEventListener('ended', () => {
    if (petHidden) {
      petVideoEl.pause();
      return;
    }
    if (!oneShotAnimation) {
      // 循环视频偶发 ended 时立刻续播，避免工作状态卡在最后一帧。
      if (petVideoEl.loop) {
        petVideoEl.play().catch(() => {
          /* 忽略自动播放竞争 */
        });
      }
      return;
    }
    animationState.endOneShot();
    syncAnimation();
  });

  petVideoEl.addEventListener('error', () => {
    currentAnimation = '';
    animationState.handleVideoInvalid();
    syncAnimation();
  });

  petVideoEl.addEventListener('loadeddata', () => {
    positionWorkflowBadges();
  });

  function stopIdleRandom() {
    if (idleRandomTimer) {
      clearInterval(idleRandomTimer);
      idleRandomTimer = null;
    }
  }

  function scheduleIdleRandom() {
    stopIdleRandom();
    if (petHidden || petBubbleMode) return;
    idleRandomTimer = setInterval(
      () => {
        if (petHidden || !state.config?.idleRandomAnimations || petBubbleMode) return;
        if (dragging || cardOpen || state.workStatus?.state || state.pendingQueue.length > 0) return;
        if (animationState.isOneShotActive()) return;
        animationState.startOneShot('idle');
        playAnimation(picker.pickRandomIdle(), true);
      },
      Math.max(8, Number(state.config?.idleAnimationIntervalSec) || 18) * 1000,
    );
  }

  function applyHiddenState(hidden) {
    if (petHidden === hidden) return;
    petHidden = hidden;
    if (hidden) {
      stopIdleRandom();
      stopAlignmentExpiryTimer();
      if (animationState.isOneShotActive()) animationState.cancelOneShot();
      if (!petVideoEl.paused) petVideoEl.pause();
      return;
    }
    renderAll();
    scheduleIdleRandom();
    scheduleAlignmentExpiry();
  }

  function reportInteractiveRects() {
    const rects = [];
    const collect = (node) => {
      if (!node || node.classList.contains('hidden')) return;
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.push({
          x: Math.floor(r.left),
          y: Math.floor(r.top),
          width: Math.ceil(r.width),
          height: Math.ceil(r.height),
        });
      }
    };
    collect(petStageEl);
    if (workflowBadgesEl && !workflowBadgesEl.classList.contains('hidden')) collect(workflowBadgesEl);
    if (!bubbleWrapEl.classList.contains('hidden')) collect(statusBubbleEl);
    if (cardOpen) collect(workCardEl);
    if (menuOpen) collect(contextMenuEl);
    // 面板打开时整窗接收点击，才能感知点外部并收起（穿透时渲染层收不到事件）。
    if (cardOpen || menuOpen) {
      rects.push({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    }
    bridge.setInteractiveRects(rects, dragging || bubbleDragging);
  }

  async function apiJson(path, method = 'GET', payload) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: payload !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      cache: 'no-store',
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, data: json };
  }

  function closeCard() {
    cardOpen = false;
    renderAll();
  }

  function focusSession(sessionId) {
    void apiJson('/focus-session', 'POST', { sessionId });
    if (cardOpen) closeCard();
  }

  const cardView = new window.TensuuWorkCardView(workCardEl, {
    onClose: closeCard,
    onRerender: () => renderAll(),
    onRequestKeyboardFocus: () => bridge.requestKeyboardFocus(),
    onHoldTimeout: (interactionId) => {
      void apiJson(`/interactions/${encodeURIComponent(interactionId)}/hold`, 'POST');
    },
    onFocusSession: focusSession,
    onRevealHost: () => {
      void apiJson('/reveal', 'POST');
    },
    onSubmitAnswer: async (interactionId, answerPayload) => {
      const res = await apiJson(`/interactions/${encodeURIComponent(interactionId)}/answer`, 'POST', answerPayload);
      if (res.ok) return { ok: true };
      return { ok: false, message: res.data?.error?.message || `提交失败 (${res.status})` };
    },
    onSubmitApproval: async (interactionId, decision) => {
      const res = await apiJson(`/interactions/${encodeURIComponent(interactionId)}/approve`, 'POST', { decision });
      if (res.ok) return { ok: true };
      return { ok: false, message: res.data?.error?.message || `审批失败 (${res.status})` };
    },
  });

  function renderConfigVisuals() {
    const sizePx = currentSizePx();
    const scale = sizePx / 340;
    document.documentElement.style.setProperty('--foot-lift-y', `${footLiftPxFor(sizePx)}px`);
    petStageEl.classList.remove('size-small', 'size-medium', 'size-large');
    petStageEl.classList.add(sizeClassOf(sizePx));
    petStageEl.style.setProperty('--video-width', `${sizePx}px`);
    petStageEl.style.width = `${Math.round(142 * scale)}px`;
    petStageEl.style.height = `${Math.round(148 * scale)}px`;
    petBubbleMode = state.config?.petBubbleMode === true;
    petStageEl.classList.toggle('bubble-mode', petBubbleMode);
    petVideoEl.classList.toggle('hidden', petBubbleMode);
    petStageEl.style.pointerEvents = petBubbleMode ? 'none' : '';
    petStageEl.tabIndex = petBubbleMode ? -1 : 0;
    if (petBubbleMode) {
      petStageEl.removeAttribute('aria-label');
      petStageEl.style.marginBottom = '0px';
      petStageEl.style.marginRight = '0px';
    } else {
      petStageEl.setAttribute('aria-label', '天枢工作桌宠');
      petStageEl.style.removeProperty('margin-bottom');
      petStageEl.style.removeProperty('margin-right');
    }
    if (petBubbleMode) {
      // 鱼在拖动中被切到气泡模式：终止这次鱼拖动，后续 pointerup 不再触发点击反馈或视频。
      if (dragging) {
        dragging = false;
        dragMoved = false;
      }
      stopIdleRandom();
      if (animationState.isOneShotActive()) animationState.cancelOneShot();
      stopDragFootTracking();
    }
    syncDragAlign();
  }

  function renderWorkflowBadges(rows) {
    if (!workflowBadgesEl) return;
    workflowBadgesEl.innerHTML = '';
    if (cardOpen) {
      workflowBadgesEl.classList.add('hidden');
      return;
    }
    for (const row of rows) {
      const item = document.createElement('div');
      item.className = `workflow-badge-row ${row.bucket}${row.flashError ? ' flash-error' : ''}`;
      item.textContent = row.text;
      workflowBadgesEl.appendChild(item);
    }
    workflowBadgesEl.classList.toggle('hidden', rows.length === 0);
    positionWorkflowBadges();
  }

  function badgeAlignOf() {
    const value = state.config?.badgeAlign;
    return value === 'left' || value === 'center' || value === 'right' ? value : 'right';
  }

  /** 动画画布与工作卡片同一水平框：宽 400，右缘对齐窗口右内边距。居右仍贴这条右缘。 */
  function animationCanvasRect() {
    const card = workCardEl.getBoundingClientRect();
    if (card.width > 0) return card;
    const width = Math.min(400, Math.max(0, window.innerWidth - 38));
    const right = window.innerWidth - 24;
    return { left: right - width, right, width, top: 0, bottom: 0, height: 0 };
  }

  function alignedStackLeft(width, align, axis, rightEdge) {
    if (align === 'center') return axis - width / 2;
    if (align === 'left') return axis - (rightEdge - axis);
    return rightEdge - width;
  }

  function clampStackLeft(left, width) {
    return Math.max(8, Math.min(left, window.innerWidth - width - 8));
  }

  /** 气泡默认贴右；居中和居左与角标共用人物中线。居右不改当前落点。 */
  function positionStatusBubble() {
    if (!bubbleWrapEl) return;
    bubbleWrapEl.style.transform = '';
    if (bubbleWrapEl.classList.contains('hidden')) return;
    const bubble = statusBubbleEl.getBoundingClientRect();
    const petBox = petVideoEl.getBoundingClientRect();
    if (!(bubble.width > 0) || !(petBox.width > 0)) return;
    const align = badgeAlignOf();
    if (align === 'right') return;
    const canvas = animationCanvasRect();
    const axis = petBox.left + petBox.width / 2;
    const left = clampStackLeft(alignedStackLeft(bubble.width, align, axis, canvas.right), bubble.width);
    bubbleWrapEl.style.transform = `translateX(${Math.round(left - bubble.left)}px)`;
  }

  /** 居右保持画布右缘；居中对齐人物中线；居左把居右位置沿人物中线镜像。 */
  function positionWorkflowBadges() {
    // 隐藏期间跳过布局读取；恢复显示时 renderAll 会按最新状态重新定位。
    if (petHidden) return;
    positionStatusBubble();
    if (!workflowBadgesEl || workflowBadgesEl.classList.contains('hidden')) return;
    const badges = workflowBadgesEl.getBoundingClientRect();
    if (!(badges.width > 0) || !(badges.height > 0)) return;
    workflowBadgesEl.classList.remove('align-left', 'align-center', 'align-right');
    const align = badgeAlignOf();
    workflowBadgesEl.classList.add(`align-${align}`);
    const canvas = animationCanvasRect();
    const gap = 9;
    const bubbleRect = statusBubbleEl.getBoundingClientRect();
    const bubbleVisible = !bubbleWrapEl.classList.contains('hidden') && bubbleRect.width > 0 && bubbleRect.height > 0;
    if (petBubbleMode) {
      // 气泡模式没有鱼身中线：角标一律贴画布右缘，紧贴气泡上方。
      const left = clampStackLeft(canvas.right - badges.width, badges.width);
      const top = Math.max(8, (bubbleVisible ? bubbleRect.top : 8 + gap + badges.height) - gap - badges.height);
      workflowBadgesEl.style.left = `${Math.round(left)}px`;
      workflowBadgesEl.style.top = `${Math.round(top)}px`;
      return;
    }
    const petBox = petVideoEl.getBoundingClientRect();
    if (!(petBox.width > 0)) return;
    const axis = petBox.left + petBox.width / 2;
    const rightEdge = canvas.right;
    let left = alignedStackLeft(badges.width, align, axis, rightEdge);
    const bubbleTop = bubbleVisible ? bubbleRect.top : petBox.top;
    const clearTop = Math.min(bubbleTop, petBox.top);
    let top = clearTop - gap - badges.height;
    left = clampStackLeft(left, badges.width);
    top = Math.max(8, top);
    workflowBadgesEl.style.left = `${Math.round(left)}px`;
    workflowBadgesEl.style.top = `${Math.round(top)}px`;
  }

  function renderBubbleAndBadges() {
    const view = window.TensuuStatusView.statusViewOf(state);

    renderWorkflowBadges(view.badges);

    if (!view.showBubble) {
      bubbleWrapEl.classList.add('hidden');
      bubbleWrapEl.style.transform = '';
      attentionRingEl.classList.add('hidden');
      petCornerBadgeEl.classList.add('hidden');
      return;
    }

    bubbleWrapEl.classList.remove('hidden');
    statusBubbleEl.classList.toggle('waiting', view.bubble.waiting);
    bubbleDotEl.className = `bubble-dot ${view.bubble.dotState}`;
    bubbleTextEl.textContent = view.bubble.text;
    bubbleBadgeEl.textContent = String(view.bubble.badgeCount);
    bubbleBadgeEl.classList.toggle('hidden', !view.bubble.badgeVisible);
    attentionRingEl.classList.toggle('hidden', !view.bubble.attentionRing);
    petCornerBadgeEl.classList.add('hidden');
    positionWorkflowBadges();
  }

  let alignmentExpiryTimer = null;

  function stopAlignmentExpiryTimer() {
    if (alignmentExpiryTimer) {
      clearTimeout(alignmentExpiryTimer);
      alignmentExpiryTimer = null;
    }
  }

  /** 在静默长轮询之外为对齐快照安排一次性过期渲染，保证到期后隐藏计数。 */
  function scheduleAlignmentExpiry() {
    stopAlignmentExpiryTimer();
    if (petHidden) return;
    const delay = window.TensuuStatusView.alignmentExpiryDelayOf(state.sidebarAlignment, Date.now());
    if (delay === null) return;
    alignmentExpiryTimer = setTimeout(() => {
      alignmentExpiryTimer = null;
      renderAll();
    }, delay + 25);
  }

  function sidebarViewIdentityOf(stateValue) {
    const raw = stateValue?.sidebarAlignment;
    if (!raw || raw.ready !== true) return null;
    const fresh = window.TensuuStatusView.alignmentExpiryDelayOf(raw, stateValue.nowMs) !== null;
    return JSON.stringify([raw.sessions ?? [], raw.counts ?? null, fresh]);
  }

  function renderAll() {
    if (petHidden) return;
    state.nowMs = Date.now();
    renderConfigVisuals();
    renderBubbleAndBadges();
    if (cardOpen) {
      workCardEl.classList.remove('hidden');
      cardView.render({
        ...state,
        workStatus: window.TensuuStatusView.effectiveWorkStatus(state),
      });
    } else {
      workCardEl.classList.add('hidden');
    }
    syncAnimation();
    requestAnimationFrame(() => {
      positionWorkflowBadges();
      reportInteractiveRects();
    });
  }

  function sectionCounterOf(section, fallback) {
    return typeof section?.counter === 'number' ? section.counter : fallback;
  }

  function handleIncomingSnapshot(snapshot, isInitial = false) {
    const sections = snapshot?.sections || {};
    const prev = state;
    const prevCounters = prev.counters;
    const snapshotCounter = typeof snapshot?.counter === 'number' ? snapshot.counter : prev.counter;
    const sectionCounters = {
      config: sectionCounterOf(sections.config, prevCounters.config),
      workStatus: sectionCounterOf(sections.workStatus, prevCounters.workStatus),
      pendingQueue: sectionCounterOf(sections.pendingQueue, prevCounters.pendingQueue),
      sidebarAlignment: sectionCounterOf(sections.sidebarAlignment, prevCounters.sidebarAlignment),
      notify: sectionCounterOf(sections.notify, prevCounters.notify),
    };
    const sectionReset = Object.keys(sectionCounters).some(
      (key) => prevCounters[key] >= 0 && sectionCounters[key] < prevCounters[key],
    );
    const reset = isInitial || (prev.counter > 0 && snapshotCounter < prev.counter) || sectionReset;
    const configChanged = reset || sectionCounters.config !== prevCounters.config;
    const workStatusChanged = reset || sectionCounters.workStatus !== prevCounters.workStatus;
    const pendingQueueChanged = reset || sectionCounters.pendingQueue !== prevCounters.pendingQueue;
    const sidebarChanged = reset || sectionCounters.sidebarAlignment !== prevCounters.sidebarAlignment;

    const nextConfig = configChanged && sections.config?.data ? sections.config.data : prev.config;
    const nextWorkStatus = workStatusChanged && sections.workStatus?.data ? sections.workStatus.data : prev.workStatus;
    const nextItems =
      pendingQueueChanged && Array.isArray(sections.pendingQueue?.data)
        ? sections.pendingQueue.data
        : prev.pendingQueue;
    const nextSidebar = sidebarChanged
      ? Object.prototype.hasOwnProperty.call(sections.sidebarAlignment ?? {}, 'data')
        ? sections.sidebarAlignment.data
        : null
      : prev.sidebarAlignment;

    let hasNewInteraction = false;
    let newestInteraction = null;
    if (pendingQueueChanged) {
      const prevIds = seenInteractionIds;
      const nextIds = new Set(nextItems.map((i) => i.id));
      if (!isInitial && !reset) {
        newestInteraction = nextItems.find((i) => !prevIds.has(i.id)) || null;
        hasNewInteraction = newestInteraction !== null;
      }
      seenInteractionIds = nextIds;
    }

    const prevInterval = prev.config?.idleAnimationIntervalSec;
    state = {
      counter: snapshotCounter,
      nowMs: Date.now(),
      counters: sectionCounters,
      sidebarAlignment: nextSidebar,
      config: nextConfig,
      workStatus: nextWorkStatus,
      pendingQueue: nextItems,
    };

    if (configChanged) {
      bridge.applyHostConfig(state.config);
      const nextBubbleMode = state.config?.petBubbleMode === true;
      if (nextBubbleMode !== petBubbleMode) {
        petBubbleMode = nextBubbleMode;
        // 进入气泡模式停用随机动画计时器；退出后恢复调度。
        if (petBubbleMode) {
          stopIdleRandom();
          if (animationState.isOneShotActive()) animationState.cancelOneShot();
        } else {
          scheduleIdleRandom();
        }
      }
      if (prevInterval !== state.config?.idleAnimationIntervalSec) scheduleIdleRandom();
    }

    if (pendingQueueChanged) {
      if (hasNewInteraction && state.config?.autoExpandCard && newestInteraction) {
        cardView.selectInteraction(newestInteraction.id);
        cardOpen = true;
      }
      cardView.syncPendingQueue(state.pendingQueue);
    }
    const sidebarIdentityChanged = sidebarViewIdentityOf(state) !== sidebarViewIdentityOf(prev);
    if (sidebarChanged) scheduleAlignmentExpiry();

    const notifyLeaf = sections.notify;
    if (notifyLeaf && typeof notifyLeaf.counter === 'number') {
      if (reset) {
        seenNotifyCounter = notifyLeaf.counter;
      } else if (notifyLeaf.counter > seenNotifyCounter) {
        seenNotifyCounter = notifyLeaf.counter;
        if (notifyLeaf.data && state.config?.notificationsEnabled !== false) {
          bridge.showNativeNotification(notifyLeaf.data);
        }
      }
    }

    if (reset || configChanged || workStatusChanged || pendingQueueChanged || sidebarIdentityChanged) {
      if (petHidden) {
        // 隐藏期间跳过布局与全量渲染：仅轻量更新气泡/角标文本；状态、待办、通知与过期计时已在上方同步。
        renderBubbleAndBadges();
        return;
      }
      renderAll();
    }
  }

  // ===== 右键快捷菜单 =====
  function closeMenu() {
    if (!menuOpen) return;
    menuOpen = false;
    contextMenuEl.classList.add('hidden');
    reportInteractiveRects();
  }

  function openMenu(clientX, clientY) {
    const cfg = state.config || {};
    contextMenuEl.innerHTML = '';
    const addItem = (label, right, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-item';
      const leftSpan = document.createElement('span');
      leftSpan.textContent = label;
      const rightSpan = document.createElement('span');
      rightSpan.textContent = right || '';
      btn.appendChild(leftSpan);
      btn.appendChild(rightSpan);
      btn.addEventListener('click', () => {
        closeMenu();
        onClick();
      });
      contextMenuEl.appendChild(btn);
    };
    const addSep = () => {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      contextMenuEl.appendChild(sep);
    };

    const menuPendingCount = window.TensuuStatusView.statusViewOf(state).menuPendingCount;
    addItem(cardOpen ? '收起工作卡片' : '展开工作卡片', menuPendingCount > 0 ? String(menuPendingCount) : '', () => {
      cardOpen = !cardOpen;
      renderAll();
    });
    addItem('唤起 DSH 主窗口', '↗', () => void apiJson('/reveal', 'POST'));
    addSep();
    const curSize = Number(cfg.sizePx) || 340;
    const sizeLabel = curSize <= 280 ? '小' : curSize >= 400 ? '大' : '中';
    addItem('尺寸：小 / 中 / 大', sizeLabel, () => {
      const next = curSize <= 280 ? 340 : curSize >= 400 ? 260 : 440;
      void apiJson('/config', 'PUT', { sizePx: next });
    });
    addItem('气泡模式', cfg.petBubbleMode ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { petBubbleMode: !cfg.petBubbleMode });
    });
    addItem('提问/审批自动弹卡', cfg.autoExpandCard ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { autoExpandCard: !cfg.autoExpandCard });
    });
    addItem('系统通知提醒', cfg.notificationsEnabled !== false ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { notificationsEnabled: cfg.notificationsEnabled === false });
    });
    addItem('点击反馈音效', cfg.clickSoundEnabled !== false ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { clickSoundEnabled: cfg.clickSoundEnabled === false });
    });
    addItem('空闲随机动作', cfg.idleRandomAnimations !== false ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { idleRandomAnimations: cfg.idleRandomAnimations === false });
    });
    addItem('窗口置顶', cfg.alwaysOnTop !== false ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { alwaysOnTop: cfg.alwaysOnTop === false });
    });
    addItem('全屏时隐藏', cfg.hideOnFullscreen !== false ? '开' : '关', () => {
      void apiJson('/config', 'PUT', { hideOnFullscreen: cfg.hideOnFullscreen === false });
    });

    menuOpen = true;
    contextMenuEl.classList.remove('hidden');
    const menuRect = contextMenuEl.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, clientX - menuRect.width));
    const top = Math.max(8, Math.min(window.innerHeight - menuRect.height - 8, clientY - menuRect.height));
    contextMenuEl.style.left = `${left}px`;
    contextMenuEl.style.top = `${top}px`;
    reportInteractiveRects();
  }

  // ===== 鼠标交互：点击、拖拽、右键 =====
  statusBubbleEl.addEventListener('click', () => {
    if (bubbleClickSuppressed) {
      bubbleClickSuppressed = false;
      return;
    }
    closeMenu();
    cardOpen = !cardOpen;
    renderAll();
  });

  statusBubbleEl.addEventListener('contextmenu', (event) => {
    if (!petBubbleMode) return;
    event.preventDefault();
    openMenu(event.clientX, event.clientY);
  });

  statusBubbleEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') bubbleClickSuppressed = false;
  });

  statusBubbleEl.addEventListener('pointerdown', (event) => {
    // 气泡标签只要可见就支持拖拽，与是否显示鱼身无关；拖动由独立状态管理，不进入鱼身专用动画。
    if (event.button !== 0) return;
    bubbleClickSuppressed = false;
    bubbleDragging = true;
    dragMoved = false;
    dragStartScreenX = event.screenX;
    dragStartScreenY = event.screenY;
    statusBubbleEl.setPointerCapture(event.pointerId);
    reportInteractiveRects();
  });

  statusBubbleEl.addEventListener('pointermove', (event) => {
    if (!bubbleDragging) return;
    const dx = event.screenX - dragStartScreenX;
    const dy = event.screenY - dragStartScreenY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      dragMoved = true;
      dragStartScreenX = event.screenX;
      dragStartScreenY = event.screenY;
      bridge.moveWindowBy(dx, dy);
    }
  });

  statusBubbleEl.addEventListener('pointerup', (event) => {
    if (!bubbleDragging) return;
    bubbleDragging = false;
    try {
      statusBubbleEl.releasePointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
    if (dragMoved) bubbleClickSuppressed = true;
    reportInteractiveRects();
  });

  const resetBubbleDrag = () => {
    if (!bubbleDragging) return;
    bubbleDragging = false;
    reportInteractiveRects();
  };
  statusBubbleEl.addEventListener('pointercancel', resetBubbleDrag);
  statusBubbleEl.addEventListener('lostpointercapture', resetBubbleDrag);

  petStageEl.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (petBubbleMode) return;
    openMenu(event.clientX, event.clientY);
  });

  petStageEl.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (petBubbleMode) return;
    closeMenu();
    dragging = true;
    dragMoved = false;
    animationState.cancelDwell();
    animationState.cancelOneShot();
    dragStartScreenX = event.screenX;
    dragStartScreenY = event.screenY;
    petStageEl.setPointerCapture(event.pointerId);
    reportInteractiveRects();
  });

  petStageEl.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.screenX - dragStartScreenX;
    const dy = event.screenY - dragStartScreenY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      dragMoved = true;
      dragStartScreenX = event.screenX;
      dragStartScreenY = event.screenY;
      bridge.moveWindowBy(dx, dy);
      syncAnimation();
    }
  });

  petStageEl.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    dragging = false;
    try {
      petStageEl.releasePointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
    if (!dragMoved) {
      if (state.config?.clickSoundEnabled !== false) {
        clickAudio.currentTime = 0;
        clickAudio.play().catch(() => {});
      }
      animationState.startOneShot('click');
      playAnimation(picker.forClick(), true);
      if (cardOpen) {
        cardOpen = false;
      } else if (state.pendingQueue.length > 0) {
        cardOpen = true;
      }
    }
    renderAll();
  });

  function resetDragWithoutClick() {
    if (!dragging) return;
    dragging = false;
    dragMoved = false;
    renderAll();
  }

  petStageEl.addEventListener('pointercancel', resetDragWithoutClick);
  petStageEl.addEventListener('lostpointercapture', resetDragWithoutClick);

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    // 卡片与这些控件各自处理点击，避免与桌宠 pointerup 的开合切换及菜单项动作互相打架。
    const keepCard =
      workCardEl.contains(target) ||
      petStageEl.contains(target) ||
      bubbleWrapEl.contains(target) ||
      (workflowBadgesEl && workflowBadgesEl.contains(target)) ||
      contextMenuEl.contains(target);
    if (!keepCard && cardOpen) {
      cardOpen = false;
      renderAll();
    }
    if (menuOpen && !contextMenuEl.contains(target)) {
      closeMenu();
    }
  });

  // ===== 原生通知与托盘回调 =====
  bridge.onNotificationClick((payload) => {
    if (payload?.interactionId && state.pendingQueue.some((i) => i.id === payload.interactionId)) {
      cardView.selectInteraction(payload.interactionId);
      cardOpen = true;
      renderAll();
      return;
    }
    if (payload?.sessionId) {
      focusSession(payload.sessionId);
    } else {
      void apiJson('/reveal', 'POST');
    }
  });

  bridge.onTrayAction((payload) => {
    if (payload?.action === 'open-card') {
      cardOpen = true;
      renderAll();
    }
    if (payload?.action === 'toggle-card') {
      cardOpen = !cardOpen;
      renderAll();
    }
  });

  // ===== 初始化与长轮询循环 =====
  async function bootstrap() {
    const animRes = await apiJson('/animations');
    if (animRes.ok && animRes.data) picker.loadCatalog(animRes.data);
    prefetchDragFootIndex();

    const first = await apiJson('/state');
    if (first.ok && first.data) {
      handleIncomingSnapshot(first.data, true);
    } else {
      renderAll();
    }

    scheduleIdleRandom();

    while (true) {
      try {
        const res = await apiJson(`/state?since=${state.counter}&timeout=9000`);
        if (res.ok && res.data) {
          handleIncomingSnapshot(res.data, false);
        } else {
          await new Promise((r) => setTimeout(r, 1500));
        }
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  window.addEventListener('resize', () => {
    if (petHidden) return;
    positionWorkflowBadges();
    reportInteractiveRects();
  });

  bridge.onVisibilityChange?.((payload) => {
    applyHiddenState(payload?.hidden !== false);
  });

  void bootstrap();
})();
