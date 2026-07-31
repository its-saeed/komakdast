import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { PermissionWarning } from '@/components/PermissionWarning';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Copy, GlobeIcon } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { usePermissionCheck } from '@/hooks/usePermissionCheck';
import { ModalType } from '@/hooks/useModalState';
import { useIsLinux } from '@/hooks/usePlatform';
import { useMemo } from 'react';

/**
 * TranscriptPanel Component
 *
 * Displays transcript content with controls for copying and language settings.
 * Uses TranscriptContext, ConfigContext, and RecordingStateContext internally.
 */

interface TranscriptPanelProps {
  // indicates stop-processing state for transcripts; derived from backend statuses.
  isProcessingStop: boolean;
  isStopping: boolean;
  showModal: (name: ModalType, message?: string) => void;
}

export function TranscriptPanel({
  isProcessingStop,
  isStopping,
  showModal
}: TranscriptPanelProps) {
  // Contexts
  const { transcripts, transcriptContainerRef, copyTranscript } = useTranscripts();
  const { transcriptModelConfig } = useConfig();
  const { isRecording, isPaused } = useRecordingState();
  const { checkPermissions, isChecking, hasSystemAudio, hasMicrophone } = usePermissionCheck();
  const isLinux = useIsLinux();

  // Convert transcripts to segments for virtualized view - AI answers now render in
  // their own dedicated AiResponsePanel, so this stays pure speech-to-text.
  const segments = useMemo(() =>
    transcripts
      .filter(t => t.kind !== 'ai_answer')
      .map(t => ({
        id: t.id,
        timestamp: t.audio_start_time ?? 0,
        endTime: t.audio_end_time,
        text: t.text,
        confidence: t.confidence,
        kind: t.kind,
        question_context: t.question_context,
      })),
    [transcripts]
  );

  return (
    <div ref={transcriptContainerRef} className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-white">
      {/* Title area - Sticky header */}
      <div className="z-10 border-b border-slate-200 bg-white px-5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-950">Transcription</h2>
            <p className="mt-0.5 text-xs text-slate-500">Live interviewer context</p>
          </div>
          <div className="flex items-center gap-2">
            <ButtonGroup>
              {transcripts?.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={copyTranscript}
                  title="Copy Transcript"
                  className="min-h-11"
                >
                  <Copy />
                  <span className="hidden md:inline">Copy</span>
                </Button>
              )}
              {transcriptModelConfig.provider === "localWhisper" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => showModal('languageSettings')}
                    title="Language"
                    className="min-h-11"
                  >
                    <GlobeIcon />
                    <span className="hidden md:inline">Language</span>
                  </Button>
              )}
            </ButtonGroup>
          </div>
        </div>
      </div>

      {/* Permission Warning - Not needed on Linux */}
      {!isRecording && !isChecking && !isLinux && (
        <div className="flex justify-center px-4 pt-4">
          <PermissionWarning
            hasMicrophone={hasMicrophone}
            hasSystemAudio={hasSystemAudio}
            onRecheck={checkPermissions}
            isRechecking={isChecking}
          />
        </div>
      )}

      <div className="min-h-0 flex-1">
        <div className="mx-auto h-full w-full max-w-5xl">
          <VirtualizedTranscriptView
            segments={segments}
            isRecording={isRecording}
            isPaused={isPaused}
            isProcessing={isProcessingStop}
            isStopping={isStopping}
            enableStreaming={isRecording}
            showConfidence={true}
          />
        </div>
      </div>
    </div>
  );
}
