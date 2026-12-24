import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types';
import { validateAnswerBatch } from './validate-answer.ts';

describe('validateAnswerBatch', () => {
  const singleQuestion: AskUserQuestionItem = {
    id: 'q1',
    question: '选择目标框架',
    options: [{ label: 'React' }, { label: 'Vue' }],
  };

  const multiQuestion: AskUserQuestionItem = {
    id: 'q2',
    question: '启用哪些功能',
    multiSelect: true,
    options: [{ label: '通知' }, { label: '审批' }],
  };

  const freeTextQuestion: AskUserQuestionItem = {
    id: 'q3',
    question: '请输入分支名称',
  };

  it('accepts valid single-select, multi-select, and free-text batch', () => {
    const res = validateAnswerBatch([singleQuestion, multiQuestion, freeTextQuestion], {
      answers: [
        { id: 'q1', selected: ['React'] },
        { id: 'q2', selected: ['通知', '审批'], custom: '加音效' },
        { id: 'q3', selected: [], custom: 'feature/test' },
      ],
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.answer.answers, [
        { id: 'q1', selected: ['React'] },
        { id: 'q2', selected: ['通知', '审批'], custom: '加音效' },
        { id: 'q3', selected: [], custom: 'feature/test' },
      ]);
    }
  });

  it('rejects multiple selections on single-select and rejects custom text on approval intent', () => {
    const multiOnSingle = validateAnswerBatch([singleQuestion], {
      answers: [{ id: 'q1', selected: ['React', 'Vue'] }],
    });
    assert.equal(multiOnSingle.ok, false);

    const approvalQuestion: AskUserQuestionItem = {
      id: 'q-appr',
      question: '允许执行该操作？',
      options: [{ label: 'Allow' }, { label: 'Deny' }],
      intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' },
    };
    const customOnApproval = validateAnswerBatch([approvalQuestion], {
      answers: [{ id: 'q-appr', selected: ['Allow'], custom: 'extra' }],
    });
    assert.equal(customOnApproval.ok, false);
  });

  it('accepts custom text alone on a single-select question', () => {
    const res = validateAnswerBatch([singleQuestion], {
      answers: [{ id: 'q1', selected: [], custom: 'Svelte' }],
    });
    assert.equal(res.ok, true);
  });

  it('rejects unknown option labels or missing answers', () => {
    assert.equal(
      validateAnswerBatch([singleQuestion], {
        answers: [{ id: 'q1', selected: ['Angular'] }],
      }).ok,
      false,
    );

    assert.equal(
      validateAnswerBatch([singleQuestion, freeTextQuestion], {
        answers: [{ id: 'q1', selected: ['React'] }],
      }).ok,
      false,
    );
  });
});
