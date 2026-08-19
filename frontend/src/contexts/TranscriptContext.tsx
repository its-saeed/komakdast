'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode, MutableRefObject } from 'react';
import { Transcript, TranscriptUpdate, DetectedQuestion, InterviewCheckpoint } from '@/types';
import { toast } from 'sonner';
import { useRecordingState } from './RecordingStateContext';
import { useInterviewSession } from './InterviewSessionContext';
import { transcriptService } from '@/services/transcriptService';
import { recordingService } from '@/services/recordingService';
import { indexedDBService } from '@/services/indexedDBService';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { expirePendingQuestions, formatTimestampedWindow, mergeDetectedItems, MIN_EXTRACT_CHARS } from '@/lib/question-extraction';
import { areQuestionsSimilar } from '@/lib/question-detection';
import {
  buildAiOverlayTranscriptLines,
  setAiAnswerOverlayStatus,
  updateAiAnswerOverlay,
} from '@/lib/ai-overlay';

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
  answerQuestionDirectly: (question: string) => Promise<void>;
  answerFromScreenshot: (imageBase64: string) => Promise<void>;
  getCondensedTranscriptForRecap: () => string | null;
  extractQuestionsNow: () => Promise<string | null>;
  extractAndAnswerNow: () => Promise<void>;
  isExtracting: boolean;
  detectedQuestions: DetectedQuestion[];
  answerDetectedQuestion: (id: string, resumeContext?: string, refinementInstruction?: string) => Promise<void>;
  dismissDetectedQuestion: (id: string) => void;
  archiveDetectedQuestion: (id: string) => void;
  interviewCheckpoint: InterviewCheckpoint | null;
  isGeneratingCheckpoint: boolean;
  generateInterviewCheckpoint: () => Promise<void>;
  answerCheckpointQuestion: (id: string) => Promise<void>;
}

interface InterviewAnswerResult {
  question_context: string;
  answer: string;
  answer_suggestions: string[];
}

interface InterviewAnswerDelta {
  request_id: string;
  delta: string;
}

interface InterviewQuestionDetected {
  request_id: string;
  question: string;
}

// Once accumulated unsummarized raw transcript text crosses this size, the older portion
// is folded into a rolling summary in the background so Ask/screenshot context (and,
// later, the Interview Recap) doesn't rely on blindly truncating a long transcript.
const ROLLING_SUMMARY_THRESHOLD_CHARS = 8_000;

// Question detection lifecycle limits (countdown/archive behavior, unrelated to how
// extraction is triggered).
const MAX_QUESTION_HISTORY = 12;
const QUESTION_ATTENTION_WINDOW_MS = 20_000;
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

  // Manual question extraction state: extractionWatermarkRef tracks the highest
  // sequence_id already sent to the model on a previous "Extract Questions" click, so the
  // next click only sends what's new since then.
  const [detectedQuestions, setDetectedQuestions] = useState<DetectedQuestion[]>([]);
  const detectedQuestionsRef = useRef<DetectedQuestion[]>([]);
  const extractionWatermarkRef = useRef<number>(0);
  const [isExtracting, setIsExtracting] = useState(false);
  const isExtractingRef = useRef<boolean>(false);
  const answerStreamTargetsRef = useRef(new Map<string, string>());
  const checkpointAnswerStreamTargetsRef = useRef(new Map<string, string>());
  const refinementStreamRequestsRef = useRef(new Set<string>());
  const extractAnswerRequestsRef = useRef(new Set<string>());
  const pendingAnswerDeltasRef = useRef(new Map<string, string>());
  const answerDeltaFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [interviewCheckpoint, setInterviewCheckpoint] = useState<InterviewCheckpoint | null>(null);
  const interviewCheckpointRef = useRef<InterviewCheckpoint | null>(null);
  const checkpointQuestionHistoryRef = useRef<string[]>([]);
  const [isGeneratingCheckpoint, setIsGeneratingCheckpoint] = useState(false);
  const isGeneratingCheckpointRef = useRef(false);

  // Keep ref updated with current transcripts
  useEffect(() => {
    transcriptsRef.current = transcripts;
    if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__) {
      void updateAiAnswerOverlay({
        transcript: buildAiOverlayTranscriptLines(transcripts),
      });
    }
  }, [transcripts]);

  useEffect(() => {
    detectedQuestionsRef.current = detectedQuestions;
  }, [detectedQuestions]);

  useEffect(() => {
    interviewCheckpointRef.current = interviewCheckpoint;
  }, [interviewCheckpoint]);

  // Batch token events so a fast provider cannot force React to re-render once per token.
  // Request IDs keep concurrent/stale streams from ever writing into the wrong card.
  useEffect(() => {
    let unlistenAnswer: (() => void) | undefined;
    let unlistenQuestion: (() => void) | undefined;

    void listen<InterviewAnswerDelta>('interview-answer-delta', event => {
      const { request_id: requestId, delta } = event.payload;
      if ((!answerStreamTargetsRef.current.has(requestId)
        && !checkpointAnswerStreamTargetsRef.current.has(requestId)) || !delta) return;

      pendingAnswerDeltasRef.current.set(
        requestId,
        `${pendingAnswerDeltasRef.current.get(requestId) ?? ''}${delta}`
      );
      if (answerDeltaFlushTimerRef.current) return;

      answerDeltaFlushTimerRef.current = setTimeout(() => {
        answerDeltaFlushTimerRef.current = null;
        const pending = new Map(pendingAnswerDeltasRef.current);
        pendingAnswerDeltasRef.current.clear();
        setDetectedQuestions(previous => previous.map(question => {
          let appended = '';
          let isRefinement = false;
          for (const [pendingRequestId, pendingDelta] of pending) {
            if (answerStreamTargetsRef.current.get(pendingRequestId) === question.id) {
              appended += pendingDelta;
              isRefinement ||= refinementStreamRequestsRef.current.has(pendingRequestId);
            }
          }
          if (!appended) return question;
          if (isRefinement && question.refinement) {
            return {
              ...question,
              refinement: { ...question.refinement, answer: `${question.refinement.answer}${appended}` },
            };
          }
          return { ...question, answer: `${question.answer ?? ''}${appended}` };
        }));
        setInterviewCheckpoint(previous => {
          if (!previous) return previous;
          const updated: InterviewCheckpoint = {
            ...previous,
            questions: previous.questions.map(question => {
              let appended = '';
              for (const [pendingRequestId, pendingDelta] of pending) {
                if (checkpointAnswerStreamTargetsRef.current.get(pendingRequestId) === question.id) {
                  appended += pendingDelta;
                }
              }
              return appended
                ? { ...question, answer: `${question.answer ?? ''}${appended}` }
                : question;
            }),
          };
          interviewCheckpointRef.current = updated;
          return updated;
        });
      }, 40);
    }).then(dispose => {
      unlistenAnswer = dispose;
    });

    void listen<InterviewQuestionDetected>('interview-question-detected', event => {
      const { request_id: requestId, question } = event.payload;
      if (!extractAnswerRequestsRef.current.has(requestId) || !question.trim()) return;

      const now = Date.now();
      const merged = mergeDetectedItems(
        detectedQuestionsRef.current,
        [{ text: question, updates: null }],
        {
          now,
          attentionWindowMs: QUESTION_ATTENTION_WINDOW_MS,
          recentDuplicateWindowMs: RECENT_DUPLICATE_WINDOW_MS,
          maxHistory: MAX_QUESTION_HISTORY,
          createId: () => `dq-${now}-${Math.random().toString(36).slice(2, 8)}`,
        }
      );
      const target = merged.find(candidate => candidate.updatedAt === now)
        ?? merged.find(candidate => areQuestionsSimilar(candidate.text, question));
      if (!target) return;

      answerStreamTargetsRef.current.set(requestId, target.id);
      const streamingQuestions = merged.map(candidate => candidate.id === target.id ? {
        ...candidate,
        text: question,
        status: 'answering' as const,
        answer: '',
        updatedAt: now,
      } : candidate);
      detectedQuestionsRef.current = streamingQuestions;
      setDetectedQuestions(streamingQuestions);
    }).then(dispose => {
      unlistenQuestion = dispose;
    });

    return () => {
      unlistenAnswer?.();
      unlistenQuestion?.();
      if (answerDeltaFlushTimerRef.current) clearTimeout(answerDeltaFlushTimerRef.current);
    };
  }, []);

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

  // Builds the effective transcript text for Ask/screenshot/answer context: the rolling
  // summary (if one has been generated) followed by the raw tail since its cursor, instead
  // of the full raw transcript - keeps long interviews' context bounded without blind
  // truncation.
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

  // Previous AI answers are excluded from the speech transcript above so they can never be
  // mistaken for something a participant said. Send a few of them separately as labeled
  // continuity context, which helps the model answer follow-ups consistently.
  const buildRecentInterviewHistory = useCallback((excludeQuestion?: string) => {
    const normalizedExclude = excludeQuestion?.trim().toLowerCase();
    return transcriptsRef.current
      .filter(transcript => (
        transcript.kind === 'ai_answer'
        && transcript.question_context?.trim()
        && transcript.question_context.trim().toLowerCase() !== normalizedExclude
      ))
      .slice(-3)
      .map((transcript, index) => {
        const answer = Array.from(transcript.text).slice(0, 1_500).join('');
        return `Exchange ${index + 1}\nQuestion: ${transcript.question_context}\nSuggested answer: ${answer}`;
      })
      .join('\n\n');
  }, []);

  // Manual question extraction: triggered from the recording action dock, not a background
  // timer. Gathers every final transcript segment
  // since the last extraction, formats each with its real [mm:ss] audio timestamp, and
  // sends the whole window to the model in ONE call - grouping related, closely-spaced
  // questions into a single item is the model's job precisely because it can see the whole
  // window and the real gaps between segments at once (see EXTRACT_QUESTIONS_JSON_INSTRUCTIONS
  // in interview_commands.rs). Splitting extraction into smaller per-segment/per-turn calls
  // was tried and abandoned: it blinds each call to the others and defeats grouping whenever
  // a natural pause separates two related follow-ups, which is common in real speech.
  const extractQuestionsNow = useCallback(async (): Promise<string | null> => {
    if (isExtractingRef.current) return null;

    const newSegments = transcriptsRef.current.filter(t =>
      t.kind !== 'ai_answer' &&
      t.is_partial !== true &&
      typeof t.sequence_id === 'number' &&
      t.sequence_id > extractionWatermarkRef.current
    );

    const windowText = formatTimestampedWindow(
      newSegments.map(t => ({
        audioStartTime: t.audio_start_time ?? t.chunk_start_time ?? 0,
        text: t.text,
      }))
    );

    if (windowText.trim().length < MIN_EXTRACT_CHARS) {
      toast.info('Nothing new to extract yet.');
      return null;
    }

    const highestSequenceId = newSegments.reduce(
      (max, t) => Math.max(max, t.sequence_id ?? 0),
      extractionWatermarkRef.current
    );

    const pendingTexts = detectedQuestionsRef.current
      .filter(q => q.status === 'pending')
      .map(q => q.text);

    isExtractingRef.current = true;
    setIsExtracting(true);
    try {
      const items = await invoke<{ text: string; updates: string | null }[]>('extract_interview_questions', {
        transcriptText: windowText,
        pendingQuestions: pendingTexts,
        rolePrompt,
        sessionContext,
        conversationHistory: buildRecentInterviewHistory(),
      });

      if (items.length > 0) {
        extractionWatermarkRef.current = highestSequenceId;
        const now = Date.now();
        const mergedQuestions = mergeDetectedItems(detectedQuestionsRef.current, items, {
          now,
          attentionWindowMs: QUESTION_ATTENTION_WINDOW_MS,
          recentDuplicateWindowMs: RECENT_DUPLICATE_WINDOW_MS,
          maxHistory: MAX_QUESTION_HISTORY,
          createId: () => `dq-${now}-${Math.random().toString(36).slice(2, 8)}`,
        });
        const newestExtractedQuestion = mergedQuestions.find(question =>
          question.updatedAt === now && question.status === 'pending'
        );

        // Keep the ref in sync immediately so a combined extract-and-answer action can
        // address the freshly extracted question before React's next render/effect pass.
        detectedQuestionsRef.current = mergedQuestions;
        setDetectedQuestions(mergedQuestions);
        return newestExtractedQuestion?.id ?? null;
      } else {
        toast.info('No new questions found. You can retry this transcript window.');
        return null;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to extract questions:', message);
      toast.error(message || 'Failed to extract questions.');
      return null;
    } finally {
      isExtractingRef.current = false;
      setIsExtracting(false);
    }
  }, [buildRecentInterviewHistory, rolePrompt, sessionContext]);

  // Only meaningful once a rolling summary actually exists (i.e. the interview was long
  // enough to trigger one) - used to hand the condensed transcript off to the Interview
  // Recap generation at recording stop, instead of the full raw transcript.
  const getCondensedTranscriptForRecap = useCallback((): string | null => {
    return rollingSummaryRef.current ? buildEffectiveTranscriptText() : null;
  }, [buildEffectiveTranscriptText]);

  // Appends an interview answer (from either the transcript-search Ask flow or
  // screenshot extraction) as an inline ai_answer Transcript entry, interleaved right
  // after the last real transcript segment.
  const appendAiAnswerEntry = useCallback((result: InterviewAnswerResult, replaceEntryId?: string) => {
    const overlayEntryId = `overlay-answer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    void updateAiAnswerOverlay({
      answer: result.answer,
      question: result.question_context,
      entry: {
        id: overlayEntryId,
        kind: 'answer',
        question: result.question_context,
        content: result.answer,
        createdAt: Date.now(),
      },
    });

    if (replaceEntryId) {
      setTranscripts(prev => prev.map(entry => entry.id === replaceEntryId ? {
        ...entry,
        text: result.answer,
        question_context: result.question_context,
        timestamp: new Date().toLocaleTimeString(),
      } : entry));
      return replaceEntryId;
    }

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
        conversationHistory: buildRecentInterviewHistory(),
      });
      appendAiAnswerEntry(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to ask interview question:', message);
      toast.error(message || 'Failed to get an answer.');
    }
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, buildRecentInterviewHistory, rolePrompt, sessionContext]);

  // Answer the exact transcript line selected in the overlay. This deliberately bypasses
  // question extraction: the selected text is treated as the question itself.
  const answerQuestionDirectly = useCallback(async (question: string) => {
    const selectedQuestion = question.trim();
    if (!selectedQuestion) return;

    void setAiAnswerOverlayStatus({
      state: 'extracting',
      message: 'Answering the selected transcript line…',
    });

    try {
      const result = await invoke<InterviewAnswerResult>('answer_detected_question', {
        question: selectedQuestion,
        transcriptContext: buildEffectiveTranscriptText(),
        rolePrompt,
        sessionContext,
        conversationHistory: buildRecentInterviewHistory(selectedQuestion),
        resumeContext: null,
      });
      appendAiAnswerEntry(result);
      void setAiAnswerOverlayStatus({
        state: 'listening',
        message: 'Answer ready · listening for the next question.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to answer selected transcript line:', message);
      toast.error(message || 'Failed to get an answer.');
      void setAiAnswerOverlayStatus({
        state: 'error',
        message: message || 'Failed to get an answer.',
      });
      throw error;
    }
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, buildRecentInterviewHistory, rolePrompt, sessionContext]);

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
      conversationHistory: buildRecentInterviewHistory(),
    });
    appendAiAnswerEntry(result);
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, buildRecentInterviewHistory, rolePrompt, sessionContext]);

  // Live question detection: answer a specific detected question directly while preserving
  // the question's original position in the creation-ordered feed.
  const answerDetectedQuestion = useCallback(async (
    id: string,
    resumeContext?: string,
    refinementInstruction?: string,
  ) => {
    const target = detectedQuestionsRef.current.find(q => q.id === id);
    if (!target) return;

    const requestId = `answer-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    answerStreamTargetsRef.current.set(requestId, id);
    if (refinementInstruction) refinementStreamRequestsRef.current.add(requestId);
    const answeringQuestions: DetectedQuestion[] = detectedQuestionsRef.current.map(q => (
      q.id !== id ? q : refinementInstruction ? {
        ...q,
        status: 'answering' as const,
        refinement: { instruction: refinementInstruction, answer: '', suggestions: [] as string[] },
      } : {
        ...q,
        status: 'answering' as const,
        answer: '',
        answerSuggestions: [],
        refinement: undefined,
      }
    ));
    detectedQuestionsRef.current = answeringQuestions;
    setDetectedQuestions(answeringQuestions);

    try {
      const transcriptContext = refinementInstruction ? [
        buildEffectiveTranscriptText(),
        `Interview question: ${target.text}`,
        `Candidate answer to improve: ${target.refinement?.answer ?? target.answer ?? ''}`,
      ].filter(Boolean).join('\n\n') : buildEffectiveTranscriptText();
      const result = await invoke<InterviewAnswerResult>('stream_answer_detected_question', {
        requestId,
        question: refinementInstruction
          ? `Revise the candidate's answer to the interview question. ${refinementInstruction}. Return the complete improved answer, not commentary about the edit.`
          : target.text,
        transcriptContext,
        rolePrompt,
        sessionContext,
        resumeContext: resumeContext ?? null,
        conversationHistory: buildRecentInterviewHistory(target.text),
      });
      const answerTranscriptId = appendAiAnswerEntry(
        result,
        refinementInstruction ? undefined : target.answerTranscriptId,
      );
      setDetectedQuestions(prev => prev.map(q => q.id === id ? {
        ...q,
        status: 'answered',
        ...(refinementInstruction ? {
          refinement: {
            instruction: refinementInstruction,
            answer: result.answer,
            suggestions: result.answer_suggestions,
          },
        } : {
          answer: result.answer,
          answerTranscriptId,
          answerSuggestions: result.answer_suggestions,
        }),
        updatedAt: Date.now(),
      } : q));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to answer detected question:', message);
      toast.error(message || 'Failed to get an answer.');
      setDetectedQuestions(prev => prev.map(q => q.id === id ? {
        ...q,
        status: target.answer ? 'answered' : 'pending',
        answer: target.answer,
        answerSuggestions: target.answerSuggestions,
        refinement: target.refinement,
      } : q));
    } finally {
      answerStreamTargetsRef.current.delete(requestId);
      refinementStreamRequestsRef.current.delete(requestId);
      pendingAnswerDeltasRef.current.delete(requestId);
    }
  }, [appendAiAnswerEntry, buildEffectiveTranscriptText, buildRecentInterviewHistory, rolePrompt, sessionContext]);

  // One-click interview flow: extraction and answering deliberately remain separate model
  // stages. The extraction model receives the untouched timestamped transcript window and
  // owns reconstruction/grouping; the answer model receives only its extracted question.
  const extractAndAnswerNow = useCallback(async () => {
    if (isExtractingRef.current) return;

    void setAiAnswerOverlayStatus({
      state: 'extracting',
      message: 'Finding the newest complete question…',
    });
    try {
      const questionId = await extractQuestionsNow();
      if (!questionId) {
        void setAiAnswerOverlayStatus({
          state: 'listening',
          message: 'No question found. The transcript window is available to retry.',
        });
        return;
      }

      void setAiAnswerOverlayStatus({
        state: 'extracting',
        message: 'Question extracted · preparing the answer…',
      });
      await answerDetectedQuestion(questionId);
      void setAiAnswerOverlayStatus({
        state: 'listening',
        message: 'Listening for the next question.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void setAiAnswerOverlayStatus({ state: 'error', message });
      console.error('Failed to extract and answer question:', message);
      toast.error(message || 'Failed to extract and answer the question.');
    }
  }, [answerDetectedQuestion, extractQuestionsNow]);

  // Creates a fresh whole-interview checkpoint without touching the incremental question
  // extraction watermark. Regeneration replaces the previous summary and question list.
  const generateInterviewCheckpoint = useCallback(async () => {
    if (isGeneratingCheckpointRef.current) return;
    const transcriptText = buildEffectiveTranscriptText().trim();
    if (!transcriptText) {
      toast.info('Nothing to summarize yet.');
      return;
    }

    isGeneratingCheckpointRef.current = true;
    setIsGeneratingCheckpoint(true);
    void setAiAnswerOverlayStatus({
      state: 'summarizing',
      message: 'Summarizing the interview so far…',
    });
    try {
      const result = await invoke<{ summary: string; questions: string[] }>('summarize_interview_so_far', {
        transcriptText,
        rolePrompt,
        sessionContext,
        previousQuestions: checkpointQuestionHistoryRef.current,
      });
      const generatedAt = Date.now();
      const checkpoint: InterviewCheckpoint = {
        summary: result.summary,
        questions: result.questions.map((text, index) => ({
          id: `checkpoint-${generatedAt}-${index}`,
          text,
          status: 'pending',
        })),
        generatedAt,
      };
      interviewCheckpointRef.current = checkpoint;
      checkpointQuestionHistoryRef.current = [
        ...checkpointQuestionHistoryRef.current,
        ...result.questions.filter(question => (
          !checkpointQuestionHistoryRef.current.some(previous => (
            previous.localeCompare(question, undefined, { sensitivity: 'accent' }) === 0
          ))
        )),
      ].slice(-MAX_QUESTION_HISTORY);
      setInterviewCheckpoint(checkpoint);
      void updateAiAnswerOverlay({
        entry: {
          id: `overlay-checkpoint-${generatedAt}`,
          kind: 'checkpoint',
          summary: checkpoint.summary,
          questions: checkpoint.questions.map(question => ({
            id: question.id,
            text: question.text,
          })),
          createdAt: generatedAt,
        },
      });
      void setAiAnswerOverlayStatus({
        state: 'listening',
        message: 'Checkpoint ready · listening continues.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to generate interview checkpoint:', message);
      toast.error(message || 'Failed to summarize the interview so far.');
      void setAiAnswerOverlayStatus({ state: 'error', message });
    } finally {
      isGeneratingCheckpointRef.current = false;
      setIsGeneratingCheckpoint(false);
    }
  }, [buildEffectiveTranscriptText, rolePrompt, sessionContext]);

  const answerCheckpointQuestion = useCallback(async (id: string) => {
    const checkpoint = interviewCheckpointRef.current;
    const target = checkpoint?.questions.find(question => question.id === id);
    if (!checkpoint || !target || target.status === 'answering') return;

    const previousCheckpointExchanges = checkpoint.questions
      .filter(question => question.id !== id && question.answer)
      .slice(-3)
      .map((question, index) => (
        `Checkpoint exchange ${index + 1}\nQuestion: ${question.text}\nSuggested answer: ${question.answer}`
      ))
      .join('\n\n');
    const regularHistory = buildRecentInterviewHistory(target.text);
    const conversationHistory = [regularHistory, previousCheckpointExchanges]
      .filter(Boolean)
      .join('\n\n');
    const transcriptContext = [
      checkpoint.summary.trim()
        ? `Interview checkpoint summary:\n${checkpoint.summary.trim()}`
        : '',
      `Interview transcript context:\n${buildEffectiveTranscriptText()}`,
    ].filter(Boolean).join('\n\n');

    const requestId = `checkpoint-answer-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    checkpointAnswerStreamTargetsRef.current.set(requestId, id);
    const answeringCheckpoint: InterviewCheckpoint = {
      ...checkpoint,
      questions: checkpoint.questions.map(question => question.id === id
        ? { ...question, status: 'answering', answer: '', answerSuggestions: [] }
        : question),
    };
    interviewCheckpointRef.current = answeringCheckpoint;
    setInterviewCheckpoint(answeringCheckpoint);
    try {
      const result = await invoke<InterviewAnswerResult>('stream_answer_detected_question', {
        requestId,
        question: target.text,
        transcriptContext,
        rolePrompt,
        sessionContext,
        conversationHistory,
        resumeContext: null,
      });
      const latest = interviewCheckpointRef.current ?? answeringCheckpoint;
      const answeredCheckpoint: InterviewCheckpoint = {
        ...latest,
        questions: latest.questions.map(question => question.id === id ? {
          ...question,
          status: 'answered',
          answer: result.answer,
          answerSuggestions: result.answer_suggestions,
        } : question),
      };
      interviewCheckpointRef.current = answeredCheckpoint;
      setInterviewCheckpoint(answeredCheckpoint);
      void updateAiAnswerOverlay({
        answer: result.answer,
        question: target.text,
        entry: {
          id: `overlay-checkpoint-answer-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          kind: 'answer',
          question: target.text,
          content: result.answer,
          createdAt: Date.now(),
        },
      });
      void setAiAnswerOverlayStatus({
        state: 'listening',
        message: 'Answer ready · listening continues.',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Failed to answer checkpoint question:', message);
      toast.error(message || 'Failed to answer the checkpoint question.');
      void setAiAnswerOverlayStatus({ state: 'error', message });
      const latest = interviewCheckpointRef.current ?? answeringCheckpoint;
      const restoredCheckpoint: InterviewCheckpoint = {
        ...latest,
        questions: latest.questions.map(question => question.id === id
          ? {
            ...question,
            status: target.answer ? 'answered' : 'pending',
            answer: target.answer,
            answerSuggestions: target.answerSuggestions,
          }
          : question),
      };
      interviewCheckpointRef.current = restoredCheckpoint;
      setInterviewCheckpoint(restoredCheckpoint);
    } finally {
      checkpointAnswerStreamTargetsRef.current.delete(requestId);
      pendingAnswerDeltasRef.current.delete(requestId);
    }
  }, [buildEffectiveTranscriptText, buildRecentInterviewHistory, rolePrompt, sessionContext]);

  // Live question detection: reject a false positive / irrelevant detection locally, no backend call
  const dismissDetectedQuestion = useCallback((id: string) => {
    setDetectedQuestions(prev => prev.filter(q => q.id !== id));
  }, []);

  // Moves a question (pending or already answered) to History without deleting it - unlike
  // dismiss/discard, which removes it entirely.
  const archiveDetectedQuestion = useCallback((id: string) => {
    setDetectedQuestions(prev => prev.map(q => (
      q.id === id ? { ...q, status: 'archived', updatedAt: Date.now() } : q
    )));
  }, []);

  // Countdown expiry sweep: auto-archives any pending question whose attentionUntil has
  // passed, regardless of extraction activity. Only ticks while there's at least one
  // pending question to check.
  useEffect(() => {
    const hasPending = detectedQuestions.some(q => q.status === 'pending');
    if (!hasPending) return;

    const interval = setInterval(() => {
      setDetectedQuestions(prev => expirePendingQuestions(prev, Date.now()));
    }, 1000);

    return () => clearInterval(interval);
  }, [detectedQuestions]);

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
    // Manual question extraction: reset the watermark and question list for the new session.
    extractionWatermarkRef.current = 0;
    setDetectedQuestions([]);
    interviewCheckpointRef.current = null;
    checkpointQuestionHistoryRef.current = [];
    setInterviewCheckpoint(null);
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
    answerQuestionDirectly,
    answerFromScreenshot,
    extractQuestionsNow,
    extractAndAnswerNow,
    isExtracting,
    detectedQuestions,
    answerDetectedQuestion,
    dismissDetectedQuestion,
    archiveDetectedQuestion,
    interviewCheckpoint,
    isGeneratingCheckpoint,
    generateInterviewCheckpoint,
    answerCheckpointQuestion,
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
