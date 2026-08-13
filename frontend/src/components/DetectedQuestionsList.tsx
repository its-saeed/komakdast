'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Paperclip, RefreshCw, Sparkles, X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { DetectedQuestion } from '@/types';

interface DetectedQuestionsListProps {
  questions?: DetectedQuestion[];
}

function CountdownBadge({ attentionUntil }: { attentionUntil: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const remainingSeconds = Math.max(0, Math.round((attentionUntil - now) / 1000));
  if (remainingSeconds <= 0) return null;

  return (
    <span
      className="text-xs tabular-nums text-slate-400"
      aria-label={`${remainingSeconds} seconds until this unanswered question moves to history`}
    >
      {remainingSeconds}s
    </span>
  );
}

export function DetectedQuestionsList({ questions }: DetectedQuestionsListProps) {
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion } = useTranscripts();
  const [resumeContent, setResumeContent] = useState<string | null>(null);

  useEffect(() => {
    invoke<{ resume_content: string | null }>('api_get_interview_settings')
      .then((settings) => setResumeContent(settings.resume_content ?? null))
      .catch((error) => console.error('Failed to load resume setting:', error));
  }, []);

  const visibleQuestions = questions ?? detectedQuestions;
  const newestAnsweredId = visibleQuestions.find(question => Boolean(question.answer))?.id ?? null;
  const [expandedAnswerId, setExpandedAnswerId] = useState<string | null>(newestAnsweredId);

  useEffect(() => {
    if (newestAnsweredId) setExpandedAnswerId(newestAnsweredId);
  }, [newestAnsweredId]);

  if (visibleQuestions.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-2 px-3 py-3" aria-live="polite">
      {visibleQuestions.map((question) => {
        const isAnswering = question.status === 'answering';
        const hasAnswer = Boolean(question.answer);
        const isExpanded = hasAnswer && expandedAnswerId === question.id;

        return (
          <article
            key={question.id}
            className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
          >
            <div className="flex flex-col gap-2 bg-slate-950 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">
                  {question.text}
                </p>
                {question.status === 'pending' && (
                  <div className="mt-1">
                    <CountdownBadge attentionUntil={question.attentionUntil} />
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {hasAnswer ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setExpandedAnswerId(question.id);
                        void answerDetectedQuestion(question.id);
                      }}
                      disabled={isAnswering}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-60"
                      aria-label={`Ask AI to answer again: ${question.text}`}
                    >
                      {isAnswering ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {isAnswering ? 'Asking…' : 'Ask again'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedAnswerId(isExpanded ? null : question.id)}
                      className="grid h-9 w-9 place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      aria-label={isExpanded ? 'Collapse answer' : 'Expand answer'}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </>
                ) : isAnswering ? (
                  <span className="inline-flex h-9 items-center gap-1.5 px-2 text-xs text-slate-300">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-300" aria-hidden="true" />
                    Preparing answer…
                  </span>
                ) : (
                  <>
                    <div className="inline-flex h-9">
                      <button
                        type="button"
                        onClick={() => void answerDetectedQuestion(question.id)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-l-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                        aria-label={`Ask AI to answer: ${question.text}`}
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        Answer
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="inline-flex h-9 items-center rounded-r-md border-l border-blue-500 bg-blue-600 px-1.5 text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                            aria-label={`More answer options for: ${question.text}`}
                          >
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            disabled={!resumeContent}
                            onClick={() => void answerDetectedQuestion(question.id, resumeContent ?? undefined)}
                          >
                            <Paperclip className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                            Answer with Resume
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <button
                      type="button"
                      onClick={() => dismissDetectedQuestion(question.id)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md border border-red-400/40 px-2.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-400/10 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                      aria-label={`Discard question: ${question.text}`}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Discard
                    </button>
                  </>
                )}
              </div>
            </div>

            {isExpanded && question.answer && (
              <div className="px-4 py-3 md:px-5 md:py-4">
                <AiAnswerCard
                  answer={question.answer}
                  isStreaming={isAnswering && !question.refinement}
                  answerSuggestions={question.refinement ? [] : question.answerSuggestions}
                  suggestionsDisabled={isAnswering}
                  onSuggestion={(instruction) => void answerDetectedQuestion(question.id, undefined, instruction)}
                />
                {question.refinement && (
                  <section className="mt-5 rounded-r-lg border-l-2 border-blue-300 bg-blue-50/60 px-4 py-3" aria-label="Improved answer">
                    <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-blue-700">
                      Improved answer
                    </p>
                    <p className="mb-3 max-w-[70ch] text-sm font-semibold leading-snug text-slate-900">
                      {question.refinement.instruction}
                    </p>
                    <AiAnswerCard
                      answer={question.refinement.answer}
                      embedded
                      isStreaming={isAnswering}
                      answerSuggestions={question.refinement.suggestions}
                      suggestionsDisabled={isAnswering}
                      onSuggestion={(instruction) => void answerDetectedQuestion(question.id, undefined, instruction)}
                    />
                  </section>
                )}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
