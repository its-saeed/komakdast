'use client';

import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import { DetectedQuestionsList } from '@/components/DetectedQuestionsList';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Loader2, ListChecks, MessageCircleQuestion, Settings2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { bucketDetectedQuestions } from '@/lib/question-extraction';

// AI-first workspace for detected, manually requested, and screenshot-generated answers.
export function AiResponsePanel() {
  const { transcripts, extractQuestionsNow, isExtracting, detectedQuestions } = useTranscripts();
  const answers = transcripts.filter(t => t.kind === 'ai_answer');
  const attachedAnswerIds = new Set(
    detectedQuestions.map(question => question.answerTranscriptId).filter(Boolean)
  );
  const standaloneAnswers = answers
    .filter(answer => !attachedAnswerIds.has(answer.id))
    .slice()
    .reverse();
  // Current: every pending/answering question (each with its own countdown) plus the 3 most
  // recently answered; everything else (archived, or answered beyond the 3 most recent)
  // lives in History. See bucketDetectedQuestions for the exact rule.
  const { current: currentQuestions, history: historyQuestions } = bucketDetectedQuestions(detectedQuestions);
  const currentStandaloneAnswer = currentQuestions.length === 0 ? standaloneAnswers[0] : null;
  const previousStandaloneAnswers = currentStandaloneAnswer
    ? standaloneAnswers.slice(1)
    : standaloneAnswers;
  const historyCount = historyQuestions.length + previousStandaloneAnswers.length;

  return (
    <Tabs defaultValue="current" className="flex h-full min-h-0 w-full flex-col bg-white">
      <div
        className="flex min-h-10 items-center justify-between gap-3 border-b border-slate-200 bg-white px-3 py-1.5"
        role="toolbar"
        aria-label="Interview copilot tools"
      >
        <div className="flex items-center gap-2">
          <MessageCircleQuestion className="h-3.5 w-3.5 text-blue-600" aria-hidden="true" />
          <h1 className="text-xs font-semibold text-slate-950">Interview copilot</h1>
        </div>
        <TabsList className="h-7 bg-slate-100 p-0.5">
          <TabsTrigger className="h-6 px-2.5 py-0 text-xs" value="current">
            Current
          </TabsTrigger>
          <TabsTrigger className="h-6 gap-1 px-2.5 py-0 text-xs" value="history">
            History
            {historyCount > 0 && (
              <span className="rounded-full bg-slate-200 px-1.5 text-[10px] tabular-nums text-slate-600">
                {historyCount}
              </span>
            )}
          </TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-1.5">
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  onClick={() => { void extractQuestionsNow(); }}
                  disabled={isExtracting}
                >
                  {isExtracting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Extract Questions
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Sends everything said since the last extraction to the interview model in one pass, so related follow-up questions are grouped together.</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <Link
            href="/settings"
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            Settings
          </Link>
        </div>
      </div>

      <TabsContent value="current" className="mt-0 min-h-0 flex-1 overflow-y-auto bg-white">
        {currentQuestions.length > 0 && <DetectedQuestionsList questions={currentQuestions} />}

        {currentStandaloneAnswer && (
          <article className="border-b border-slate-200 bg-white">
            {currentStandaloneAnswer.question_context && (
              <div className="bg-slate-950 px-3 py-2.5">
                <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">
                  {currentStandaloneAnswer.question_context}
                </p>
              </div>
            )}
            <div className="px-3 py-2 md:px-4 md:py-3">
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
              <h2 className="text-sm font-semibold text-slate-900">Listening for the next question</h2>
              <p className="mt-1 text-sm leading-6 text-slate-500">AI answers will appear here.</p>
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
                  <article key={answer.id} className="border-b border-slate-200 bg-white">
                    {answer.question_context && (
                      <div className="bg-slate-950 px-3 py-2.5">
                        <p className="max-w-[70ch] text-sm font-medium leading-snug text-white">
                          {answer.question_context}
                        </p>
                      </div>
                    )}
                    <div className="px-3 py-2 md:px-4 md:py-3">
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
