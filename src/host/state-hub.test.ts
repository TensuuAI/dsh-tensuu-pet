/**
 * 状态中枢发布合并集成测试：真实队列同步连续发布待办与工作状态时，
 * 长轮询只在微任务末尾唤醒一次，并拿到两个 section 都已更新的同一份快照。
 * @module @tensuuai/dsh-tensuu-pet/host/state-hub
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultPetConfig } from '../shared/config.ts';
import { emptyWorkStatusSnapshot } from '../shared/work-status.ts';
import { InteractionQueue } from './interaction/queue.ts';
import { StateHub } from './state-hub.ts';

describe('StateHub 发布合并', () => {
  it('同步连续发布待办与工作状态后，长轮询返回一致快照', async () => {
    const hub = new StateHub(defaultPetConfig());
    const queue = new InteractionQueue((items) => {
      hub.publishPendingQueue(items);
      hub.publishWorkStatus({
        ...emptyWorkStatusSnapshot(),
        state: 'waiting',
        task: '等待批准：bash',
        sessionId: 's1',
        waitingCount: 1,
      });
    });

    const initial = hub.snapshot();
    const waiting = hub.waitSince(initial.counter, 2_000);
    queue.enqueueApproval({
      id: 'a1',
      sessionId: 's1',
      sessionTitle: '会话一',
      callId: 'a1',
      toolName: 'bash',
      reason: '运行测试命令',
      createdAtMs: 1,
      onSubmit: () => ({ ok: true, id: 'a1' }),
    });

    const snapshot = await waiting;
    assert.equal(snapshot.sections.pendingQueue.data.length, 1);
    assert.equal(snapshot.sections.workStatus.data.state, 'waiting');
    assert.equal(snapshot.sections.workStatus.data.task, '等待批准：bash');
    assert.equal(snapshot.sections.workStatus.data.waitingCount, 1);
    assert.equal(snapshot.sections.pendingQueue.counter, snapshot.sections.workStatus.counter - 1);
    assert.equal(snapshot.counter, hub.snapshot().counter, '唤醒时快照应包含同一同步流程的全部发布');
  });

  it('配置与焦点发布也合并到下一次唤醒，等待者拿到最新版本', async () => {
    const hub = new StateHub(defaultPetConfig());
    const initial = hub.snapshot();
    const waiting = hub.waitSince(initial.counter, 2_000);
    hub.publishConfig({ ...defaultPetConfig(), sizePx: 440 });
    hub.publishFocusSession('session-2', 100);

    const snapshot = await waiting;
    assert.equal(snapshot.sections.config.data.sizePx, 440);
    assert.equal(snapshot.sections.focusSession.data?.sessionId, 'session-2');
    assert.equal(snapshot.counter, hub.snapshot().counter);
  });

  it('版本未变化时保持挂起，后续发布再唤醒', async () => {
    const hub = new StateHub(defaultPetConfig());
    const initial = hub.snapshot();
    let settled = false;
    const waiting = hub.waitSince(initial.counter, 2_000).then((snapshot) => {
      settled = true;
      return snapshot;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    hub.publishNotify({
      id: 'n1',
      kind: 'done',
      title: 'DSH 任务完成',
      body: '任务完成',
      icon: 'notify-done',
      sessionId: 's1',
      interactionId: null,
    });
    const snapshot = await waiting;
    assert.equal(snapshot.sections.notify.data?.kind, 'done');
  });
});
