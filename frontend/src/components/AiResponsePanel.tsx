'use client';

import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import { DetectedQuestionsList } from '@/components/DetectedQuestionsList';
import { MessageCircleQuestion, Settings2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketDetectedQuestions } from '@/lib/question-extraction';

// AI-first workspace for detected, manually requested, and screenshot-generated answers.
export function AiResponsePanel() {
  const { transcripts, detectedQuestions } = useTranscripts();
  const answers = transcripts.filter(t => t.kind === 'ai_answer');
  const attachedAnswerIds = new Set(
    detectedQuestions.map(question => question.answerTranscriptId).filter(Boolean)
  );
  const standaloneAnswers = answers
    .filter(answer => !attachedAnswerIds.has(answer.id))
    .slice()
    .reverse();
  // Current is one newest-question-first stream, independent of answer state. Unanswered
  // questions stay for their attention window; the three newest answered questions remain.
  const { current: currentQuestions, history: historyQuestions } = bucketDetectedQuestions(detectedQuestions);
  const currentStandaloneAnswer = currentQuestions.length === 0 ? standaloneAnswers[0] : null;
  const previousStandaloneAnswers = currentStandaloneAnswer
    ? standaloneAnswers.slice(1)
    : standaloneAnswers;
  const historyCount = historyQuestions.length + previousStandaloneAnswers.length;

  return (
    <Tabs defaultValue="current" className="flex h-full min-h-0 w-full flex-col bg-white">
      <div
        className="grid min-h-12 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-slate-200 bg-white px-3 py-1.5"
        role="toolbar"
        aria-label="Interview copilot tools"
      >
        <div className="flex items-center gap-2">
          <MessageCircleQuestion className="h-4 w-4 text-blue-600" aria-hidden="true" />
          <h1 className="text-sm font-semibold text-slate-950">Interview copilot</h1>
        </div>
        <TabsList className="h-9 bg-slate-100 p-1">
          <TabsTrigger className="h-7 px-3 py-0 text-xs" value="current">
            Current
          </TabsTrigger>
          <TabsTrigger className="h-7 gap-1 px-3 py-0 text-xs" value="history">
            History
            {historyCount > 0 && (
              <span className="rounded-full bg-slate-200 px-1.5 text-[10px] tabular-nums text-slate-600">
                {historyCount}
              </span>
            )}
          </TabsTrigger>
        </TabsList>
        <div className="flex items-center justify-end gap-1.5">
          <Link
            href="/settings"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            Settings
          </Link>
        </div>
      </div>

      <TabsContent value="current" className="mt-0 min-h-0 flex-1 overflow-y-auto bg-white">
        {currentQuestions.length > 0 && <DetectedQuestionsList questions={currentQuestions} />}

        {currentStandaloneAnswer && (
          <article className="mx-auto my-3 w-[calc(100%-1.5rem)] max-w-4xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {currentStandaloneAnswer.question_context && (
              <div className="bg-slate-950 px-3 py-2.5">
                <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">
                  {currentStandaloneAnswer.question_context}
                </p>
              </div>
            )}
            <div className="px-4 py-3 md:px-5 md:py-4">
              <AiAnswerCard answer={currentStandaloneAnswer.text} questionContext={currentStandaloneAnswer.question_context} />
            </div>
          </article>
        )}

        {currentQuestions.length === 0 && !currentStandaloneAnswer ? (
          <div className="flex min-h-64 items-center justify-center bg-white px-4 text-center">
            <div className="max-w-sm">
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                <Sparkles className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-sm font-semibold text-slate-900">Ready for the next question</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">Use Extract latest questions below when the interviewer finishes speaking.</p>
            </div>
          </div>
        ) : null}
      </TabsContent>

      <TabsContent value="history" className="mt-0 min-h-0 flex-1 overflow-y-auto bg-white">
        {historyCount === 0 ? (
          <div className="flex min-h-48 items-center justify-center px-4 text-center text-sm text-slate-500">
            Previous questions and answers will appear here.
          </div>
        ) : (
          <>
            <DetectedQuestionsList questions={historyQuestions} />
            {previousStandaloneAnswers.length > 0 && (
              <section aria-label="AI responses">
                {previousStandaloneAnswers.map(answer => (
                  <article key={answer.id} className="mx-auto my-3 w-[calc(100%-1.5rem)] max-w-4xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                    {answer.question_context && (
                      <div className="bg-slate-950 px-3 py-2.5">
                        <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">
                          {answer.question_context}
                        </p>
                      </div>
                    )}
                    <div className="px-4 py-3 md:px-5 md:py-4">
                      <AiAnswerCard answer={answer.text} questionContext={answer.question_context} />
                    </div>
                  </article>
                ))}
              </section>
            )}
          </>
        )}
      </TabsContent>
    </Tabs>
  );
}
