'use client';

import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import { DetectedQuestionsList } from '@/components/DetectedQuestionsList';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { MessageCircleQuestion, Settings2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

// AI-first workspace for detected, manually requested, and screenshot-generated answers.
export function AiResponsePanel() {
  const { transcripts, isQuestionDetectionEnabled, setIsQuestionDetectionEnabled, detectedQuestions } = useTranscripts();
  const answers = transcripts.filter(t => t.kind === 'ai_answer');
  const attachedAnswerIds = new Set(
    detectedQuestions.map(question => question.answerTranscriptId).filter(Boolean)
  );
  const standaloneAnswers = answers
    .filter(answer => !attachedAnswerIds.has(answer.id))
    .slice()
    .reverse();
  const currentQuestion = detectedQuestions[0];
  const previousQuestions = detectedQuestions.slice(1);
  const currentStandaloneAnswer = currentQuestion ? null : standaloneAnswers[0];
  const previousStandaloneAnswers = currentStandaloneAnswer
    ? standaloneAnswers.slice(1)
    : standaloneAnswers;
  const historyCount = previousQuestions.length + previousStandaloneAnswers.length;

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
                <div className="flex h-7 items-center gap-2 rounded-lg px-2 text-xs font-medium text-slate-600 hover:bg-slate-50">
                  <span>Question detection</span>
                  <Switch
                    checked={isQuestionDetectionEnabled}
                    onCheckedChange={setIsQuestionDetectionEnabled}
                    aria-label="Automatically detect interview questions"
                  />
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p>Rules filter the transcript first. Ambiguous prompts use the configured interview model.</p>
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
        {currentQuestion && <DetectedQuestionsList questions={[currentQuestion]} />}

        {currentStandaloneAnswer && (
          <article className="border-b border-slate-200 bg-white">
            {currentStandaloneAnswer.question_context && (
              <div className="bg-slate-950 px-3 py-2.5">
                <p className="text-sm font-medium leading-5 text-white">
                  {currentStandaloneAnswer.question_context}
                </p>
              </div>
            )}
            <div className="px-3 py-2 md:px-4 md:py-3">
              <AiAnswerCard answer={currentStandaloneAnswer.text} questionContext={currentStandaloneAnswer.question_context} />
            </div>
          </article>
        )}

        {!currentQuestion && !currentStandaloneAnswer ? (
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
            <DetectedQuestionsList questions={previousQuestions} />
            {previousStandaloneAnswers.length > 0 && (
              <section aria-label="AI responses">
                {previousStandaloneAnswers.map(answer => (
                  <article key={answer.id} className="border-b border-slate-200 bg-white">
                    {answer.question_context && (
                      <div className="bg-slate-950 px-3 py-2.5">
                        <p className="text-sm font-medium leading-5 text-white">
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
