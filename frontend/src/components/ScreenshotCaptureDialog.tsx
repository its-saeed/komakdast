import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Monitor, AppWindow, Camera, Loader2, AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from './ui/dialog';
import { Button } from './ui/button';
import { useTranscripts } from '@/contexts/TranscriptContext';

interface CaptureTarget {
  id: string;
  title: string;
  kind: 'window' | 'monitor';
}

type Step = 'picking' | 'previewing' | 'processing' | 'error';

interface ScreenshotCaptureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // When set, capture this target immediately on open instead of showing the picker -
  // used by the Camera button's default-capture-target behavior (a session can pre-select
  // a window in the New Interview setup flow). The picker is still reachable via Retake.
  defaultTargetId?: string | null;
}

export function ScreenshotCaptureDialog({ open, onOpenChange, defaultTargetId }: ScreenshotCaptureDialogProps) {
  const { answerFromScreenshot } = useTranscripts();

  const [step, setStep] = useState<Step>('picking');
  const [targets, setTargets] = useState<CaptureTarget[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [capturingTargetId, setCapturingTargetId] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasScreenRecordingPermission, setHasScreenRecordingPermission] = useState(true);
  const [requestingPermission, setRequestingPermission] = useState(false);

  const checkPermission = async () => {
    try {
      const granted = await invoke<boolean>('check_screen_recording_permission');
      setHasScreenRecordingPermission(granted);
    } catch (error) {
      console.error('Failed to check screen recording permission:', error);
    }
  };

  const handleGrantPermission = async () => {
    setRequestingPermission(true);
    try {
      await invoke('request_screen_capture_permission');
    } catch (error) {
      console.error('Failed to request screen recording permission:', error);
    } finally {
      setRequestingPermission(false);
    }
  };

  const loadTargets = async () => {
    setLoadingTargets(true);
    try {
      const result = await invoke<CaptureTarget[]>('list_capture_targets');
      setTargets(result);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setStep('error');
    } finally {
      setLoadingTargets(false);
    }
  };

  const captureFromId = async (targetId: string) => {
    setCapturingTargetId(targetId);
    try {
      const base64 = await invoke<string>('capture_screenshot', { targetId });
      setImageBase64(base64);
      setStep('previewing');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setStep('error');
    } finally {
      setCapturingTargetId(null);
    }
  };

  useEffect(() => {
    if (open) {
      setStep('picking');
      setImageBase64(null);
      setErrorMessage(null);
      checkPermission();
      loadTargets();
      if (defaultTargetId) {
        captureFromId(defaultTargetId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultTargetId]);

  const handleCapture = (target: CaptureTarget) => captureFromId(target.id);

  const handleSend = async () => {
    if (!imageBase64) return;
    setStep('processing');
    try {
      await answerFromScreenshot(imageBase64);
      onOpenChange(false);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setStep('error');
    }
  };

  const handleRetake = () => {
    setImageBase64(null);
    setErrorMessage(null);
    setStep('picking');
    loadTargets();
  };

  const monitors = targets.filter(t => t.kind === 'monitor');
  const windows = targets.filter(t => t.kind === 'window');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>Capture Interview Question</DialogTitle>
        </DialogHeader>

        {step === 'picking' && !hasScreenRecordingPermission && (
          <div className="flex items-start gap-2 p-3 border border-amber-200 bg-amber-50 rounded-md text-sm text-amber-800">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p>
                Screen Recording permission isn't granted, so this list may be missing windows.
                Grant access, then restart Komakdast for the full list to appear.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={handleGrantPermission}
                disabled={requestingPermission}
              >
                {requestingPermission ? 'Opening...' : 'Grant Access'}
              </Button>
            </div>
          </div>
        )}

        {step === 'picking' && (
          <div className="space-y-4 max-h-[400px] overflow-y-auto">
            {defaultTargetId && capturingTargetId === defaultTargetId ? (
              <div className="flex items-center justify-center gap-2 text-gray-500 py-8">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="text-sm">Capturing default window...</span>
              </div>
            ) : loadingTargets ? (
              <div className="flex items-center justify-center gap-2 text-gray-500 py-8">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="text-sm">Loading windows and displays...</span>
              </div>
            ) : targets.length === 0 ? (
              <p className="text-sm text-gray-500 text-center py-8">
                No windows or displays available to capture.
              </p>
            ) : (
              <>
                {monitors.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 mb-2">Displays</div>
                    <div className="space-y-1">
                      {monitors.map((target) => (
                        <TargetRow
                          key={target.id}
                          target={target}
                          isCapturing={capturingTargetId === target.id}
                          onClick={() => handleCapture(target)}
                        />
                      ))}
                    </div>
                  </div>
                )}
                {windows.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 mb-2">Windows</div>
                    <div className="space-y-1">
                      {windows.map((target) => (
                        <TargetRow
                          key={target.id}
                          target={target}
                          isCapturing={capturingTargetId === target.id}
                          onClick={() => handleCapture(target)}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {step === 'previewing' && imageBase64 && (
          <>
            <div className="border rounded-lg overflow-hidden bg-gray-100">
              <img
                src={`data:image/jpeg;base64,${imageBase64}`}
                alt="Screenshot preview"
                className="w-full h-auto max-h-[350px] object-contain"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="outline" onClick={handleRetake}>Retake</Button>
              <Button onClick={handleSend}>Send to AI</Button>
            </DialogFooter>
          </>
        )}

        {step === 'processing' && (
          <div className="flex flex-col items-center justify-center gap-3 py-8">
            <Loader2 className="w-6 h-6 animate-spin text-gray-500" />
            <span className="text-sm text-gray-600">Reading question and generating answer...</span>
          </div>
        )}

        {step === 'error' && (
          <>
            <div className="p-3 border border-red-200 bg-red-50 rounded-md text-sm text-red-700">
              {errorMessage || 'Something went wrong.'}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={handleRetake}>Retake</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TargetRow({
  target,
  isCapturing,
  onClick,
}: {
  target: CaptureTarget;
  isCapturing: boolean;
  onClick: () => void;
}) {
  const Icon = target.kind === 'monitor' ? Monitor : AppWindow;
  return (
    <button
      onClick={onClick}
      disabled={isCapturing}
      className="w-full flex items-center gap-3 px-3 py-2 text-sm text-left rounded-md border border-gray-200 hover:bg-gray-50 transition-colors disabled:opacity-50"
    >
      {isCapturing ? (
        <Loader2 className="w-4 h-4 flex-shrink-0 animate-spin text-gray-500" />
      ) : (
        <Icon className="w-4 h-4 flex-shrink-0 text-gray-500" />
      )}
      <span className="truncate">{target.title}</span>
      {!isCapturing && <Camera className="w-3.5 h-3.5 flex-shrink-0 text-gray-300 ml-auto" />}
    </button>
  );
}
