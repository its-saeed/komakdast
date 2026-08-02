'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode, MutableRefObject } from 'react';
import { Transcript, TranscriptUpdate, DetectedQuestion } from '@/types';
import { toast } from 'sonner';
import { useRecordingState } from './RecordingStateContext';
import { useInterviewSession } from './InterviewSessionContext';
import { transcriptService } from '@/services/transcriptService';
import { recordingService } from '@/services/recordingService';
import { indexedDBService } from '@/services/indexedDBService';
import { invoke } from '@tauri-apps/api/core';
import {
  areQuestionsSimilar,
  assessQuestionCandidate,
  getStrongQuestionCandidates,
  mergeQuestionContinuation,
  preferCompleteQuestionText,
  shouldHoldQuestionCandidate,
} from '@/lib/question-detection';

interface TranscriptContextType {
  transcripts: Transcript[];
  transcriptsRef: MutableRefObject<Transcript[]>
  addTranscript: (update: TranscriptUpdate) => void;
  copyTranscript: () => void;
  flushBuffer: () => void;
  transcriptContainerRef: React.RefObject<HTMLDivElement>;
  meetingTitle: string;
  setMeetingTitle: (title: string) => void;
  clearTranscripts: () => void;
  currentMeetingId: string | null;
  markMeetingAsSaved: () => Promise<void>;
  askInterviewQuestion: () => Promise<void>;
  answerFromScreenshot: (imageBase64: string) => Promise<void>;
  getCondensedTranscriptForRecap: () => string | null;
  isQuestionDetectionEnabled: boolean;
  setIsQuestionDetectionEnabled: (value: boolean) => void;
  detectedQuestions: DetectedQuestion[];
  answerDetectedQuestion: (id: string) => Promise<void>;
  dismissDetectedQuestion: (id: string) => void;
}

interface InterviewAnswerResult {
  question_context: string;
  answer: string;
}

// Once accumulated unsummarized raw transcript text crosses this size, the older portion
// is folded into a rolling summary in the background so Ask/screenshot context (and,
// later, the Interview Recap) doesn't rely on blindly truncating a long transcript.
const ROLLING_SUMMARY_THRESHOLD_CHARS = 8_000;

// Live question detection: how often to check for new questions while enabled and recording,
// the minimum increment size worth extracting from (short utterances rarely contain a full
// question), and a cap on pending (unanswered) detected questions kept at once.
const QUESTION_EXTRACTION_INTERVAL_MS = 1500;
const MIN_EXTRACT_CHARS = 12;
const MAX_QUESTION_HISTORY = 12;
const QUESTION_ATTENTION_WINDOW_MS = 10_000;
const RECENT_DUPLICATE_WINDOW_MS = 90_000;

const TranscriptContext = createContext<TranscriptContextType | undefined>(undefined);

export function TranscriptProvider({ children }: { children: ReactNode }) {
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const [meetingTitle, setMeetingTitle] = useState('+ New Interview');
  const [currentMeetingId, setCurrentMeetingId] = useState<string | null>(null);

  // Recording state context - provides backend-synced state
  const recordingState = useRecordingState();
  // Session-scoped role/context picked in the New Interview setup flow
  const { rolePrompt, sessionContext, clearSession } = useInterviewSession();

  // Refs for transcript management
  const transcriptsRef = useRef<Transcript[]>(transcripts);
  const isUserAtBottomRef = useRef<boolean>(true);
  const transcriptContainerRef = useRef<HTMLDivElement>(null);
  const finalFlushRef = useRef<(() => void) | null>(null);

  // Rolling summary state for long interviews: rollingSummaryRef holds the condensed
  // summary of everything folded in so far, rollingSummaryCursorRef tracks the highest
  // real-transcript sequence_id already folded into it (raw text after this cursor is
  // still sent verbatim). Both are session-scoped, in-memory only - reset on clearTranscripts().
  const rollingSummaryRef = useRef<string | null>(null);
  const rollingSummaryCursorRef = useRef<number>(0);
  const isSummarizingRef = useRef<boolean>(false);

  // Live question detection state: separate cursor/guard/interval from rolling summary above,
  // since extraction runs on its own fixed cadence rather than a size threshold.
  const [isQuestionDetectionEnabled, setIsQuestionDetectionEnabled] = useState(true);
  const [detectedQuestions, setDetectedQuestions] = useState<DetectedQuestion[]>([]);
  const detectedQuestionsRef = useRef<DetectedQuestion[]>([]);
  const lastExtractedSequenceIdRef = useRef<number>(0);
  const isExtractingRef = useRef<boolean>(false);
  const extractionIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Keep ref updated with current transcripts
  useEffect(() => {
    transcriptsRef.current = transcripts;
  }, [transcripts]);

  useEffect(() => {
    detectedQuestionsRef.current = detectedQuestions;
  }, [detectedQuestions]);

  // Smart auto-scroll: Track user scroll position
  useEffect(() => {
    const handleScroll = () => {
      const container = transcriptContainerRef.current;
      if (!container) return;

      const { scrollTop, scrollHeight, clientHeight } = container;
      const isAtBottom = scrollTop + clientHeight >= scrollHeight - 10; // 10px tolerance
      isUserAtBottomRef.current = isAtBottom;
    };

    const container = transcriptContainerRef.current;
    if (container) {
      container.addEventListener('scroll', handleScroll);
      return () => container.removeEventListener('scroll', handleScroll);
    }
  }, []);

  // Auto-scroll when transcripts change (only if user is at bottom)
  useEffect(() => {
    // Only auto-scroll if user was at the bottom before new content
    if (isUserAtBottomRef.current && transcriptContainerRef.current) {
      // Wait for Framer Motion animation to complete (150ms) before scrolling
      // This ensures scrollHeight includes the full rendered height of the new transcript
      const scrollTimeout = setTimeout(() => {
        const container = transcriptContainerRef.current;
        if (container) {
          container.scrollTo({
            top: container.scrollHeight,
            behavior: 'smooth'
          });
        }
      }, 150); // Match Framer Motion transition duration

      return () => clearTimeout(scrollTimeout);
    }
  }, [transcripts]);

  // Initialize IndexedDB and listen for recording-started/stopped events
  useEffect(() => {
    let unlistenRecordingStarted: (() => void) | undefined;
    let unlistenRecordingStopped: (() => void) | undefined;

    const setupRecordingListeners = async () => {
      try {
        // Initialize IndexedDB
        await indexedDBService.init();

        // Listen for recording-started event
        unlistenRecordingStarted = await recordingService.onRecordingStarted(async () => {
          try {
            // Generate unique meeting ID
            const meetingId = `meeting-${Date.now()}`;
            setCurrentMeetingId(meetingId);

            // Store in sessionStorage as fallback for markMeetingAsSaved
            sessionStorage.setItem('indexeddb_current_meeting_id', meetingId);
            console.log('[Recording Started] 💾 IndexedDB meeting ID stored:', meetingId);

            // Get meeting name
            const meetingName = await recordingService.getRecordingMeetingName();

            // Use a better fallback that matches the backend's naming pattern
            const effectiveTitle = meetingName || `Meeting ${new Date().toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-')}`;

            // Initialize meeting metadata in IndexedDB
            await indexedDBService.saveMeetingMetadata({
              meetingId,
              title: effectiveTitle,
              startTime: Date.now(),
              lastUpdated: Date.now(),
              transcriptCount: 0,
              savedToSQLite: false,
              folderPath: undefined // Will update shortly
            });

            // Synchronize meeting title to state (fixes tray stop title issue)
            setMeetingTitle(effectiveTitle);

            // Fetch folder path from backend and update metadata
            // This ensures folder path is persisted even if app crashes
            try {
              const { invoke } = await import('@tauri-apps/api/core');
              const folderPath = await invoke<string>('get_meeting_folder_path');
              if (folderPath) {
                const metadata = await indexedDBService.getMeetingMetadata(meetingId);
                if (metadata) {
                  metadata.folderPath = folderPath;
                  await indexedDBService.saveMeetingMetadata(metadata);
                }
              }
            } catch (error) {
              // Non-fatal - will be set on stop if recording completes normally
            }
          } catch (error) {
            console.error('Failed to initialize meeting in IndexedDB:', error);
          }
        });

        // Listen for recording-stopped event
        unlistenRecordingStopped = await recordingService.onRecordingStopped(async (payload) => {
          try {
            if (currentMeetingId) {
              // Update folder path in IndexedDB
              const metadata = await indexedDBService.getMeetingMetadata(currentMeetingId);

              if (metadata && payload.folder_path) {
                metadata.folderPath = payload.folder_path;
                await indexedDBService.saveMeetingMetadata(metadata);
              }
            }
          } catch (error) {
            console.error('Failed to update meeting metadata on stop:', error);
          }
        });
      } catch (error) {
        console.error('Failed to setup recording listeners:', error);
      }
    };

    setupRecordingListeners();

    return () => {
      if (unlistenRecordingStarted) {
        unlistenRecordingStarted();
        console.log('🧹 Recording started listener cleaned up');
      }
      if (unlistenRecordingStopped) {
        unlistenRecordingStopped();
        console.log('🧹 Recording stopped listener cleaned up');
      }
    };
  }, [currentMeetingId]);

  // Main transcript buffering logic with sequence_id ordering
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    let transcriptCounter = 0;
    let transcriptBuffer = new Map<number, Transcript>();
    let lastProcessedSequence = 0;
    let processingTimer: NodeJS.Timeout | undefined;

    const processBufferedTranscripts = (forceFlush = false) => {
      const sortedTranscripts: Transcript[] = [];

      // Process all available sequential transcripts
      let nextSequence = lastProcessedSequence + 1;
      while (transcriptBuffer.has(nextSequence)) {
        const bufferedTranscript = transcriptBuffer.get(nextSequence)!;
        sortedTranscripts.push(bufferedTranscript);
        transcriptBuffer.delete(nextSequence);
        lastProcessedSequence = nextSequence;
        nextSequence++;
      }

      // Add any buffered transcripts that might be out of order
      const now = Date.now();
      const staleThreshold = 100;  // 100ms safety net only (serial workers = sequential order)
      const recentThreshold = 0;    // Show immediately - no delay needed with serial processing
      const staleTranscripts: Transcript[] = [];
      const recentTranscripts: Transcript[] = [];
      const forceFlushTranscripts: Transcript[] = [];

      for (const [sequenceId, transcript] of transcriptBuffer.entries()) {
        if (forceFlush) {
          // Force flush mode: process ALL remaining transcripts regardless of timing
          forceFlushTranscripts.push(transcript);
          transcriptBuffer.delete(sequenceId);
          console.log(`Force flush: processing transcript with sequence_id ${sequenceId}`);
        } else {
          const transcriptAge = now - parseInt(transcript.id.split('-')[0]);
          if (transcriptAge > staleThreshold) {
            // Process stale transcripts (>100ms old - safety net)
            staleTranscripts.push(transcript);
            transcriptBuffer.delete(sequenceId);
          } else if (transcriptAge >= recentThreshold) {
            // Process immediately (0ms threshold with serial workers)
            recentTranscripts.push(transcript);
            transcriptBuffer.delete(sequenceId);
            console.log(`Processing transcript with sequence_id ${sequenceId}, age: ${transcriptAge}ms`);
          }
        }
      }

      // Sort both stale and recent transcripts by chunk_start_time, then by sequence_id
      const sortTranscripts = (transcripts: Transcript[]) => {
        return transcripts.sort((a, b) => {
          const chunkTimeDiff = (a.chunk_start_time || 0) - (b.chunk_start_time || 0);
          if (chunkTimeDiff !== 0) return chunkTimeDiff;
          return (a.sequence_id || 0) - (b.sequence_id || 0);
        });
      };

      const sortedStaleTranscripts = sortTranscripts(staleTranscripts);
      const sortedRecentTranscripts = sortTranscripts(recentTranscripts);
      const sortedForceFlushTranscripts = sortTranscripts(forceFlushTranscripts);

      const allNewTranscripts = [...sortedTranscripts, ...sortedRecentTranscripts, ...sortedStaleTranscripts, ...sortedForceFlushTranscripts];

      if (allNewTranscripts.length > 0) {
        setTranscripts(prev => {
          // Create a set of existing sequence_ids for deduplication
          const existingSequenceIds = new Set(prev.map(t => t.sequence_id).filter(id => id !== undefined));

          // Filter out any new transcripts that already exist
          const uniqueNewTranscripts = allNewTranscripts.filter(transcript =>
            transcript.sequence_id !== undefined && !existingSequenceIds.has(transcript.sequence_id)
          );

          // Only combine if we have unique new transcripts
          if (uniqueNewTranscripts.length === 0) {
            console.log('No unique transcripts to add - all were duplicates');
            return prev; // No new unique transcripts to add
          }

          console.log(`Adding ${uniqueNewTranscripts.length} unique transcripts out of ${allNewTranscripts.length} received`);

          // Merge with existing transcripts, maintaining chronological order
          const combined = [...prev, ...uniqueNewTranscripts];

          // Sort by chunk_start_time first, then by sequence_id
          return combined.sort((a, b) => {
            const chunkTimeDiff = (a.chunk_start_time || 0) - (b.chunk_start_time || 0);
            if (chunkTimeDiff !== 0) return chunkTimeDiff;
            return (a.sequence_id || 0) - (b.sequence_id || 0);
          });
        });

        // Log the processing summary
        const logMessage = forceFlush
          ? `Force flush processed ${allNewTranscripts.length} transcripts (${sortedTranscripts.length} sequential, ${forceFlushTranscripts.length} forced)`
          : `Processed ${allNewTranscripts.length} transcripts (${sortedTranscripts.length} sequential, ${recentTranscripts.length} recent, ${staleTranscripts.length} stale)`;
        console.log(logMessage);
      }
    };

    // Assign final flush function to ref for external access
    finalFlushRef.current = () => processBufferedTranscripts(true);

    const setupListener = async () => {
      try {
        console.log('🔥 Setting up MAIN transcript listener during component initialization...');
        unlistenFn = await transcriptService.onTranscriptUpdate((update) => {
          const now = Date.now();
          console.log('🎯 MAIN LISTENER: Received transcript update:', {
            sequence_id: update.sequence_id,
            text: update.text.substring(0, 50) + '...',
            timestamp: update.timestamp,
            is_partial: update.is_partial,
            received_at: new Date(now).toISOString(),
            buffer_size_before: transcriptBuffer.size
          });

          // Check for duplicate sequence_id before processing
          if (transcriptBuffer.has(update.sequence_id)) {
            console.log('🚫 MAIN LISTENER: Duplicate sequence_id, skipping buffer:', update.sequence_id);
            return;
          }

          // Create transcript for buffer with NEW timestamp fields
          const newTranscript: Transcript = {
            id: `${Date.now()}-${transcriptCounter++}`,
            text: update.text,
            timestamp: update.timestamp,
            sequence_id: update.sequence_id,
            chunk_start_time: update.chunk_start_time,
            is_partial: update.is_partial,
            confidence: update.confidence,
            // NEW: Recording-relative timestamps for playback sync
            audio_start_time: update.audio_start_time,
            audio_end_time: update.audio_end_time,
            duration: update.duration,
            source: update.source,
          };

          // Add to buffer
          transcriptBuffer.set(update.sequence_id, newTranscript);
          console.log(`✅ MAIN LISTENER: Buffered transcript with sequence_id ${update.sequence_id}. Buffer size: ${transcriptBuffer.size}, Last processed: ${lastProcessedSequence}`);

          // Save to IndexedDB (non-blocking)
          if (currentMeetingId) {
            indexedDBService.saveTranscript(currentMeetingId, update)
              .catch(err => console.warn('IndexedDB save failed:', err));
          }

          // Clear any existing timer and set a new one
          if (processingTimer) {
            clearTimeout(processingTimer);
          }

          // Process buffer with minimal delay for immediate UI updates (serial workers = sequential order)
          processingTimer = setTimeout(processBufferedTranscripts, 10);
        });
        console.log('✅ MAIN transcript listener setup complete');
      } catch (error) {
        console.error('❌ Failed to setup MAIN transcript listener:', error);
        alert('Failed to setup transcript listener. Check console for details.');
      }
    };

    setupListener();
    console.log('Started enhanced listener setup');

    return () => {
      console.log('🧹 CLEANUP: Cleaning up MAIN transcript listener...');
      if (processingTimer) {
        clearTimeout(processingTimer);
        console.log('🧹 CLEANUP: Cleared processing timer');
      }
      if (unlistenFn) {
        unlistenFn();
        console.log('🧹 CLEANUP: MAIN transcript listener cleaned up');
      }
    };
  }, [currentMeetingId]); // Add currentMeetingId dependency

  // Sync transcript history and meeting name from backend on reload
  // This fixes the issue where reloading during active recording causes state desync
  useEffect(() => {
    const syncFromBackend = async () => {
      // If recording is active and we have no local transcripts, sync from backend
      if (recordingState.isRecording && transcripts.length === 0) {
        try {
          console.log('[Reload Sync] Recording active after reload, syncing transcript history...');

          // Fetch transcript history from backend
          const history = await transcriptService.getTranscriptHistory();
          console.log(`[Reload Sync] Retrieved ${history.length} transcript segments from backend`);

          // Convert backend format to frontend Transcript format
          const formattedTranscripts: Transcript[] = history.map((segment: any) => ({
            id: segment.id,
            text: segment.text,
            timestamp: segment.display_time, // Use display_time for UI
            sequence_id: segment.sequence_id,
            chunk_start_time: segment.audio_start_time,
            is_partial: false, // History segments are always final
            confidence: segment.confidence,
            audio_start_time: segment.audio_start_time,
            audio_end_time: segment.audio_end_time,
            duration: segment.duration,
          }));

          setTranscripts(formattedTranscripts);
          console.log('[Reload Sync] ✅ Transcript history synced successfully');

          // Fetch meeting name from backend
          const meetingName = await recordingService.getRecordingMeetingName();
          if (meetingName) {
            console.log('[Reload Sync] Retrieved meeting name:', meetingName);
            setMeetingTitle(meetingName);
            console.log('[Reload Sync] ✅ Meeting title synced successfully');
          }
        } catch (error) {
          console.error('[Reload Sync] Failed to sync from backend:', error);
        }
      }
    };

    syncFromBackend();
  }, [recordingState.isRecording]); // Run when recording state changes

  // Manual transcript update handler (for RecordingControls component)
  const addTranscript = useCallback((update: TranscriptUpdate) => {
    console.log('🎯 addTranscript called with:', {
      sequence_id: update.sequence_id,
      text: update.text.substring(0, 50) + '...',
      timestamp: update.timestamp,
      is_partial: update.is_partial
    });

    const newTranscript: Transcript = {
      id: update.sequence_id ? update.sequence_id.toString() : Date.now().toString(),
      text: update.text,
      timestamp: update.timestamp,
      sequence_id: update.sequence_id || 0,
      chunk_start_time: update.chunk_start_time,
      is_partial: update.is_partial,
      confidence: update.confidence,
      audio_start_time: update.audio_start_time,
      audio_end_time: update.audio_end_time,
      duration: update.duration,
      source: update.source,
    };

    setTranscripts(prev => {
      console.log('📊 Current transcripts count before update:', prev.length);

      // Check if this transcript already exists
      const exists = prev.some(
        t => t.text === update.text && t.timestamp === update.timestamp
      );
      if (exists) {
        console.log('🚫 Duplicate transcript detected, skipping:', update.text.substring(0, 30) + '...');
        return prev;
      }

      // Add new transcript and sort by sequence_id to maintain order
      const updated = [...prev, newTranscript];
      const sorted = updated.sort((a, b) => (a.sequence_id || 0) - (b.sequence_id || 0));

      console.log('✅ Added new transcript. New count:', sorted.length);
      console.log('📝 Latest transcript:', {
        id: newTranscript.id,
        text: newTranscript.text.substring(0, 30) + '...',
        sequence_id: newTranscript.sequence_id
      });

      return sorted;
    });
  }, []);

  // Copy transcript to clipboard with recording-relative timestamps
  const copyTranscript = useCallback(() => {
    // Format timestamps as recording-relative [MM:SS] instead of wall-clock time
    const formatTime = (seconds: number | undefined): string => {
      if (seconds === undefined) return '[--:--]';
      const totalSecs = Math.floor(seconds);
      const mins = Math.floor(totalSecs / 60);
      const secs = totalSecs % 60;
      return `[${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`;
    };

    const fullTranscript = transcripts
      .map(t => t.kind === 'ai_answer'
        ? `[AI Answer] Q: ${t.question_context ?? ''}\nA: ${t.text}`
        : `${formatTime(t.audio_start_time)} ${t.text}`)
      .join('\n');
    navigator.clipboard.writeText(fullTranscript);

    toast.success("Transcript copied to clipboard");
  }, [transcripts]);

  // Watches for accumulated unsummarized raw transcript text crossing the rolling-summary
  // threshold and folds the older portion into rollingSummaryRef in the background.
  useEffect(() => {
    if (isSummarizingRef.current) return;

    const realTranscripts = transcripts.filter(t => t.kind !== 'ai_answer');
    const unsummarized = realTranscripts.filter(
      t => (t.sequence_id ?? 0) > rollingSummaryCursorRef.current
    );
    const unsummarizedText = unsummarized.map(t => t.text).join('\n');

    if (unsummarizedText.length < ROLLING_SUMMARY_THRESHOLD_CHARS || unsummarized.length === 0) {
      return;
    }

    const highestSequenceId = unsummarized.reduce(
      (max, t) => Math.max(max, t.sequence_id ?? 0),
      rollingSummaryCursorRef.current
    );

    isSummarizingRef.current = true;
    invoke<string>('summarize_transcript_chunk', {
      text: unsummarizedText,
      previousSummary: rollingSummaryRef.current,
    })
      .then(summary => {
        rollingSummaryRef.current = summary;
        rollingSummaryCursorRef.current = highestSequenceId;
        console.log(`[RollingSummary] Folded transcript up to sequence_id ${highestSequenceId} into rolling summary`);
      })
      .catch(error => {
        console.error('[RollingSummary] Failed to summarize transcript chunk:', error);
      })
      .finally(() => {
        isSummarizingRef.current = false;
      });
  }, [transcripts]);

  // Live question detection: runs on a fixed tick while enabled and recording, rather
  // than a debounce that resets on every new transcript segment. A debounce keyed off
  // `transcripts` never fires in a real back-and-forth interview, since in-progress partial
  // segments from either side keep re-arming it - there's rarely a true multi-second silence
  // gap across both channels at once. A periodic tick instead just checks, every cycle,
  // whether enough NEW text has accumulated since the last extraction and fires if so -
  // matching "roughly every few seconds of speech" rather than "only after a real pause".
  useEffect(() => {
    if (!isQuestionDetectionEnabled || !recordingState.isRecording) {
      return;
    }

    const applyDetectedItems = (items: { text: string; updates: string | null }[]) => {
      if (items.length === 0) return;

      setDetectedQuestions(prev => {
        let next = [...prev];
        const now = Date.now();

        for (const item of items) {
          const trimmedText = item.text.trim();
          if (!trimmedText) continue;

          const targetIndex = next.findIndex(q =>
            q.status !== 'answered' && (
              (item.updates && areQuestionsSimilar(q.text, item.updates)) ||
              areQuestionsSimilar(q.text, trimmedText)
            )
          );

          if (targetIndex !== -1) {
            next[targetIndex] = {
              ...next[targetIndex],
              text: trimmedText,
              updatedAt: now,
              attentionUntil: now + QUESTION_ATTENTION_WINDOW_MS,
            };
            continue;
          }

          const isRecentDuplicate = next.some(q =>
            now - q.updatedAt <= RECENT_DUPLICATE_WINDOW_MS &&
            areQuestionsSimilar(q.text, trimmedText)
          );
          if (isRecentDuplicate) continue;

          next = [
            {
              id: `dq-${now}-${Math.random().toString(36).slice(2, 8)}`,
              text: trimmedText,
              source: 'transcript',
              status: 'pending',
              createdAt: now,
              updatedAt: now,
              attentionUntil: now + QUESTION_ATTENTION_WINDOW_MS,
            },
            ...next,
          ];
        }

        return next.slice(0, MAX_QUESTION_HISTORY);
      });
    };

    const runExtraction = () => {
      if (isExtractingRef.current) return;

      const increment = transcriptsRef.current.filter(
        t => t.kind !== 'ai_answer' &&
          t.is_partial !== true &&
          (t.sequence_id ?? 0) > lastExtractedSequenceIdRef.current
      );
      const incrementText = increment.map(t => t.text).join('\n');

      if (incrementText.trim().length < MIN_EXTRACT_CHARS) return;

      const highestSequenceId = increment.reduce(
        (max, t) => Math.max(max, t.sequence_id ?? 0),
        lastExtractedSequenceIdRef.current
      );

      const pendingTexts = detectedQuestionsRef.current
        .filter(q => q.status === 'pending')
        .map(q => q.text);

      // Score individual utterances before the whole batch. A common live batch is
      // "Okay.\nHow would you scale this?"; scoring only its first word would hide the
      // valid second sentence behind an acknowledgement.
      const fallbackItems = getStrongQuestionCandidates(incrementText)
        .map(text => ({ text, updates: null }));
      const assessment = assessQuestionCandidate(incrementText);
      if (fallbackItems.length === 0 && assessment.decision === 'ignore') {
        if (!shouldHoldQuestionCandidate(assessment) || incrementText.length > 280) {
          lastExtractedSequenceIdRef.current = highestSequenceId;
        }
        return;
      }

      isExtractingRef.current = true;
      invoke<{ text: string; updates: string | null }[]>('extract_interview_questions', {
        transcriptText: incrementText,
        pendingQuestions: pendingTexts,
        rolePrompt,
        sessionContext,
      })
        .then(items => {
          lastExtractedSequenceIdRef.current = highestSequenceId;
          const completedItems = items.map(item => ({
            ...item,
            text: preferCompleteQuestionText(
              item.updates
                ? mergeQuestionContinuation(item.updates, item.text)
                : item.text,
              fallbackItems.map(fallback => fallback.text)
            ),
          }));
          applyDetectedItems(completedItems.length > 0 ? completedItems : fallbackItems);
        })
        .catch(error => {
          console.warn('[QuestionDetection] Failed to extract questions:', error);
          lastExtractedSequenceIdRef.current = highestSequenceId;
          applyDetectedItems(fallbackItems);
        })
        .finally(() => {
          isExtractingRef.current = false;
        });
    };

    extractionIntervalRef.current = setInterval(runExtraction, QUESTION_EXTRACTION_INTERVAL_MS);

    return () => {
      if (extractionIntervalRef.current) {
        clearInterval(extractionIntervalRef.current);
        extractionIntervalRef.current = null;
      }
    };
  }, [isQuestionDetectionEnabled, recordingState.isRecording, rolePrompt, sessionContext]);

  // Builds the effective transcript text for Ask/screenshot context: the rolling summary
  // (if one has been generated) followed by the raw tail since its cursor, instead of the
  // full raw transcript - keeps long interviews' context bounded without blind truncation.
  const buildEffectiveTranscriptText = useCallback(() => {
    const realTranscripts = transcriptsRef.current.filter(t => t.kind !== 'ai_answer');

    if (!rollingSummaryRef.current) {
      return realTranscripts.map(t => t.text).join('\n');
    }

    const tail = realTranscripts
      .filter(t => (t.sequence_id ?? 0) > rollingSummaryCursorRef.current)
      .map(t => t.text)
      .join('\n');

    return tail.trim().length > 0
      ? `${rollingSummaryRef.current}\n\n${tail}`
      : rollingSummaryRef.current;
  }, []);

  // Only meaningful once a rolling summary actually exists (i.e. the interview was long
  // enough to trigger one) - used to hand the condensed transcript off to the Interview
  // Recap generation at recording stop, instead of the full raw transcript.
  const getCondensedTranscriptForRecap = useCallback((): string | null => {
    return rollingSummaryRef.current ? buildEffectiveTranscriptText() : null;
  }, [buildEffectiveTranscriptText]);

  // Appends an interview answer (from either the transcript-search Ask flow or
  // screenshot extraction) as an inline ai_answer Transcript entry, interleaved right
  // after the last real transcript segment.
  const appendAiAnswerEntry = useCallback((result: InterviewAnswerResult) => {
    const realTranscripts = transcriptsRef.current.filter(t => t.kind !== 'ai_answer');
    const lastReal = realTranscripts[realTranscripts.length - 1];
    const lastSeq = lastReal?.sequence_id ?? 0;

    const aiEntry: Transcript = {
      id: `ai-answer-${Date.now()}`,
      text: result.answer,
      question_context: result.question_context,
      timestamp: new Date().toLocaleTimeString(),
      sequence_id: lastSeq + 0.5,
      chunk_start_time: lastReal?.chunk_start_time,
      audio_start_time: lastReal?.audio_end_time ?? lastReal?.audio_start_time,
      audio_end_time: lastReal?.audio_end_time,
      kind: 'ai_answer',
    };

    setTranscripts(prev => {
      const combined = [...prev, aiEntry];
      return combined.sort((a, b) => {
        const chunkTimeDiff = (a.chunk_start_time || 0) - (b.chunk_start_time || 0);
        if (chunkTimeDiff !== 0) return chunkTimeDiff;
        return (a.sequence_id || 0) - (b.sequence_id || 0);
      });
    });

    return aiEntry.id;
  }, []);

  // Interview mode: send the accumulated transcript to the LLM and append its answer inline
  const askInterviewQuestion = useCallback(async () => {
    const transcriptText = buildEffectiveTranscriptText();

    try {
      const result = await invoke<InterviewAnswerResult>('ask_interview_question', {
        transcriptText,
        rolePrompt,
        sessionContext,
      });
      appendAiAnswerEntry(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to ask interview question:', message);
      toast.error(message || 'Failed to get an answer.');
    }
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, rolePrompt, sessionContext]);

  // Interview mode: extract the question shown in a screenshot and answer it directly.
  // Errors are intentionally left to the caller (ScreenshotCaptureDialog shows them
  // inline, mid-flow, rather than as a toast).
  const answerFromScreenshot = useCallback(async (imageBase64: string) => {
    const transcriptContext = buildEffectiveTranscriptText();

    const result = await invoke<InterviewAnswerResult>('extract_and_answer_screenshot_question', {
      imageBase64,
      transcriptContext,
      rolePrompt,
      sessionContext,
    });
    appendAiAnswerEntry(result);
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, rolePrompt, sessionContext]);

  // Live question detection: answer a specific detected question directly and retain it in
  // the newest-first history so its answer remains attached to the question card.
  const answerDetectedQuestion = useCallback(async (id: string) => {
    const target = detectedQuestionsRef.current.find(q => q.id === id);
    if (!target) return;

    setDetectedQuestions(prev => prev.map(q => (q.id === id ? { ...q, status: 'answering' } : q)));

    try {
      const result = await invoke<InterviewAnswerResult>('answer_detected_question', {
        question: target.text,
        transcriptContext: buildEffectiveTranscriptText(),
        rolePrompt,
        sessionContext,
      });
      const answerTranscriptId = appendAiAnswerEntry(result);
      setDetectedQuestions(prev => prev.map(q => q.id === id ? {
        ...q,
        status: 'answered',
        answer: result.answer,
        answerTranscriptId,
        updatedAt: Date.now(),
      } : q));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to answer detected question:', message);
      toast.error(message || 'Failed to get an answer.');
      setDetectedQuestions(prev => prev.map(q => (q.id === id ? { ...q, status: 'pending' } : q)));
    }
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, rolePrompt, sessionContext]);

  // Live question detection: reject a false positive / irrelevant detection locally, no backend call
  const dismissDetectedQuestion = useCallback((id: string) => {
    setDetectedQuestions(prev => prev.filter(q => q.id !== id));
  }, []);

  // Force flush buffer (for final transcript processing)
  const flushBuffer = useCallback(() => {
    if (finalFlushRef.current) {
      console.log('🔄 Flushing transcript buffer...');
      finalFlushRef.current();
    }
  }, []);

  // Clear transcripts (used when starting new recording)
  const clearTranscripts = useCallback(() => {
    setTranscripts([]);
    rollingSummaryRef.current = null;
    rollingSummaryCursorRef.current = 0;
    clearSession();
    // Live question detection: reset for the new session - safer default than carrying a
    // prior toggle/pending list forward into a recording the user may not expect it on.
    if (extractionIntervalRef.current) {
      clearInterval(extractionIntervalRef.current);
      extractionIntervalRef.current = null;
    }
    lastExtractedSequenceIdRef.current = 0;
    setDetectedQuestions([]);
    setIsQuestionDetectionEnabled(true);
    // Don't clear currentMeetingId here - it will be set by recording-started event
  }, [clearSession]);

  // Mark current meeting as saved in IndexedDB
  const markMeetingAsSaved = useCallback(async () => {
    // Try context state first, fallback to sessionStorage
    const meetingId = currentMeetingId || sessionStorage.getItem('indexeddb_current_meeting_id');

    if (!meetingId) {
      console.error('[IndexedDB] ❌ Cannot mark meeting as saved: No meeting ID available!');
      console.error('[IndexedDB] currentMeetingId:', currentMeetingId);
      console.error('[IndexedDB] sessionStorage:', sessionStorage.getItem('indexeddb_current_meeting_id'));
      return;
    }

    try {
      await indexedDBService.markMeetingSaved(meetingId);

      // Clear both sources
      setCurrentMeetingId(null);
      sessionStorage.removeItem('indexeddb_current_meeting_id');
    } catch (error) {
      console.error('[IndexedDB] ❌ Failed to mark meeting as saved:', error);
    }
  }, [currentMeetingId]);

  const value: TranscriptContextType = {
    transcripts,
    transcriptsRef,
    addTranscript,
    copyTranscript,
    flushBuffer,
    transcriptContainerRef,
    meetingTitle,
    setMeetingTitle,
    clearTranscripts,
    currentMeetingId,
    markMeetingAsSaved,
    getCondensedTranscriptForRecap,
    askInterviewQuestion,
    answerFromScreenshot,
    isQuestionDetectionEnabled,
    setIsQuestionDetectionEnabled,
    detectedQuestions,
    answerDetectedQuestion,
    dismissDetectedQuestion,
  };

  return (
    <TranscriptContext.Provider value={value}>
      {children}
    </TranscriptContext.Provider>
  );
}

export function useTranscripts() {
  const context = useContext(TranscriptContext);
  if (context === undefined) {
    throw new Error('useTranscripts must be used within a TranscriptProvider');
  }
  return context;
}
