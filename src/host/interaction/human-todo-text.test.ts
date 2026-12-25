import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { humanTodoBubbleText, latestPendingInteraction } from './human-todo-text.ts';
import type { PendingApprovalItem, PendingQuestionItem } from '../../shared/interaction.ts';

function question(partial: Partial<PendingQuestionItem> & Pick<PendingQuestionItem, 'questions'>): PendingQuestionItem {
  return {
    kind: 'question',
    id: 'q',
    sessionId: 's',
    sessionTitle: null,
    callId: null,
    mode: 'foreground',
    timeoutId: null,
    timeoutHeld: false,
    createdAtMs: 1,
    ...partial,
  };
}

describe('human todo bubble text', () => {
  it('labels approval, plan-review, high-risk confirm, and continued questions', () => {
    const approval: PendingApprovalItem = {
      kind: 'approval',
      id: 'a',
      sessionId: 's',
      sessionTitle: null,
      callId: null,
      toolName: 'bash',
      reason: null,
      displayReason: null,
      createdAtMs: 1,
    };
    assert.equal(humanTodoBubbleText(approval), '等待批准：bash');
    assert.equal(
      humanTodoBubbleText(
        question({
          questions: [{ id: 'q1', question: '采用这版方案吗？', intent: { kind: 'plan-review', approve: '同意' } }],
        }),
      ),
      '方案确认：采用这版方案吗？',
    );
    assert.equal(
      humanTodoBubbleText(
        question({
          questions: [
            {
              id: 'q1',
              question: '允许这次高风险操作吗？',
              intent: { kind: 'approval', approve: '允许', reject: '拒绝' },
            },
          ],
        }),
      ),
      '高风险确认：允许这次高风险操作吗？',
    );
    assert.equal(
      humanTodoBubbleText(question({ mode: 'continued', questions: [{ id: 'q1', question: '还要继续吗？' }] })),
      '待补答：还要继续吗？',
    );
  });

  it('picks the latest pending interaction', () => {
    const first = question({ id: 'q1', createdAtMs: 1, questions: [{ id: 'a', question: '先问' }] });
    const second = question({ id: 'q2', createdAtMs: 2, questions: [{ id: 'b', question: '后问' }] });
    assert.equal(latestPendingInteraction([first, second])?.id, 'q2');
  });
});
