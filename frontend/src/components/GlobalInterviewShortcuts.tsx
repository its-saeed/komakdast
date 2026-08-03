'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useTranscripts } from '@/contexts/TranscriptContext';
import {
  hideAiAnswerOverlay,
  moveAiAnswerOverlay,
  scrollAiAnswerOverlay,
  showAiAnswerOverlay,
  toggleAiAnswerOverlayClickThrough,
} from '@/lib/ai-overlay';
import {
  INTERVIEW_SHORTCUTS_CHANGED_EVENT,
  loadInterviewShortcutSettings,
  type InterviewShortcutAction,
  type InterviewShortcutSettings,
} from '@/lib/interview-shortcuts';

export function GlobalInterviewShortcuts() {
  const recordingState = useRecordingState();
  const {
    transcripts,
    detectedQuestions,
    extractAndAnswerNow,
    answerDetectedQuestion,
    isExtracting,
  } = useTranscripts();
  const [settings, setSettings] = useState<InterviewShortcutSettings>(() => (
    loadInterviewShortcutSettings()
  ));
  const actionStateRef = useRef({
    isRecording: recordingState.isRecording,
    isExtracting,
    transcripts,
    detectedQuestions,
    extractAndAnswerNow,
    answerDetectedQuestion,
  });

  useEffect(() => {
    actionStateRef.current = {
      isRecording: recordingState.isRecording,
      isExtracting,
      transcripts,
      detectedQuestions,
      extractAndAnswerNow,
      answerDetectedQuestion,
    };
  }, [
    answerDetectedQuestion,
    detectedQuestions,
    extractAndAnswerNow,
    isExtracting,
    recordingState.isRecording,
    transcripts,
  ]);

  useEffect(() => {
    const handleSettingsChanged = (event: Event) => {
      const custom = event as CustomEvent<InterviewShortcutSettings>;
      setSettings(custom.detail);
    };
    window.addEventListener(INTERVIEW_SHORTCUTS_CHANGED_EVENT, handleSettingsChanged);
    return () => window.removeEventListener(INTERVIEW_SHORTCUTS_CHANGED_EVENT, handleSettingsChanged);
  }, []);

  useEffect(() => {
    if (!settings.enabled || typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return;

    let cancelled = false;
    const registered: string[] = [];

    const handleAction = async (action: InterviewShortcutAction) => {
      const current = actionStateRef.current;
      try {
        switch (action) {
          case 'extractAndAnswer':
            if (!current.isRecording) {
              toast.info('Start an interview before using Extract & Answer.');
              return;
            }
            if (current.isExtracting) return;
            await current.extractAndAnswerNow();
            return;
          case 'askAgain': {
            const latestQuestion = current.detectedQuestions
              .filter(question => question.status === 'answered')
              .sort((a, b) => b.createdAt - a.createdAt)[0];
            if (!latestQuestion) {
              toast.info('There is no answered question to ask again yet.');
              return;
            }
            await current.answerDetectedQuestion(latestQuestion.id);
            return;
          }
          case 'showLatestOverlay': {
            const latestAnswer = current.transcripts
              .filter(transcript => transcript.kind === 'ai_answer')
              .at(-1);
            if (!latestAnswer) {
              toast.info('There is no AI response to show yet.');
              return;
            }
            await showAiAnswerOverlay({
              answer: latestAnswer.text,
              question: latestAnswer.question_context,
            });
            return;
          }
          case 'moveOverlay':
            if (!await moveAiAnswerOverlay()) toast.info('Open the answer overlay first.');
            return;
          case 'hideOverlay':
            await hideAiAnswerOverlay();
            return;
          case 'scrollOverlayUp':
            if (!await scrollAiAnswerOverlay('up')) toast.info('Open the answer overlay first.');
            return;
          case 'scrollOverlayDown':
            if (!await scrollAiAnswerOverlay('down')) toast.info('Open the answer overlay first.');
            return;
          case 'toggleOverlayClickThrough': {
            const enabled = await toggleAiAnswerOverlayClickThrough();
            if (enabled === null) {
              toast.info('Open the answer overlay first.');
            } else {
              toast.success(enabled ? 'Overlay click-through enabled' : 'Overlay click-through disabled');
            }
          }
        }
      } catch (error) {
        console.error(`[Shortcuts] ${action} failed:`, error);
        toast.error('Shortcut action failed', {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    };

    const registerShortcuts = async () => {
      const { register } = await import('@tauri-apps/plugin-global-shortcut');
      const failures: string[] = [];

      for (const [action, shortcut] of Object.entries(settings.bindings)) {
        if (cancelled || !shortcut) break;
        try {
          await register(shortcut, event => {
            if (event.state === 'Pressed') void handleAction(action as InterviewShortcutAction);
          });
          if (cancelled) {
            const { unregister } = await import('@tauri-apps/plugin-global-shortcut');
            await unregister(shortcut);
            break;
          }
          registered.push(shortcut);
        } catch (error) {
          console.error(`[Shortcuts] Could not register ${shortcut}:`, error);
          failures.push(shortcut);
        }
      }

      if (!cancelled && failures.length > 0) {
        toast.error('Some global shortcuts are unavailable', {
          description: failures.join(', '),
        });
      }
    };

    void registerShortcuts();

    return () => {
      cancelled = true;
      if (registered.length > 0) {
        void import('@tauri-apps/plugin-global-shortcut')
          .then(({ unregister }) => unregister(registered))
          .catch(error => console.error('[Shortcuts] Failed to unregister shortcuts:', error));
      }
    };
  }, [settings]);

  return null;
}
