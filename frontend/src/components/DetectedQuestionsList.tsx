'use client';

import { Loader2, Sparkles, X } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import type { DetectedQuestion } from '@/types';

// Pending questions detected live from the transcript, rendered above the answered Q&A
// cards - click one to get a precise, direct answer to that specific question (instead of
// falling back to Ask's whole-transcript search); dismiss ones that are false positives.
interface DetectedQuestionsListProps {
  questions?: DetectedQuestion[];
}

export function DetectedQuestionsList({ questions }: DetectedQuestionsListProps) {
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion } = useTranscripts();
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
              <div className="bg-slate-950 px-3 py-2.5">
                <p className="text-sm font-medium leading-5 text-white">{q.text}</p>
              </div>
              <div className="px-3 py-2 md:px-4 md:py-3">
                <AiAnswerCard answer={q.answer} questionContext={q.text} />
              </div>
            </article>
          );
        }

        return (
          <div key={q.id} className="flex min-h-11 items-center gap-2 border-b border-slate-800 bg-slate-950 px-3 py-2">
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-white">{q.text}</p>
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
              onClick={() => dismissDetectedQuestion(q.id)}
              disabled={isAnswering}
              aria-label="Dismiss detected question"
              className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
