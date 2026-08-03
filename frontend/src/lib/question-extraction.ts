import { areQuestionsSimilar } from '@/lib/question-detection';
import type { DetectedQuestion } from '@/types';

export interface ExtractedQuestionItem {
  text: string;
  updates: string | null;
}

// A manual extraction click with less than this much new transcript text isn't worth an
// LLM call - there's essentially nothing new to look at yet.
export const MIN_EXTRACT_CHARS = 12;

// How many of the newest questions with answers stay visible in the Current tab before
// older ones move to History (see `bucketDetectedQuestions`).
export const MAX_CURRENT_ANSWERED = 3;

export interface TimestampedSegment {
  audioStartTime: number;
  text: string;
}

/**
 * Formats transcript segments as one `[mm:ss] text` line per segment, for the manual
 * "Extract Questions" flow. The backend prompt uses these real per-segment timestamps
 * (rather than a client pre-computed turn boundary) as its primary signal for deciding
 * which related, closely-spaced questions to combine into a single item - see
 * `EXTRACT_QUESTIONS_JSON_INSTRUCTIONS` in `interview_commands.rs`.
 */
export function formatTimestampedWindow(segments: TimestampedSegment[]): string {
  return segments
    .filter(s => s.text.trim().length > 0)
    .map(s => `[${formatMmSs(s.audioStartTime)}] ${s.text.trim()}`)
    .join('\n');
}

function formatMmSs(totalSeconds: number): string {
  const total = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(total / 60).toString().padStart(2, '0');
  const secs = (total % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export interface MergeDetectedItemsOptions {
  now: number;
  attentionWindowMs: number;
  recentDuplicateWindowMs: number;
  maxHistory: number;
  createId: () => string;
}

/**
 * Folds newly-extracted items into the existing pending-question list.
 *
 * Guards against a specific corruption: `areQuestionsSimilar` treats a shorter text as
 * "similar" to a longer one it's a substring of (by design - it's what lets an `updates`
 * link find its target). But that same substring match can also fire on an ACCIDENTAL
 * partial re-detection - e.g. overlapping/duplicate re-transcription at a chunk boundary
 * producing just the tail of a question that's already fully captured. Blindly overwriting
 * `text` on any similarity match would silently shrink an already-correct pending question
 * back down to a fragment. An explicit `updates` link (the LLM had the pending text in view
 * and deliberately linked to it) is trusted even if shorter; a plain similarity match only
 * replaces the text if the new one is at least as long as what's already there.
 */
export function mergeDetectedItems(
  existing: DetectedQuestion[],
  items: ExtractedQuestionItem[],
  options: MergeDetectedItemsOptions
): DetectedQuestion[] {
  let next = [...existing];
  const { now, attentionWindowMs, recentDuplicateWindowMs, maxHistory, createId } = options;

  for (const item of items) {
    const trimmedText = item.text.trim();
    if (!trimmedText) continue;

    // Whitelist live match targets explicitly (rather than excluding 'answered') so a
    // manually- or auto-archived question can't be silently mutated/resurrected by a later
    // fuzzy-matched extraction hit - it's been deliberately moved out of the active flow.
    const isLiveTarget = (q: DetectedQuestion) => q.status === 'pending' || q.status === 'answering';
    const explicitUpdateIndex = item.updates
      ? next.findIndex(q => isLiveTarget(q) && areQuestionsSimilar(q.text, item.updates as string))
      : -1;
    const targetIndex = explicitUpdateIndex !== -1
      ? explicitUpdateIndex
      : next.findIndex(q => isLiveTarget(q) && areQuestionsSimilar(q.text, trimmedText));

    if (targetIndex !== -1) {
      const existingEntry = next[targetIndex];
      const isExplicitUpdate = explicitUpdateIndex !== -1;
      const shouldReplaceText = isExplicitUpdate || trimmedText.length >= existingEntry.text.length;

      next[targetIndex] = {
        ...existingEntry,
        text: shouldReplaceText ? trimmedText : existingEntry.text,
        updatedAt: now,
        attentionUntil: now + attentionWindowMs,
      };
      continue;
    }

    const isRecentDuplicate = next.some(q =>
      now - q.updatedAt <= recentDuplicateWindowMs &&
      areQuestionsSimilar(q.text, trimmedText)
    );
    if (isRecentDuplicate) continue;

    next = [
      {
        id: createId(),
        text: trimmedText,
        source: 'transcript',
        status: 'pending',
        createdAt: now,
        updatedAt: now,
        attentionUntil: now + attentionWindowMs,
      },
      ...next,
    ];
  }

  return next.slice(0, maxHistory);
}

/**
 * Splits detected questions into what the Current tab should show vs. History.
 *
 * Current is a single reverse-chronological question stream: status never changes a
 * question's position. Every unanswered live question stays until its attention window
 * expires, while only the newest `maxCurrentAnswered` answer-bearing questions remain.
 * Everything archived or beyond the answered cap moves to History.
 */
export function bucketDetectedQuestions(
  questions: DetectedQuestion[],
  maxCurrentAnswered = MAX_CURRENT_ANSWERED
): { current: DetectedQuestion[]; history: DetectedQuestion[] } {
  const isAnswerBearing = (q: DetectedQuestion) =>
    q.status === 'answered' || (q.status === 'answering' && Boolean(q.answer));
  const liveUnanswered = questions.filter(q =>
    q.status === 'pending' || (q.status === 'answering' && !q.answer)
  );
  const answeredByQuestionRecency = questions
    .filter(isAnswerBearing)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt);
  const archived = questions
    .filter(q => q.status === 'archived')
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt);

  const currentAnswered = answeredByQuestionRecency.slice(0, maxCurrentAnswered);
  const overflowAnswered = answeredByQuestionRecency.slice(maxCurrentAnswered);
  const currentIds = new Set([...liveUnanswered, ...currentAnswered].map(q => q.id));

  return {
    current: questions
      .filter(q => currentIds.has(q.id))
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt),
    history: [...overflowAnswered, ...archived].sort((a, b) => b.createdAt - a.createdAt),
  };
}

/**
 * Auto-archives any `pending` question whose countdown (`attentionUntil`) has passed without
 * being answered - it moves to History rather than being deleted, so nothing detected is
 * silently lost, it just stops competing for attention in Current. Returns the same array
 * reference when nothing changed, so callers can skip a `setState` on a no-op sweep.
 */
export function expirePendingQuestions(questions: DetectedQuestion[], now: number): DetectedQuestion[] {
  let changed = false;
  const next = questions.map(q => {
    if (q.status === 'pending' && q.attentionUntil <= now) {
      changed = true;
      return { ...q, status: 'archived' as const, updatedAt: now };
    }
    return q;
  });
  return changed ? next : questions;
}
