'use client';

import { Loader2, X } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';

// Pending questions detected live from the transcript, rendered above the answered Q&A
// cards - click one to get a precise, direct answer to that specific question (instead of
// falling back to Ask's whole-transcript search); dismiss ones that are false positives.
export function DetectedQuestionsList() {
  const { detectedQuestions, answerDetectedQuestion, dismissDetectedQuestion } = useTranscripts();

  if (detectedQuestions.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      {detectedQuestions.map(q => {
        const isAnswering = q.status === 'answering';
        return (
          <div
            key={q.id}
            className="flex items-center gap-2 border border-dashed border-blue-300 bg-blue-50 rounded-lg p-3"
          >
            <button
              onClick={() => answerDetectedQuestion(q.id)}
              disabled={isAnswering}
              className="flex-1 text-left text-sm text-blue-900 disabled:cursor-wait disabled:opacity-70 hover:underline"
            >
              {q.text}
            </button>
            {isAnswering ? (
              <Loader2 size={16} className="animate-spin text-blue-500 shrink-0" />
            ) : (
              <button
                onClick={() => dismissDetectedQuestion(q.id)}
                aria-label="Dismiss detected question"
                className="shrink-0 text-blue-400 hover:text-blue-600 p-1"
              >
                <X size={14} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
