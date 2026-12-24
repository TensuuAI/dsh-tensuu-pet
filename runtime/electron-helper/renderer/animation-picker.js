/**
 * 桌宠动画选择器：将六档工作状态、点击交互以及空闲随机轮播映射到全量 115 份中文 WebM 动作资产。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/animation-picker
 */
(function attachAnimationPicker(globalScope) {
  'use strict';

  const FALLBACK_WORK_STATUS = {
    thinking: '工作状态-思考冒泡',
    working: '工作状态-忙碌点按',
    result: '工作状态-清点归档',
    waiting: '工作状态-原地踱步张望',
    success: '工作状态-雀跃庆祝',
    error: '工作状态-垂头叹气冒汗',
  };

  const FALLBACK_CORE = {
    idle: '待机呼吸休闲',
    drag: '被鼠标拖拽悬空反馈',
    clicks: ['点击回应-开心跃动', '点击回应-害羞惊讶', '点击回应-傲娇生气', '点击回应-挠痒咯咯笑', '点击回应-元气挥手'],
  };

  class AnimationPicker {
    constructor() {
      this.all = [
        FALLBACK_CORE.idle,
        FALLBACK_CORE.drag,
        ...FALLBACK_CORE.clicks,
        ...Object.values(FALLBACK_WORK_STATUS),
      ];
      this.workStatus = { ...FALLBACK_WORK_STATUS };
      this.core = { ...FALLBACK_CORE };
      this.lastIdlePicked = '';
      this.clickIndex = 0;
    }

    loadCatalog(catalog) {
      if (Array.isArray(catalog?.all) && catalog.all.length > 0) {
        this.all = catalog.all.filter((item) => typeof item === 'string' && item.length > 0);
      }
      if (catalog?.workStatus && typeof catalog.workStatus === 'object') {
        this.workStatus = { ...FALLBACK_WORK_STATUS, ...catalog.workStatus };
      }
      if (catalog?.core && typeof catalog.core === 'object') {
        this.core = { ...FALLBACK_CORE, ...catalog.core };
      }
    }

    has(name) {
      return this.all.includes(name);
    }

    pickExisting(candidates, fallback) {
      for (const name of candidates) {
        if (name && this.has(name)) return name;
      }
      if (fallback && this.has(fallback)) return fallback;
      return this.all[0] || FALLBACK_CORE.idle;
    }

    /** 根据当前六档工作状态返回应循环播放的动作名。 */
    forWorkState(state) {
      if (!state) return this.pickExisting([this.core.idle, FALLBACK_CORE.idle]);
      return this.pickExisting([this.workStatus[state], FALLBACK_WORK_STATUS[state]], this.core.idle);
    }

    /** 点击桌宠时的轮换反馈动作。 */
    forClick() {
      const clicks =
        Array.isArray(this.core.clicks) && this.core.clicks.length > 0 ? this.core.clicks : FALLBACK_CORE.clicks;
      const available = clicks.filter((name) => this.has(name));
      if (available.length === 0) return this.pickExisting([this.core.idle]);
      const chosen = available[this.clickIndex % available.length];
      this.clickIndex += 1;
      return chosen;
    }

    /** 拖拽桌宠时的动作。 */
    forDrag() {
      return this.pickExisting([this.core.drag, FALLBACK_CORE.drag], this.core.idle);
    }

    /** 空闲状态下从全量 115 份动画里随机挑一个非工作态、非重复动作播放一轮。 */
    pickRandomIdle() {
      const pool = this.all.filter(
        (name) =>
          name !== this.core.idle &&
          name !== this.core.drag &&
          !name.startsWith('工作状态-') &&
          name !== this.lastIdlePicked,
      );
      if (pool.length === 0) return this.pickExisting([this.core.idle]);
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      this.lastIdlePicked = chosen;
      return chosen;
    }
  }

  globalScope.TensuuAnimationPicker = AnimationPicker;
})(window);
