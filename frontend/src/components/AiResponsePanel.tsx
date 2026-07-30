'use client';

import { useEffect, useRef } from 'react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import { DetectedQuestionsList } from '@/components/DetectedQuestionsList';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

// Dedicated panel for Ask/screenshot answers, split out from the transcript view since
// answers may contain source code and deserve real space (~half the main window).
export function AiResponsePanel() {
  const { transcripts, isQuestionDetectionEnabled, setIsQuestionDetectionEnabled, detectedQuestions } = useTranscripts();
  const containerRef = useRef<HTMLDivElement>(null);

  const answers = transcripts.filter(t => t.kind === 'ai_answer');

  useEffect(() => {
    const el = containerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, [answers.length]);

  return (
    <div className="w-full bg-gray-50 flex flex-col overflow-y-auto" ref={containerRef}>
      <div className="sticky top-0 z-10 bg-gray-50 p-4 border-b border-gray-200 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-700">AI Responses</h2>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500">Detect Questions</span>
                <Switch
                  checked={isQuestionDetectionEnabled}
                  onCheckedChange={setIsQuestionDetectionEnabled}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>Continuously scans the transcript for questions while on - makes an AI call roughly every few seconds of speech.</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      <div className="flex-1 p-4 space-y-3 pb-64">
        <DetectedQuestionsList />

        {answers.length === 0 && detectedQuestions.length === 0 ? (
          <div className="text-sm text-gray-400 text-center mt-8">
            Use Ask or a screenshot to see answers here.
          </div>
        ) : (
          answers.map(a => (
            <AiAnswerCard key={a.id} questionContext={a.question_context} answer={a.text} />
          ))
        )}
      </div>
    </div>
  );
}
