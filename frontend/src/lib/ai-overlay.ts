import { emitTo } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';

export const AI_OVERLAY_LABEL = 'ai-overlay';
export const AI_OVERLAY_EVENT = 'ai-overlay:update';
export const AI_OVERLAY_STORAGE_KEY = 'meetily:ai-overlay-answer';

export interface AiOverlayPayload {
  answer: string;
  question?: string;
}

export async function showAiAnswerOverlay(payload: AiOverlayPayload): Promise<void> {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) {
    throw new Error('The answer overlay is available in the macOS desktop app.');
  }

  const existingWindow = await WebviewWindow.getByLabel(AI_OVERLAY_LABEL);
  if (existingWindow) {
    await existingWindow.show();
    await existingWindow.setAlwaysOnTop(true);
    await existingWindow.setContentProtected(true);
    await existingWindow.setFocus();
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
