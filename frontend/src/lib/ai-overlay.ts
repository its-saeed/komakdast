import { emitTo } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { currentMonitor, PhysicalPosition } from '@tauri-apps/api/window';

export const AI_OVERLAY_LABEL = 'ai-overlay';
export const AI_OVERLAY_EVENT = 'ai-overlay:update';
export const AI_OVERLAY_CONTROL_EVENT = 'ai-overlay:control';
export const AI_OVERLAY_STORAGE_KEY = 'meetily:ai-overlay-answer';

export type AiOverlayControl = 'scroll-up' | 'scroll-down';

export interface AiOverlayPayload {
  answer: string;
  question?: string;
}

let overlayPositionIndex = -1;
let overlayClickThrough = false;

export async function showAiAnswerOverlay(payload: AiOverlayPayload): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) {
    throw new Error('The answer overlay is available in the macOS desktop app.');
  }

  const existingWindow = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (existingWindow) {
    await existingWindow.show();
    await existingWindow.setAlwaysOnTop(true);
    await existingWindow.setContentProtected(true);
    await emitTo(AI_OVERLAY_LABEL, AI_OVERLAY_EVENT, payload);
    return;
  }

  // The new webview can finish loading after its creation event, so leave a
  // one-time handoff in shared storage. The overlay removes it immediately.
  localStorage.setItem(AI_OVERLAY_STORAGE_KEY, JSON.stringify(payload));

  const overlay = new WebviewWindow(AI_OVERLAY_LABEL, {
    url: '/overlay',
    title: 'Meetily AI Answer',
    width: 680,
    height: 520,
    minWidth: 420,
    minHeight: 260,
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
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    void overlay.once<string>('tauri://error', event => reject(new Error(event.payload)));
  });
}

export async function hideAiAnswerOverlay(): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;
  await overlay.hide();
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

export async function moveAiAnswerOverlay(): Promise<boolean> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return false;

  const monitor = await currentMonitor();
  if (!monitor) return false;

  const size = await overlay.outerSize();
  const { position, size: workSize } = monitor.workArea;
  const margin = Math.round(24 * monitor.scaleFactor);
  const left = position.x + margin;
  const top = position.y + margin;
  const right = position.x + workSize.width - size.width - margin;
  const bottom = position.y + workSize.height - size.height - margin;
  const centerX = position.x + Math.round((workSize.width - size.width) / 2);
  const centerY = position.y + Math.round((workSize.height - size.height) / 2);
  const positions = [
    new PhysicalPosition(right, top),
    new PhysicalPosition(right, bottom),
    new PhysicalPosition(left, bottom),
    new PhysicalPosition(left, top),
    new PhysicalPosition(centerX, centerY),
  ];

  overlayPositionIndex = (overlayPositionIndex + 1) % positions.length;
  await overlay.setPosition(positions[overlayPositionIndex]);
  return true;
}

export async function toggleAiAnswerOverlayClickThrough(): Promise<boolean | null> {
  const overlay = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (!overlay) return null;
  overlayClickThrough = !overlayClickThrough;
  await overlay.setIgnoreCursorEvents(overlayClickThrough);
  return overlayClickThrough;
}
