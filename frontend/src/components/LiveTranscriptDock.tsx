'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Transcript } from '@/types';

interface LiveTranscriptDockProps {
  transcripts: Transcript[];
  isRecording: boolean;
}

function formatRecordingTime(seconds?: number): string {
  if (seconds === undefined) return '--:--';

  const totalSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;

  return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
    .toString()
    .padStart(2, '0')}`;
}

export function LiveTranscriptDock({ transcripts, isRecording }: LiveTranscriptDockProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const shouldFollowLatestRef = useRef(true);

  const readableTranscripts = useMemo(
    () => transcripts.filter(
      transcript => transcript.kind !== 'ai_answer' && transcript.text.trim().length > 0
    ),
    [transcripts]
  );
  const latestTranscript = readableTranscripts[readableTranscripts.length - 1];
  const hasTranscript = readableTranscripts.length > 0;

  useEffect(() => {
    if (!isExpanded || !shouldFollowLatestRef.current) return;

    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [isExpanded, readableTranscripts.length]);

  const handleTranscriptScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    shouldFollowLatestRef.current = distanceFromBottom < 48;
  };

  const toggleExpanded = () => {
    if (!hasTranscript) return;
    shouldFollowLatestRef.current = true;
    setIsExpanded(current => !current);
  };

  return (
    <section
      className="w-full max-w-4xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg shadow-slate-950/10"
      aria-label="Live transcript"
    >
      <div className="flex min-h-12 items-center gap-3 border-b border-slate-100 px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isRecording ? 'bg-emerald-500 ring-4 ring-emerald-500/10' : 'bg-slate-300'
            }`}
            aria-hidden="true"
          />
          <span className="text-xs tabular-nums text-slate-500">
            {hasTranscript
              ? `${readableTranscripts.length} ${readableTranscripts.length === 1 ? 'segment' : 'segments'}`
              : isRecording
                ? 'Listening…'
                : 'Ready when you are'}
          </span>
        </div>

        <button
          type="button"
          onClick={toggleExpanded}
          disabled={!hasTranscript}
          className="inline-flex h-11 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-slate-600 transition-colors duration-200 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-default disabled:opacity-40"
          aria-expanded={isExpanded}
          aria-controls="live-transcript-content"
        >
          {isExpanded ? 'Collapse' : 'Read transcript'}
          {isExpanded ? (
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {isExpanded ? (
        <div
          id="live-transcript-content"
          ref={scrollContainerRef}
          onScroll={handleTranscriptScroll}
          className="max-h-[min(42vh,26rem)] overflow-y-auto overscroll-contain px-4 py-3"
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
        >
          <div className="mx-auto flex max-w-3xl flex-col gap-1">
            {readableTranscripts.map((transcript, index) => {
              const isLatest = index === readableTranscripts.length - 1;

              return (
                <article
                  key={transcript.id}
                  className={`grid grid-cols-[3.25rem_minmax(0,1fr)] gap-3 rounded-lg px-2 py-2.5 ${
                    isLatest ? 'bg-blue-50/70' : ''
                  }`}
                >
                  <time className="pt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                    {formatRecordingTime(transcript.audio_start_time)}
                  </time>
                  <p className="text-[15px] leading-6 text-slate-800 [text-wrap:pretty]">
                    {transcript.text}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <div id="live-transcript-content">
          <button
            type="button"
            onClick={toggleExpanded}
            disabled={!hasTranscript}
            className="block min-h-11 w-full px-4 py-3 text-left transition-colors duration-200 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 disabled:cursor-default"
            aria-label={hasTranscript ? 'Expand live transcript' : undefined}
          >
            <p className="line-clamp-2 text-sm leading-5 text-slate-700 [text-wrap:pretty]">
              {isRecording
                ? latestTranscript?.text ?? 'Listening for speech…'
                : latestTranscript?.text ?? 'Live transcription will appear here.'}
            </p>
          </button>
        </div>
      )}
    </section>
  );
}
