'use client';

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { AlertTriangle, Camera, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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

interface CapturedWindow {
  imageBase64: string;
  title: string;
  appName: string;
  targetId: string;
}

interface FailedScreenshotCapture {
  captured: CapturedWindow;
  error: string;
}

export function GlobalInterviewShortcuts() {
  const recordingState = useRecordingState();
  const {
    transcripts,
    detectedQuestions,
    extractAndAnswerNow,
    answerFromScreenshot,
    answerDetectedQuestion,
    isExtracting,
  } = useTranscripts();
  const [settings, setSettings] = useState<InterviewShortcutSettings>(() => (
    loadInterviewShortcutSettings()
  ));
  const [failedScreenshot, setFailedScreenshot] = useState<FailedScreenshotCapture | null>(null);
  const [isFailureDialogOpen, setIsFailureDialogOpen] = useState(false);
  const [screenshotRecoveryAction, setScreenshotRecoveryAction] = useState<'retry' | 'recapture' | null>(null);
  const [capturedImageSize, setCapturedImageSize] = useState<string | null>(null);
  const screenshotCaptureInFlightRef = useRef(false);
  const actionStateRef = useRef({
    isRecording: recordingState.isRecording,
    isExtracting,
    transcripts,
    detectedQuestions,
    extractAndAnswerNow,
    answerFromScreenshot,
    answerDetectedQuestion,
  });

  useEffect(() => {
    actionStateRef.current = {
      isRecording: recordingState.isRecording,
      isExtracting,
      transcripts,
      detectedQuestions,
      extractAndAnswerNow,
      answerFromScreenshot,
      answerDetectedQuestion,
    };
  }, [
    answerDetectedQuestion,
    answerFromScreenshot,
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
    if (!failedScreenshot) return;

    const expiry = window.setTimeout(() => {
      setFailedScreenshot(null);
      setIsFailureDialogOpen(false);
    }, 5 * 60 * 1000);

    return () => window.clearTimeout(expiry);
  }, [failedScreenshot]);

  const handleFailureDialogOpenChange = (open: boolean) => {
    if (screenshotRecoveryAction) return;
    setIsFailureDialogOpen(open);
    if (!open) {
      setFailedScreenshot(null);
      setCapturedImageSize(null);
    }
  };

  const retryFailedScreenshot = async () => {
    if (!failedScreenshot || screenshotRecoveryAction) return;

    setScreenshotRecoveryAction('retry');
    try {
      await actionStateRef.current.answerFromScreenshot(failedScreenshot.captured.imageBase64);
      toast.success('Answer ready from the captured window.');
      setIsFailureDialogOpen(false);
      setFailedScreenshot(null);
      setCapturedImageSize(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFailedScreenshot(current => current ? { ...current, error: message } : current);
    } finally {
      setScreenshotRecoveryAction(null);
    }
  };

  const recaptureFailedScreenshot = async () => {
    if (!failedScreenshot || screenshotRecoveryAction) return;

    setScreenshotRecoveryAction('recapture');
    try {
      const imageBase64 = await invoke<string>('capture_screenshot', {
        targetId: failedScreenshot.captured.targetId,
      });
      setCapturedImageSize(null);
      setFailedScreenshot(current => current ? {
        ...current,
        captured: { ...current.captured, imageBase64 },
      } : current);
      await actionStateRef.current.answerFromScreenshot(imageBase64);
      toast.success('Answer ready from the new capture.');
      setIsFailureDialogOpen(false);
      setFailedScreenshot(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFailedScreenshot(current => current ? { ...current, error: message } : current);
    } finally {
      setScreenshotRecoveryAction(null);
    }
  };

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
          case 'captureWindowUnderCursor': {
            if (!current.isRecording) {
              toast.info('Start an interview before capturing a coding challenge.');
              return;
            }
            if (screenshotCaptureInFlightRef.current) return;

            screenshotCaptureInFlightRef.current = true;
            const toastId = toast.loading('Capturing the window under the pointer…');
            let captured: CapturedWindow | null = null;
            try {
              captured = await invoke<CapturedWindow>('capture_window_under_cursor');
              const windowName = captured.title || captured.appName || 'window';
              toast.loading(`Analyzing “${windowName}”…`, { id: toastId });
              await current.answerFromScreenshot(captured.imageBase64);
              setFailedScreenshot(null);
              toast.success(`Answer ready from “${windowName}”.`, { id: toastId });
            } catch (error) {
              console.error('[Shortcuts] Window capture failed:', error);
              const message = error instanceof Error ? error.message : String(error);
              if (captured) {
                setFailedScreenshot({ captured, error: message });
                setCapturedImageSize(null);
              }
              toast.error('Could not capture and answer the window', {
                id: toastId,
                description: message,
                action: captured ? {
                  label: 'View capture',
                  onClick: () => setIsFailureDialogOpen(true),
                } : undefined,
              });
            } finally {
              screenshotCaptureInFlightRef.current = false;
            }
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

  return (
    <Dialog open={isFailureDialogOpen} onOpenChange={handleFailureDialogOpenChange}>
      <DialogContent className="sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>Review captured window</DialogTitle>
          <DialogDescription>
            This is the exact screenshot that was sent to the vision model. It is kept only in
            memory and will be discarded when you close this dialog or after five minutes.
          </DialogDescription>
        </DialogHeader>

        {failedScreenshot && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {failedScreenshot.captured.title || failedScreenshot.captured.appName || 'Untitled window'}
              </span>
              {failedScreenshot.captured.appName && (
                <span>· {failedScreenshot.captured.appName}</span>
              )}
              {capturedImageSize && <span>· {capturedImageSize}</span>}
            </div>

            <div className="overflow-hidden rounded-lg border bg-muted/40">
              <img
                src={`data:image/jpeg;base64,${failedScreenshot.captured.imageBase64}`}
                alt="The exact window screenshot sent to the vision model"
                className="max-h-[60vh] w-full object-contain"
                onLoad={(event) => {
                  const image = event.currentTarget;
                  setCapturedImageSize(`${image.naturalWidth} × ${image.naturalHeight}px`);
                }}
              />
            </div>

            <div className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">The model could not find a question</p>
                <p className="mt-0.5 break-words text-muted-foreground">
                  {failedScreenshot.error}
                </p>
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleFailureDialogOpenChange(false)}
            disabled={Boolean(screenshotRecoveryAction)}
          >
            Dismiss
          </Button>
          <Button
            variant="outline"
            onClick={() => void recaptureFailedScreenshot()}
            disabled={!failedScreenshot || Boolean(screenshotRecoveryAction)}
          >
            {screenshotRecoveryAction === 'recapture' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            {screenshotRecoveryAction === 'recapture' ? 'Capturing…' : 'Capture again'}
          </Button>
          <Button
            onClick={() => void retryFailedScreenshot()}
            disabled={!failedScreenshot || Boolean(screenshotRecoveryAction)}
          >
            {screenshotRecoveryAction === 'retry' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RotateCcw className="h-4 w-4" />
            )}
            {screenshotRecoveryAction === 'retry' ? 'Retrying…' : 'Retry AI'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
