import { describe, expect, test } from 'bun:test';
import { bucketDetectedQuestions, expirePendingQuestions } from '../../src/lib/question-extraction';
import type { DetectedQuestion } from '../../src/types';

function makeQuestion(overrides: Partial<DetectedQuestion> & { id: string }): DetectedQuestion {
  return {
    text: `Question ${overrides.id}`,
    source: 'transcript',
    status: 'pending',
    createdAt: 0,
    updatedAt: 0,
    attentionUntil: 20_000,
    ...overrides,
  };
}

describe('bucketDetectedQuestions', () => {
  test('all pending/answering questions stay in current, regardless of how many', () => {
    const questions = [
      makeQuestion({ id: 'p1', status: 'pending' }),
      makeQuestion({ id: 'p2', status: 'pending' }),
      makeQuestion({ id: 'p3', status: 'answering' }),
    ];

    const { current, history } = bucketDetectedQuestions(questions);

    expect(current.map(q => q.id)).toEqual(['p1', 'p2', 'p3']);
    expect(history).toEqual([]);
  });

  test('only the 3 most-recently-answered stay in current; the rest move to history', () => {
    const questions = [
      makeQuestion({ id: 'a1', status: 'answered', answer: 'x', updatedAt: 1_000 }),
      makeQuestion({ id: 'a2', status: 'answered', answer: 'x', updatedAt: 4_000 }),
      makeQuestion({ id: 'a3', status: 'answered', answer: 'x', updatedAt: 2_000 }),
      makeQuestion({ id: 'a4', status: 'answered', answer: 'x', updatedAt: 3_000 }),
    ];

    const { current, history } = bucketDetectedQuestions(questions, 3);

    // Most recently *answered* (highest updatedAt) first: a2 (4000), a4 (3000), a3 (2000).
    expect(current.map(q => q.id)).toEqual(['a2', 'a4', 'a3']);
    expect(history.map(q => q.id)).toEqual(['a1']);
  });

  test('sorts by updatedAt (answer time), not array/creation order', () => {
    // a1 was created first (id order) but answered last (highest updatedAt) - it should
    // still be treated as most recent for the current-tab cap.
    const questions = [
      makeQuestion({ id: 'a1', status: 'answered', answer: 'x', createdAt: 0, updatedAt: 9_000 }),
      makeQuestion({ id: 'a2', status: 'answered', answer: 'x', createdAt: 1_000, updatedAt: 1_500 }),
    ];

    const { current } = bucketDetectedQuestions(questions, 3);

    expect(current.map(q => q.id)).toEqual(['a1', 'a2']);
  });

  test('archived questions always go to history, never current', () => {
    const questions = [
      makeQuestion({ id: 'arch1', status: 'archived', updatedAt: 5_000 }),
      makeQuestion({ id: 'p1', status: 'pending' }),
    ];

    const { current, history } = bucketDetectedQuestions(questions);

    expect(current.map(q => q.id)).toEqual(['p1']);
    expect(history.map(q => q.id)).toEqual(['arch1']);
  });

  test('mixes overflow-answered and archived in history, most recent first', () => {
    const questions = [
      makeQuestion({ id: 'a1', status: 'answered', answer: 'x', updatedAt: 1_000 }),
      makeQuestion({ id: 'a2', status: 'answered', answer: 'x', updatedAt: 2_000 }),
      makeQuestion({ id: 'a3', status: 'answered', answer: 'x', updatedAt: 3_000 }),
      makeQuestion({ id: 'a4', status: 'answered', answer: 'x', updatedAt: 4_000 }),
      makeQuestion({ id: 'arch1', status: 'archived', updatedAt: 2_500 }),
    ];

    const { current, history } = bucketDetectedQuestions(questions, 3);

    expect(current.map(q => q.id)).toEqual(['a4', 'a3', 'a2']);
    expect(history.map(q => q.id)).toEqual(['arch1', 'a1']);
  });
});

describe('expirePendingQuestions', () => {
  test('archives a pending question past its attentionUntil', () => {
    const questions = [makeQuestion({ id: 'p1', status: 'pending', attentionUntil: 1_000 })];

    const next = expirePendingQuestions(questions, 2_000);

    expect(next[0].status).toBe('archived');
    expect(next[0].updatedAt).toBe(2_000);
  });

  test('leaves a pending question with time remaining untouched', () => {
    const questions = [makeQuestion({ id: 'p1', status: 'pending', attentionUntil: 5_000 })];

    const next = expirePendingQuestions(questions, 2_000);

    expect(next[0].status).toBe('pending');
  });

  test('never touches answering/answered/archived questions regardless of attentionUntil', () => {
    const questions = [
      makeQuestion({ id: 'ans', status: 'answering', attentionUntil: 1 }),
      makeQuestion({ id: 'done', status: 'answered', answer: 'x', attentionUntil: 1 }),
      makeQuestion({ id: 'arch', status: 'archived', attentionUntil: 1 }),
    ];

    const next = expirePendingQuestions(questions, 999_999);

    expect(next.map(q => q.status)).toEqual(['answering', 'answered', 'archived']);
  });

  test('returns the same array reference when nothing expired (no-op)', () => {
    const questions = [makeQuestion({ id: 'p1', status: 'pending', attentionUntil: 5_000 })];

    const next = expirePendingQuestions(questions, 2_000);

    expect(next).toBe(questions);
  });
});
