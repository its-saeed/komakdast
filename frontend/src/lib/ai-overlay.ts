import { emitTo } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { monitorFromPoint, PhysicalPosition } from '@tauri-apps/api/window';

export const AI_OVERLAY_LABEL = 'ai-overlay';
const MAIN_WINDOW_LABEL = 'main';
export const AI_OVERLAY_EVENT = 'ai-overlay:update';
export const AI_OVERLAY_CONTROL_EVENT = 'ai-overlay:control';
export const AI_OVERLAY_ACTION_EVENT = 'ai-overlay:action';
export const AI_OVERLAY_STATUS_EVENT = 'ai-overlay:status';
export const AI_OVERLAY_STORAGE_KEY = 'komakdast:ai-overlay-answer';
const AI_OVERLAY_RESTORE_MAIN_KEY = 'komakdast:ai-overlay-restore-main';

export type AiOverlayControl = 'scroll-up' | 'scroll-down';
export type AiOverlayAction =
  | { type: 'extract-and-answer' }
  | { type: 'summarize-so-far' }
  | { type: 'answer-checkpoint-question'; questionId: string }
  | { type: 'ask-transcript-line'; question: string }
  | { type: 'overlay-ready' }
  | { type: 'hide-overlay' };
export type AiOverlayStatusState = 'listening' | 'extracting' | 'summarizing' | 'error';

export type AiOverlayFeedEntry =
  | {
    id: string;
    kind: 'answer';
    question: string;
    content: string;
    createdAt: number;
  }
  | {
    id: string;
    kind: 'checkpoint';
    summary: string;
    questions: Array<{ id: string; text: string }>;
    createdAt: number;
  };

export interface AiOverlayTranscriptLine {
  time: string;
  text: string;
}

export interface AiOverlayStatus {
  state: AiOverlayStatusState;
  message?: string;
}

export interface AiOverlayPayload {
  answer?: string;
  question?: string;
  transcript?: AiOverlayTranscriptLine[];
  entry?: AiOverlayFeedEntry;
}

interface OverlayTranscriptSource {
  text: string;
  kind?: 'transcript' | 'ai_answer';
  audio_start_time?: number;
  chunk_start_time?: number;
}

export function buildAiOverlayTranscriptLines(
  transcripts: OverlayTranscriptSource[]
): AiOverlayTranscriptLine[] {
  return transcripts
    .filter(transcript => transcript.kind !== 'ai_answer' && transcript.text.trim())
    .slice(-6)
    .map(transcript => {
      const totalSeconds = Math.max(
        0,
        Math.floor(transcript.audio_start_time ?? transcript.chunk_start_time ?? 0)
      );
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      return {
        time: `${minutes}:${seconds.toString().padStart(2, '0')}`,
        text: transcript.text,
      };
    });
}

export type AiOverlayMoveDirection = 'left' | 'down' | 'up' | 'right';

let overlayClickThrough = false;
let restoreMainWindowAfterOverlay = false;

async function hideMainWindowForOverlay(): Promise<void> {
  const mainWindow = await WebviewWindow.getByLabel(MAIN_WINDOW_LABEL);
  if (!mainWindow || !await mainWindow.isVisible()) return;
  restoreMainWindowAfterOverlay = true;
  localStorage.setItem(AI_OVERLAY_RESTORE_MAIN_KEY, 'true');
  await mainWindow.hide();
}

async function restoreMainWindow(): Promise<void> {
  const shouldRestore = restoreMainWindowAfterOverlay
    || localStorage.getItem(AI_OVERLAY_RESTORE_MAIN_KEY) === 'true';
  if (!shouldRestore) return;
  restoreMainWindowAfterOverlay = false;
  localStorage.removeItem(AI_OVERLAY_RESTORE_MAIN_KEY);
  const mainWindow = await WebviewWindow.getByLabel(MAIN_WINDOW_LABEL);
  if (mainWindow) await mainWindow.show();
}

export async function enforceAiOverlayWindowMode(): Promise<void> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (overlay) {
    await overlay.setAlwaysOnTop(true);
    await overlay.setContentProtected(true);
  }
  await hideMainWindowForOverlay();
}

export async function showAiAnswerOverlay(payload: AiOverlayPayload = {}): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) {
    throw new Error('The answer overlay is available in the macOS desktop app.');
  }

  // Hide the main window before showing/creating the overlay. Doing this afterward can
  // briefly reactivate the main webview on macOS and leave both windows visible.
  await hideMainWindowForOverlay();

  try {
    const existingWindow = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
    if (existingWindow) {
      await existingWindow.show();
      await existingWindow.setAlwaysOnTop(true);
      await existingWindow.setContentProtected(true);
      await emitTo(AI_OVERLAY_LABEL, AI_OVERLAY_EVENT, payload);
      await enforceAiOverlayWindowMode();
      return;
    }

    // The new webview can finish loading after its creation event, so leave a
    // one-time handoff in shared storage. The overlay removes it immediately.
    localStorage.setItem(AI_OVERLAY_STORAGE_KEY, JSON.stringify(payload));

    const overlay = new WebviewWindow(AI_OVERLAY_LABEL, {
      url: '/overlay',
      title: 'Komakdast Interview Copilot',
      width: 920,
      height: 660,
      minWidth: 560,
      minHeight: 380,
      center: true,
      decorations: false,
      transparent: true,
      alwaysOnTop: true,
      contentProtected: true,
      skipTaskbar: true,
      shadow: false,
      resizable: true,
      focus: false,
    });

    await new Promise<void>((resolve, reject) => {
      void overlay.once('tauri://created', async () => {
        try {
          await overlay.setContentProtected(true);
          await overlay.setAlwaysOnTop(true);
          await emitTo(AI_OVERLAY_LABEL, AI_OVERLAY_EVENT, payload);
          await enforceAiOverlayWindowMode();
          resolve();
        } catch (error) {
          reject(error);
        }
      });
      void overlay.once<string>('tauri://error', event => reject(new Error(event.payload)));
    });
  } catch (error) {
    await restoreMainWindow();
    throw error;
  }
}

export async function updateAiAnswerOverlay(payload: AiOverlayPayload): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;
  await emitTo(AI_OVERLAY_LABEL, AI_OVERLAY_EVENT, payload);
  return true;
}

export async function setAiAnswerOverlayStatus(status: AiOverlayStatus): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;
  await emitTo(AI_OVERLAY_LABEL, AI_OVERLAY_STATUS_EVENT, status);
  return true;
}

export async function hideAiAnswerOverlay(): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) {
    await restoreMainWindow();
    return false;
  }
  await overlay.hide();
  await restoreMainWindow();
  return true;
}

export async function scrollAiAnswerOverlay(direction: 'up' | 'down'): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;
  await emitTo(
    AI_OVERLAY_LABEL,
    AI_OVERLAY_CONTROL_EVENT,
    direction === 'up' ? 'scroll-up' : 'scroll-down'
  );
  return true;
}

export async function moveAiAnswerOverlay(direction: AiOverlayMoveDirection): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;

  const size = await overlay.outerSize();
  const currentPosition = await overlay.outerPosition();
  const monitor = await monitorFromPoint(
    currentPosition.x + size.width / 2,
    currentPosition.y + size.height / 2
  );
  if (!monitor) return false;

  const { position, size: workSize } = monitor.workArea;
  const margin = Math.round(24 * monitor.scaleFactor);
  const step = Math.round(72 * monitor.scaleFactor);
  const minX = position.x + margin;
  const minY = position.y + margin;
  const maxX = Math.max(minX, position.x + workSize.width - size.width - margin);
  const maxY = Math.max(minY, position.y + workSize.height - size.height - margin);
  const delta = {
    left: { x: -step, y: 0 },
    down: { x: 0, y: step },
    up: { x: 0, y: -step },
    right: { x: step, y: 0 },
  }[direction];
  const nextX = Math.min(maxX, Math.max(minX, currentPosition.x + delta.x));
  const nextY = Math.min(maxY, Math.max(minY, currentPosition.y + delta.y));

  await overlay.setAlwaysOnTop(true);
  await overlay.setPosition(new PhysicalPosition(nextX, nextY));
  return true;
}

export async function toggleAiAnswerOverlayClickThrough(): Promise<boolean | null> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return null;
  overlayClickThrough = !overlayClickThrough;
  await overlay.setIgnoreCursorEvents(overlayClickThrough);
  return overlayClickThrough;
}
