import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeQuestionText } from '../../src/lib/question-detection';
import { formatTimestampedWindow, mergeDetectedItems, type ExtractedQuestionItem } from '../../src/lib/question-extraction';
import type { DetectedQuestion } from '../../src/types';

// Runs the real scripts/mock_interview.py --json to get the scenario's actual line text,
// instead of duplicating it here - if the scenario file changes, this test tracks it.
function loadScenarioLines(scenarioName: string): { text: string; pause_after: number }[] {
  const thisDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = join(thisDir, '../../..');
  const scriptPath = join(repoRoot, 'scripts/mock_interview.py');
  const scenarioPath = join(repoRoot, 'scripts/mock_interviews', scenarioName);

  if (!existsSync(scriptPath) || !existsSync(scenarioPath)) {
    throw new Error(`Expected to find ${scriptPath} and ${scenarioPath}`);
  }

  const output = execFileSync('python3', [scriptPath, scenarioPath, '--json'], { encoding: 'utf-8' });
  return JSON.parse(output);
}

describe('formatTimestampedWindow', () => {
  test('formats each segment as a [mm:ss]-prefixed line in order', () => {
    const text = formatTimestampedWindow([
      { audioStartTime: 3, text: 'How would you design a rate limiter?' },
      { audioStartTime: 69, text: 'What trade-offs would you consider?' },
    ]);

    expect(text).toBe(
      '[00:03] How would you design a rate limiter?\n[01:09] What trade-offs would you consider?'
    );
  });

  test('drops segments with empty/whitespace-only text', () => {
    const text = formatTimestampedWindow([
      { audioStartTime: 0, text: 'Can you hear me?' },
      { audioStartTime: 5, text: '   ' },
      { audioStartTime: 10, text: 'Great, let\'s begin.' },
    ]);

    expect(text.split('\n')).toHaveLength(2);
  });

  test('floors fractional seconds and pads mm:ss to two digits', () => {
    const text = formatTimestampedWindow([{ audioStartTime: 65.9, text: 'Tell me about your last role.' }]);
    expect(text).toBe('[01:05] Tell me about your last role.');
  });

  test('matches the real mock-interview scenario timing end to end', () => {
    const lines = loadScenarioLines('rust-backend.yaml');
    let clock = 0;
    const segments = lines.map(line => {
      const s = { audioStartTime: clock, text: line.text };
      clock += line.pause_after;
      return s;
    });

    const text = formatTimestampedWindow(segments);
    const formattedLines = text.split('\n');
    expect(formattedLines).toHaveLength(lines.length);
    formattedLines.forEach((formattedLine, i) => {
      expect(normalizeQuestionText(formattedLine.replace(/^\[\d\d:\d\d\]\s*/, ''))).toBe(
        normalizeQuestionText(lines[i].text)
      );
    });
  });
});

describe('mergeDetectedItems - does not let an accidental partial re-detection shrink a captured question', () => {
  const scenarioLines = loadScenarioLines('rust-backend.yaml');
  const compoundLine = scenarioLines.find(l => l.text.includes(', and '));
  if (!compoundLine) {
    throw new Error('Expected scripts/mock_interviews/rust-backend.yaml to contain a compound "X, and Y" question');
  }
  const marker = ', and ';
  const secondClause = compoundLine.text.slice(compoundLine.text.indexOf(marker) + marker.length);

  const mergeOptions = {
    attentionWindowMs: 10_000,
    recentDuplicateWindowMs: 90_000,
    maxHistory: 12,
    createId: () => `dq-test-${Math.random().toString(36).slice(2, 8)}`,
  };

  const fullyCapturedPending: DetectedQuestion = {
    id: 'dq-existing',
    text: compoundLine.text,
    source: 'transcript',
    status: 'pending',
    createdAt: 1_000,
    updatedAt: 1_000,
    attentionUntil: 11_000,
  };

  test('a later similarity match with only the tail clause does not overwrite the full text', () => {
    // This is exactly what can happen when Whisper/Parakeet re-emits an overlapping
    // segment at a chunk boundary: the same tail of already-captured speech comes back
    // as "new" text (a fresh sequence_id), independently re-detected as its own complete
    // question, and matched by areQuestionsSimilar() against the existing pending entry
    // purely because it's a substring of it.
    const next = mergeDetectedItems(
      [fullyCapturedPending],
      [{ text: secondClause, updates: null }],
      { ...mergeOptions, now: 2_000 }
    );

    expect(next).toHaveLength(1);
    expect(normalizeQuestionText(next[0].text)).toBe(normalizeQuestionText(compoundLine.text));
  });

  test('an explicit `updates` link is still trusted even if the new text is shorter', () => {
    // If the LLM was given the pending list and deliberately linked its response to this
    // pending item via `updates`, that's a real signal (not an accidental match) - trust it.
    const next = mergeDetectedItems(
      [fullyCapturedPending],
      [{ text: 'Never mind, skip that one.', updates: compoundLine.text }],
      { ...mergeOptions, now: 2_000 }
    );

    expect(next).toHaveLength(1);
    expect(next[0].text).toBe('Never mind, skip that one.');
  });

  test('a genuinely longer/more-complete similarity match still replaces the text', () => {
    const shorterPending: DetectedQuestion = {
      ...fullyCapturedPending,
      text: secondClause,
    };

    const next = mergeDetectedItems(
      [shorterPending],
      [{ text: compoundLine.text, updates: null }],
      { ...mergeOptions, now: 2_000 }
    );

    expect(next).toHaveLength(1);
    expect(normalizeQuestionText(next[0].text)).toBe(normalizeQuestionText(compoundLine.text));
  });

  test('an archived question is never mutated or resurrected by a later similar detection', () => {
    const archived: DetectedQuestion = {
      ...fullyCapturedPending,
      id: 'dq-archived',
      status: 'archived',
    };

    const next = mergeDetectedItems(
      [archived],
      [{ text: compoundLine.text, updates: null }],
      { ...mergeOptions, now: 100_000 }
    );

    // The archived entry is untouched; the re-asked question becomes a fresh pending card
    // (it's outside the recent-duplicate window, so the interviewer genuinely re-asked it).
    expect(next).toHaveLength(2);
    const archivedEntry = next.find(q => q.id === 'dq-archived');
    expect(archivedEntry?.status).toBe('archived');
    expect(next.some(q => q.status === 'pending')).toBe(true);
  });

  test('items are combined by the backend into one entry, so a compound question merges as a single item', () => {
    // The manual-extraction backend contract combines related, closely-spaced questions
    // into one ExtractedQuestionItem before the frontend ever sees them - mergeDetectedItems
    // just needs to fold that single combined item in as one card, not several.
    const combined: ExtractedQuestionItem = { text: compoundLine.text, updates: null };
    const next = mergeDetectedItems([], [combined], { ...mergeOptions, now: 5_000 });

    expect(next).toHaveLength(1);
    expect(next[0].text).toBe(compoundLine.text);
  });
});
