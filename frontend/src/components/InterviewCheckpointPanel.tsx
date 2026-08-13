'use client';

import { AiAnswerCard } from '@/components/AiAnswerCard';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { CheckCircle2, FileText, Loader2, RefreshCw, Sparkles } from 'lucide-react';

export function InterviewCheckpointPanel() {
  const {
    interviewCheckpoint,
    isGeneratingCheckpoint,
    generateInterviewCheckpoint,
    answerCheckpointQuestion,
  } = useTranscripts();

  if (!interviewCheckpoint) {
    return (
      <div className="flex min-h-64 items-center justify-center px-4 text-center">
        <div className="max-w-sm">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
            <FileText className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="text-sm font-semibold text-slate-900">No checkpoint yet</h2>
          <p className="mt-1 text-sm leading-6 text-slate-500">
            Summarize the interview so far to review the discussion and answer any earlier question.
          </p>
          <button
            type="button"
            onClick={() => void generateInterviewCheckpoint()}
            disabled={isGeneratingCheckpoint}
            className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-violet-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2 disabled:opacity-60"
          >
            {isGeneratingCheckpoint ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {isGeneratingCheckpoint ? 'Summarizing…' : 'Summarize so far'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 px-3 py-4" aria-live="polite">
      <section className="overflow-hidden rounded-xl border border-violet-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-violet-100 bg-violet-50 px-4 py-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-violet-700">Interview checkpoint</p>
            <p className="mt-0.5 text-xs text-slate-500">
              {interviewCheckpoint.questions.length} distinct {interviewCheckpoint.questions.length === 1 ? 'question' : 'questions'} found
            </p>
          </div>
          <button
            type="button"
            onClick={() => void generateInterviewCheckpoint()}
            disabled={isGeneratingCheckpoint}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-violet-200 bg-white px-3 text-xs font-medium text-violet-800 transition-colors hover:bg-violet-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:opacity-60"
          >
            {isGeneratingCheckpoint ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {isGeneratingCheckpoint ? 'Refreshing…' : 'Regenerate'}
          </button>
        </div>
        <div className="px-4 py-4 md:px-5">
          <AiAnswerCard answer={interviewCheckpoint.summary || 'No discussion summary was returned.'} embedded />
        </div>
      </section>

      <section aria-labelledby="checkpoint-questions-heading">
        <div className="mb-2 flex items-center gap-2 px-1">
          <CheckCircle2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <h2 id="checkpoint-questions-heading" className="text-xs font-semibold uppercase tracking-[0.1em] text-slate-600">
            Questions so far
          </h2>
        </div>

        {interviewCheckpoint.questions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
            No new interview questions were found for this checkpoint.
          </div>
        ) : (
          <ol className="space-y-2">
            {interviewCheckpoint.questions.map((question, index) => {
              const isAnswering = question.status === 'answering';
              return (
                <li key={question.id}>
                  <article className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                    <div className="flex flex-col gap-3 bg-slate-950 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 gap-3">
                        <span className="mt-0.5 text-xs font-semibold tabular-nums text-slate-500">{String(index + 1).padStart(2, '0')}</span>
                        <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">{question.text}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void answerCheckpointQuestion(question.id)}
                        disabled={isAnswering}
                        className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-60"
                      >
                        {isAnswering ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : question.answer ? (
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {isAnswering ? 'Answering…' : question.answer ? 'Answer again' : 'Answer'}
                      </button>
                    </div>
                    {question.answer && (
                      <div className="px-4 py-4 md:px-5">
                        <AiAnswerCard answer={question.answer} embedded isStreaming={isAnswering} />
                      </div>
                    )}
                    {isAnswering && !question.answer && (
                      <div className="flex items-center gap-2 px-5 py-4 text-sm text-slate-500">
                        <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                        Preparing an interview-ready answer…
                      </div>
                    )}
                  </article>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
