/**
 * 悬浮工作交互卡片视图：支持多会话队列切换、同会话多待办切换、单选/多选/自定义回答、
 * `plan-review` 详情与工具权限直批。
 *
 * 提交格式严格遵守 DSH `AskUserQuestionAnswer` (`{ answers: [{ id, selected, custom? }] }`)。
 * 顶部标签按可见根会话聚合，避免同会话多条待办渲染成多个同名标签；分组与标签文案抽为纯函数，
 * 浏览器与 Node 共用卡片类及分组模型。
 * @module @tensuuai/dsh-tensuu-pet/electron-helper/renderer/card-view
 */
(function attachCardView(globalScope) {
  'use strict';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (typeof text === 'string') node.textContent = text;
    return node;
  }

  const STATE_LABELS = {
    thinking: '思考中',
    working: '执行中',
    result: '整理结果',
    waiting: '等待你的确认',
    success: '任务已完成',
    error: '运行异常',
  };

  function localizedQuestionText(q) {
    const display = q?.intent?.kind === 'approval' ? q.intent.display?.question : undefined;
    return display?.zh || display?.['zh-CN'] || display?.en || q.question;
  }

  function localizedDetailText(q) {
    const display = q?.intent?.kind === 'approval' ? q.intent.display?.detail : undefined;
    return display?.zh || display?.['zh-CN'] || display?.en || q.detail || '';
  }

  /** 待办所属可见根会话：宿主在快照里补充根归属，旧数据回退到条目自身会话。 */
  function rootKeyOf(item) {
    return typeof item.rootSessionId === 'string' && item.rootSessionId ? item.rootSessionId : item.sessionId;
  }

  /** 根会话标题优先；根标题未知时回退到条目自身会话标题。 */
  function rootTitleOf(item) {
    if (typeof item.rootSessionTitle === 'string' && item.rootSessionTitle.trim()) return item.rootSessionTitle.trim();
    return item.sessionTitle?.trim() ? item.sessionTitle : null;
  }

  /**
   * 按可见根会话聚合待办，保持根会话首次出现顺序与组内队列顺序。
   *
   * @param items - 待处理队列快照，已按入队时间升序。
   * @returns 分组数组；各组 `sessionId` 为根会话，`items` 之和等于输入长度。
   */
  function groupInteractionsBySession(items) {
    const groups = [];
    const byRoot = new Map();
    for (const item of items) {
      const rootId = rootKeyOf(item);
      const title = rootTitleOf(item);
      let group = byRoot.get(rootId);
      if (!group) {
        group = { sessionId: rootId, sessionTitle: title, items: [] };
        byRoot.set(rootId, group);
        groups.push(group);
      } else if (title) {
        group.sessionTitle = title;
      }
      group.items.push(item);
    }
    return groups;
  }

  /** 会话类型标签：全为提问或全为审批时取该类，混合时写待办。 */
  function sessionKindLabel(group) {
    const kinds = new Set(group.items.map((item) => item.kind));
    if (kinds.size > 1) return '待办';
    return group.items[0]?.kind === 'approval' ? '审批' : '提问';
  }

  /**
   * 生成顶部会话标签文案：`[序号] 类型 · 标题`，多条待办时插入条数。
   *
   * @param group - `groupInteractionsBySession` 产出的一个根会话分组。
   * @param index - 根会话在分组数组中的下标，用于序号与空标题回退。
   */
  function sessionTabLabel(group, index) {
    const title = (group.sessionTitle || '').trim() || '未命名会话';
    const pieces = [`[${index + 1}] ${sessionKindLabel(group)}`];
    if (group.items.length > 1) pieces.push(`${group.items.length} 项`);
    pieces.push(title);
    return pieces.join(' · ');
  }

  /** 会话内待办切换按钮文案：审批取工具名，提问取 header/题干，补答加标识。 */
  function interactionSwitchLabel(item) {
    if (item.kind === 'approval') return item.toolName || '审批';
    const first = item.questions[0];
    const text = first?.header || first?.question || '';
    if (item.mode === 'continued') return text ? `补答 · ${text}` : '补答';
    return text || '提问';
  }

  const cardModel = {
    groupInteractionsBySession,
    interactionSwitchLabel,
    sessionTabLabel,
  };

  class WorkCardView {
    constructor(container, callbacks) {
      this.container = container;
      this.callbacks = callbacks;
      this.selectedId = null;
      this.lastSessionId = null;
      this.drafts = new Map();
      this.heldIds = new Set();
      this.submitting = false;
      this.submittedId = null;
      this.pendingQueue = [];
      this.errorMessage = '';
    }

    /** 提交回应和队列快照可先后到达；两者都确认后才允许处理下一项。 */
    syncPendingQueue(items) {
      const hadPending = this.pendingQueue.length > 0;
      const responsePending = this.submitting && this.submittedId === null;
      this.pendingQueue = items;
      this.pruneDrafts(items);
      if (items.length === 0) this.lastSessionId = null;
      this.finishSubmission();
      if (hadPending && items.length === 0 && !responsePending) this.callbacks.onClose();
    }

    finishSubmission() {
      if (this.submittedId === null || this.pendingQueue.some((item) => item.id === this.submittedId)) return;
      this.submittedId = null;
      this.submitting = false;
    }

    selectInteraction(interactionId) {
      if (interactionId) this.selectedId = interactionId;
      this.errorMessage = '';
    }

    getDraft(interactionId, questionId) {
      let map = this.drafts.get(interactionId);
      if (!map) {
        map = {};
        this.drafts.set(interactionId, map);
      }
      if (!map[questionId]) {
        map[questionId] = { selected: [], custom: '' };
      }
      return map[questionId];
    }

    pruneDrafts(items) {
      const alive = new Set(items.map((item) => item.id));
      for (const id of this.drafts.keys()) {
        if (!alive.has(id)) this.drafts.delete(id);
      }
      for (const id of this.heldIds) {
        if (!alive.has(id)) this.heldIds.delete(id);
      }
    }

    maybeHold(item) {
      if (item.kind !== 'question' || item.mode !== 'foreground' || !item.timeoutId || item.timeoutHeld) return;
      if (this.heldIds.has(item.id)) return;
      this.heldIds.add(item.id);
      this.callbacks.onHoldTimeout(item.id);
    }

    captureFocusedSwitcher() {
      const active = document.activeElement;
      if (!active || !this.container.contains(active) || !active.matches?.('button[data-session-id]')) return null;
      return {
        sessionId: active.dataset.sessionId,
        interactionId: active.dataset.interactionId ?? null,
      };
    }

    restoreFocusedSwitcher(target) {
      if (!target) return;
      const match = [...this.container.querySelectorAll('button[data-session-id]')].find(
        (button) =>
          button.dataset.sessionId === target.sessionId &&
          (button.dataset.interactionId ?? null) === target.interactionId,
      );
      match?.focus({ preventScroll: true });
    }

    render(state) {
      const items = Array.isArray(state.pendingQueue) ? state.pendingQueue : [];
      if (this.submitting && items.length === 0) return;
      const focusedSwitcher = this.captureFocusedSwitcher();
      this.container.innerHTML = '';

      if (items.length === 0) {
        this.renderIdleCard(state.workStatus);
        this.restoreFocusedSwitcher(focusedSwitcher);
        return;
      }

      const groups = groupInteractionsBySession(items);
      let current = items.find((item) => item.id === this.selectedId);
      if (!current) {
        // 当前条目提交后同根会话仍有待办时留在该会话，否则回到第一组第一条。
        const preferred = this.lastSessionId ? items.find((item) => rootKeyOf(item) === this.lastSessionId) : undefined;
        current = preferred || items[0];
        this.selectedId = current.id;
      }
      const currentRootId = rootKeyOf(current);
      this.lastSessionId = currentRootId;
      const currentGroup = groups.find((group) => group.sessionId === currentRootId);

      // 顶部按会话聚合的切换条：仅会话数大于 1 时出现
      if (groups.length > 1) {
        const tabs = el('div', 'card-tabs');
        groups.forEach((group, index) => {
          const active = group.sessionId === currentRootId;
          const btn = el('button', `card-tab${active ? ' active' : ''}`, sessionTabLabel(group, index));
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(active));
          btn.dataset.sessionId = group.sessionId;
          btn.addEventListener('click', () => {
            if (currentRootId === group.sessionId) return;
            this.selectedId = group.items[0].id;
            this.errorMessage = '';
            this.render(state);
          });
          tabs.appendChild(btn);
        });
        this.container.appendChild(tabs);
      }

      // 同会话多条待办时，会话内切换行；单会话不显示上方会话栏只留此切换行
      if (currentGroup && currentGroup.items.length > 1) {
        const switcher = el('div', 'card-tabs');
        currentGroup.items.forEach((item) => {
          const active = item.id === current.id;
          const btn = el('button', `card-tab${active ? ' active' : ''}`, interactionSwitchLabel(item));
          btn.type = 'button';
          btn.setAttribute('aria-pressed', String(active));
          btn.dataset.sessionId = currentGroup.sessionId;
          btn.dataset.interactionId = item.id;
          btn.addEventListener('click', () => {
            this.selectedId = item.id;
            this.errorMessage = '';
            this.render(state);
          });
          switcher.appendChild(btn);
        });
        this.container.appendChild(switcher);
      }

      // 卡片顶栏
      const header = el('div', 'card-header');
      const left = el('div', 'card-header-left');
      const pillKind = current.kind === 'approval' ? 'approval' : 'question';
      const firstIntent = current.kind === 'question' ? current.questions[0]?.intent?.kind : null;
      const pillText =
        current.kind === 'approval'
          ? '权限审批'
          : firstIntent === 'plan-review'
            ? '方案确认'
            : firstIntent === 'approval'
              ? '高风险确认'
              : current.mode === 'continued'
                ? '待补答'
                : '模型提问';
      left.appendChild(el('span', `kind-pill ${pillKind}`, pillText));
      left.appendChild(
        el('span', 'card-session-title', currentGroup?.sessionTitle || rootTitleOf(current) || '未命名会话'),
      );

      const actions = el('div', 'card-header-actions');
      const jumpBtn = el('button', 'icon-btn', '跳转原会话 ↗');
      jumpBtn.type = 'button';
      jumpBtn.addEventListener('click', () => this.callbacks.onFocusSession(currentRootId));
      const closeBtn = el('button', 'icon-btn', '×');
      closeBtn.type = 'button';
      closeBtn.title = '收起卡片';
      closeBtn.addEventListener('click', () => this.callbacks.onClose());
      actions.appendChild(jumpBtn);
      actions.appendChild(closeBtn);

      header.appendChild(left);
      header.appendChild(actions);
      this.container.appendChild(header);

      if (current.kind === 'approval') {
        this.renderApprovalBody(current);
      } else {
        this.renderQuestionBody(current, state);
      }
      this.restoreFocusedSwitcher(focusedSwitcher);
    }

    renderIdleCard(workStatus) {
      const header = el('div', 'card-header');
      const left = el('div', 'card-header-left');
      left.appendChild(el('span', 'kind-pill idle', '工作状态'));
      left.appendChild(
        el('span', 'card-session-title', workStatus?.sessionTitle || STATE_LABELS[workStatus?.state] || '当前空闲'),
      );
      const actions = el('div', 'card-header-actions');
      const closeBtn = el('button', 'icon-btn', '×');
      closeBtn.type = 'button';
      closeBtn.title = '收起卡片';
      closeBtn.setAttribute('aria-label', '收起卡片');
      closeBtn.addEventListener('click', () => this.callbacks.onClose());
      actions.appendChild(closeBtn);
      header.appendChild(left);
      header.appendChild(actions);
      this.container.appendChild(header);

      const body = el('div', 'card-body');
      const box = el('div', 'empty-state');
      const line1 = workStatus?.state
        ? `当前状态：${STATE_LABELS[workStatus.state] || workStatus.state}`
        : '当前没有待处理的模型提问或工具审批。';
      box.appendChild(el('div', '', line1));
      if (workStatus?.task) {
        box.appendChild(el('div', 'option-desc', `当前进度：${workStatus.task}`));
      }
      body.appendChild(box);
      this.appendRootGroups(body, workStatus);
      this.container.appendChild(body);

      const footer = el('div', 'card-footer');
      if (workStatus?.sessionId) {
        const jumpBtn = el('button', 'btn btn-ghost', '打开当前会话 ↗');
        jumpBtn.type = 'button';
        jumpBtn.addEventListener('click', () => this.callbacks.onFocusSession(workStatus.sessionId));
        footer.appendChild(jumpBtn);
      }
      const revealBtn = el('button', 'btn btn-primary', '唤起 DSH 主窗口');
      revealBtn.type = 'button';
      revealBtn.addEventListener('click', () => this.callbacks.onRevealHost());
      footer.appendChild(revealBtn);
      this.container.appendChild(footer);
    }

    appendRootGroups(body, workStatus) {
      const roots = Array.isArray(workStatus?.roots) ? workStatus.roots : [];
      if (roots.length === 0) return;
      const groups = workStatus?.aligned
        ? [
            { bucket: 'waiting', label: '待处理' },
            { bucket: 'running', label: '处理中' },
            { bucket: 'completed_unread', label: '未读' },
            { bucket: 'error_unread', label: '有异常' },
          ]
        : [
            { bucket: 'waiting', label: '待处理' },
            { bucket: 'completed_unread', label: '已完成' },
            { bucket: 'error_unread', label: '有异常' },
            { bucket: 'running', label: '处理中' },
          ];
      for (const group of groups) {
        const items = roots.filter((item) => item.bucket === group.bucket);
        if (items.length === 0) continue;
        const wrap = el('div', 'workflow-group');
        wrap.appendChild(el('div', 'workflow-group-title', `${items.length} ${group.label}`));
        for (const item of items) {
          const btn = el('button', 'workflow-root-btn');
          btn.type = 'button';
          btn.appendChild(el('span', 'workflow-root-title', item.sessionTitle || '未命名会话'));
          if (item.bucket === 'running' && item.state === 'error' && item.task) {
            btn.appendChild(el('span', 'workflow-root-task', item.task));
          }
          btn.addEventListener('click', () => this.callbacks.onFocusSession(item.sessionId));
          wrap.appendChild(btn);
        }
        body.appendChild(wrap);
      }
    }

    renderApprovalBody(item) {
      const body = el('div', 'card-body');
      const box = el('div', 'approval-box');
      box.appendChild(el('div', 'approval-tool', `请求执行工具：${item.toolName}`));
      const reasonText = item.displayReason || item.reason;
      if (reasonText) {
        box.appendChild(el('div', 'approval-reason', reasonText));
      }
      if (this.errorMessage) {
        box.appendChild(el('div', 'card-error', this.errorMessage));
      }
      body.appendChild(box);
      this.container.appendChild(body);

      const footer = el('div', 'card-footer');
      const rejectBtn = el('button', 'btn btn-danger', this.submitting ? '处理中…' : '拒绝');
      rejectBtn.type = 'button';
      rejectBtn.disabled = this.submitting;
      rejectBtn.addEventListener('click', () => void this.submitApproval(item.id, 'rejected'));

      const allowBtn = el('button', 'btn btn-approve', this.submitting ? '处理中…' : '批准本次');
      allowBtn.type = 'button';
      allowBtn.disabled = this.submitting;
      allowBtn.addEventListener('click', () => void this.submitApproval(item.id, 'allowed-once'));

      footer.appendChild(rejectBtn);
      footer.appendChild(allowBtn);
      this.container.appendChild(footer);
    }

    renderQuestionBody(item, state) {
      const body = el('div', 'card-body');
      const multiQuestion = item.questions.length > 1;

      item.questions.forEach((q, idx) => {
        const block = el('div', 'question-block');
        const draft = this.getDraft(item.id, q.id);
        if (q.header) {
          block.appendChild(el('span', 'question-header-tag', q.header));
        }
        const qText = localizedQuestionText(q);
        block.appendChild(el('div', 'question-title', multiQuestion ? `${idx + 1}. ${qText}` : qText));
        const detail = localizedDetailText(q);
        if (detail) {
          block.appendChild(el('div', 'question-detail', detail));
        }

        const hasOptions = Array.isArray(q.options) && q.options.length > 0;
        const allowCustom = q.intent?.kind !== 'approval';
        if (hasOptions) {
          const list = el('div', 'option-list');
          for (const opt of q.options) {
            const isSelected = draft.selected.includes(opt.label);
            const row = el('div', `option-item${isSelected ? ' selected' : ''}`);
            const marker = el('span', `option-marker${q.multiSelect ? ' multi' : ''}`, isSelected ? '✓' : '');
            const copy = el('div', 'option-copy');
            copy.appendChild(el('div', 'option-label', opt.label));
            if (opt.description) {
              copy.appendChild(el('div', 'option-desc', opt.description));
            }
            row.appendChild(marker);
            row.appendChild(copy);
            row.addEventListener('click', () => {
              this.maybeHold(item);
              this.errorMessage = '';
              if (q.multiSelect) {
                draft.selected = isSelected
                  ? draft.selected.filter((l) => l !== opt.label)
                  : [...draft.selected, opt.label];
              } else {
                draft.selected = isSelected ? [] : [opt.label];
                if (draft.selected.length > 0) draft.custom = '';
              }
              this.render(state);
            });
            list.appendChild(row);
          }
          block.appendChild(list);
        }

        if (allowCustom) {
          const input = el('textarea', 'custom-input');
          input.placeholder = hasOptions
            ? q.multiSelect
              ? '补充其他说明（可选）…'
              : '或在此输入自定义回答（选择“其他”）…'
            : '请输入你的回答…';
          input.value = draft.custom;
          input.addEventListener('focus', () => {
            this.maybeHold(item);
            this.callbacks.onRequestKeyboardFocus();
          });
          input.addEventListener('input', () => {
            this.maybeHold(item);
            draft.custom = input.value;
            if (hasOptions && !q.multiSelect && input.value.trim()) {
              draft.selected = [];
            }
            this.errorMessage = '';
          });
          block.appendChild(input);
        }
        body.appendChild(block);
      });

      if (this.errorMessage) {
        body.appendChild(el('div', 'card-error', this.errorMessage));
      }
      this.container.appendChild(body);

      const footer = el('div', 'card-footer');
      const submitBtn = el('button', 'btn btn-primary', this.submitting ? '提交中…' : '提交回答');
      submitBtn.type = 'button';
      submitBtn.disabled = this.submitting;
      submitBtn.addEventListener('click', () => void this.submitQuestion(item));
      footer.appendChild(submitBtn);
      this.container.appendChild(footer);
    }

    async submitQuestion(item) {
      const answers = [];
      for (const q of item.questions) {
        const draft = this.getDraft(item.id, q.id);
        const trimmedCustom = draft.custom.trim();
        const hasOptions = Array.isArray(q.options) && q.options.length > 0;
        if (!hasOptions) {
          if (!trimmedCustom) {
            this.errorMessage = `请填写回答：${q.header || q.question}`;
            this.callbacks.onRerender();
            return;
          }
          answers.push({ id: q.id, selected: [], custom: trimmedCustom });
          continue;
        }
        if (draft.selected.length === 0 && !trimmedCustom) {
          this.errorMessage = `请选择一个选项或填写自定义回答：${q.header || q.question}`;
          this.callbacks.onRerender();
          return;
        }
        const selected = q.multiSelect ? [...draft.selected] : trimmedCustom ? [] : draft.selected.slice(0, 1);
        answers.push({
          id: q.id,
          selected,
          ...(trimmedCustom ? { custom: trimmedCustom } : {}),
        });
      }
      return this.submitInteraction(item.id, () => this.callbacks.onSubmitAnswer(item.id, { answers }), '提交失败');
    }

    submitApproval(interactionId, decision) {
      return this.submitInteraction(
        interactionId,
        () => this.callbacks.onSubmitApproval(interactionId, decision),
        '审批失败',
      );
    }

    async submitInteraction(interactionId, submit, failure) {
      if (this.submitting) return;
      this.submitting = true;
      this.errorMessage = '';
      this.callbacks.onRerender();
      try {
        const result = await submit();
        if (result.ok) this.submittedId = interactionId;
        else this.errorMessage = result.message || `${failure}，可能已在 DSH 主界面处理`;
      } catch {
        this.errorMessage = `${failure}，请检查连接后重试`;
      }
      if (this.submittedId === null) this.submitting = false;
      else this.finishSubmission();
      if (this.pendingQueue.length === 0) this.callbacks.onClose();
      this.callbacks.onRerender();
    }
  }

  if (typeof module === 'object' && module.exports) module.exports = { ...cardModel, WorkCardView };
  if (globalScope) globalScope.TensuuWorkCardView = WorkCardView;
})(typeof window === 'undefined' ? null : window);
