'use client';

import { useEffect, useState } from 'react';
import { Archive, Loader2, Sparkles, X } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import type { DetectedQuestion } from '@/types';

// Pending questions detected live from the transcript, rendered above the answered Q&A
// cards - click one to get a precise, direct answer to that specific question (instead of
// falling back to Ask's whole-transcript search); discard ones that are false positives, or
// archive (pending or answered) to move it to History without deleting it.
interface DetectedQuestionsListProps {
  questions?: DetectedQuestion[];
}

// Ticks its own re-render once a second so only rows with a live countdown re-render, not
// the whole list. Shows remaining whole seconds until attentionUntil, shifting color as it
// runs low; renders nothing once expired (the expiry sweep in TranscriptContext will have
// already moved the question to History by the next tick or two).
function CountdownBadge({ attentionUntil }: { attentionUntil: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const remainingSeconds = Math.max(0, Math.round((attentionUntil - now) / 1000));
  if (remainingSeconds <= 0) return null;

  const colorClass = remainingSeconds <= 5
    ? 'text-red-400'
    : remainingSeconds <= 10
      ? 'text-amber-400'
      : 'text-slate-400';

  return (
    <span className={`text-xs font-medium tabular-nums ${colorClass}`} aria-label={`${remainingSeconds} seconds until this question auto-archives`}>
      {remainingSeconds}s
    </span>
  );
}

export function DetectedQuestionsList({ questions }: DetectedQuestionsListProps) {
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion, archiveDetectedQuestion } = useTranscripts();
  const visibleQuestions = questions ?? detectedQuestions;

  if (visibleQuestions.length === 0) {
    return null;
  }

  return (
    <div aria-live="polite">
      {visibleQuestions.map((q) => {
        const isAnswering = q.status === 'answering';

        if (q.answer) {
          return (
            <article key={q.id} className="border-b border-slate-200 bg-white">
              <div className="flex items-start gap-2 bg-slate-950 px-3 py-2.5">
                <p className="min-w-0 max-w-[70ch] flex-1 text-sm font-medium leading-snug text-white">{q.text}</p>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => archiveDetectedQuestion(q.id)}
                    aria-label="Archive question"
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissDetectedQuestion(q.id)}
                    aria-label="Discard question"
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div className="px-3 py-2 md:px-4 md:py-3">
                <AiAnswerCard answer={q.answer} questionContext={q.text} />
              </div>
            </article>
          );
        }

        // Question text and the action row are stacked (not squeezed into one line) so a
        // long or multi-part question always wraps in full instead of getting cut off.
        return (
          <div key={q.id} className="border-b border-slate-800 bg-slate-950 px-3 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 max-w-[70ch] flex-1 text-sm font-medium leading-snug text-white">{q.text}</p>
              {q.status === 'pending' && (
                <div className="shrink-0 pt-0.5">
                  <CountdownBadge attentionUntil={q.attentionUntil} />
                </div>
              )}
            </div>
            <div className="mt-2 flex items-center justify-end gap-1.5">
              {isAnswering ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-300" aria-hidden="true" />
                  Preparing answer…
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void answerDetectedQuestion(q.id)}
                  aria-label={`Ask AI to answer: ${q.text}`}
                  className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Answer
                </button>
              )}
              <button
                type="button"
                onClick={() => archiveDetectedQuestion(q.id)}
                disabled={isAnswering}
                aria-label="Archive question"
                className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40"
              >
                <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => dismissDetectedQuestion(q.id)}
                disabled={isAnswering}
                aria-label="Discard question"
                className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
