import { describe, expect, test } from 'bun:test';
import {
  areQuestionsSimilar,
  assessQuestionCandidate,
  getStrongQuestionCandidates,
  mergeQuestionContinuation,
  normalizeQuestionText,
  preferCompleteQuestionText,
  shouldHoldQuestionCandidate,
} from '../../src/lib/question-detection';

describe('question candidate scoring', () => {
  test.each([
    'How would you scale this service?',
    'Can you explain your approach?',
    'Tell me about a difficult production incident.',
    'Walk me through how transactions prevent partial updates.',
    'Design a rate limiter for this API.',
    'What happens when the queue is full?',
    'And if traffic spikes?',
    'One more - how would you design a rate limiter for a high-throughput API, and what trade-offs would you consider between a token bucket and a sliding window approach?',
    'One more how would you design a rate limiter for a high throughput API',
  ])('recognizes an answerable interview prompt: %s', (text: string) => {
    expect(assessQuestionCandidate(text).decision).toBe('strong');
  });

  test.each([
    'Okay.',
    'Right.',
    'Sounds good.',
    'Do you know what I mean?',
    'We finished the migration yesterday.',
    'They asked me how the database failed.',
  ])('suppresses conversation that should not interrupt: %s', (text: string) => {
    expect(assessQuestionCandidate(text).decision).toBe('ignore');
  });

  test('holds a short unfinished fragment for another transcript increment', () => {
    const assessment = assessQuestionCandidate('Could you');
    expect(shouldHoldQuestionCandidate(assessment)).toBe(true);
  });

  test('extracts only strong fragments from mixed transcript text', () => {
    expect(getStrongQuestionCandidates(
      'Okay, that makes sense.\nHow would you make the operation idempotent?\nRight.'
    )).toEqual(['How would you make the operation idempotent?']);
  });

  test('restores the complete compound question when extraction returns only its last clause', () => {
    const complete = 'How would you design a rate limiter for a high-throughput API, and what trade-offs would you consider between a token bucket and a sliding window approach?';

    expect(preferCompleteQuestionText(
      'And what tradeoffs would you consider between a token bucket and a sliding window approach?',
      [complete]
    )).toBe(complete);
  });

  test('joins a later extraction cycle onto its pending compound question', () => {
    expect(mergeQuestionContinuation(
      'How would you design a rate limiter for a high-throughput API?',
      'And what tradeoffs would you consider between a token bucket and a sliding window approach?'
    )).toBe(
      'How would you design a rate limiter for a high-throughput API, and what tradeoffs would you consider between a token bucket and a sliding window approach?'
    );
  });
});

describe('question normalization and similarity', () => {
  test('normalizes punctuation, casing, and whitespace', () => {
    expect(normalizeQuestionText('  How would YOU scale this? ')).toBe('how would you scale this');
  });

  test('removes a spoken transition before normalizing the question', () => {
    expect(normalizeQuestionText('One more - how would you design a rate limiter?'))
      .toBe('how would you design a rate limiter');
  });

  test('recognizes an expanded transcription as the same question', () => {
    expect(areQuestionsSimilar(
      'How would you design it?',
      'How would you design it for scale?'
    )).toBe(true);
  });

  test('keeps materially different questions separate', () => {
    expect(areQuestionsSimilar(
      'How would you design the API?',
      'How would you debug a memory leak?'
    )).toBe(false);
  });
});
