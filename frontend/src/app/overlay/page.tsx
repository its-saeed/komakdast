'use client';

import { useEffect, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AudioLines, GripHorizontal, Loader2, Maximize2, MessageCircleQuestion, Minus, Plus, Sparkles, X } from 'lucide-react';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import { AnswerFontSizeProvider, useAnswerFontSize } from '@/contexts/AnswerFontSizeContext';
import {
  AI_OVERLAY_ACTION_EVENT,
  AI_OVERLAY_CONTROL_EVENT,
  AI_OVERLAY_EVENT,
  AI_OVERLAY_STATUS_EVENT,
  AI_OVERLAY_STORAGE_KEY,
  type AiOverlayAction,
  type AiOverlayControl,
  type AiOverlayPayload,
  type AiOverlayStatus,
} from '@/lib/ai-overlay';
import {
  INTERVIEW_SHORTCUTS_CHANGED_EVENT,
  INTERVIEW_SHORTCUTS_STORAGE_KEY,
  formatShortcut,
  getDefaultInterviewShortcutSettings,
  loadInterviewShortcutSettings,
  type InterviewShortcutSettings,
} from '@/lib/interview-shortcuts';

function readStoredPayload(): AiOverlayPayload | null {
  try {
    const stored = localStorage.getItem(AI_OVERLAY_STORAGE_KEY);
    localStorage.removeItem(AI_OVERLAY_STORAGE_KEY);
    return stored ? JSON.parse(stored) as AiOverlayPayload : null;
  } catch {
    return null;
  }
}

function formatMoveShortcuts(settings: InterviewShortcutSettings): string {
  const shortcuts = [
    settings.bindings.moveOverlayLeft,
    settings.bindings.moveOverlayDown,
    settings.bindings.moveOverlayUp,
    settings.bindings.moveOverlayRight,
  ];
  const tokenGroups = shortcuts.map(shortcut => shortcut.split('+'));
  const modifierPrefix = tokenGroups[0].slice(0, -1).join('+');
  const shareModifiers = tokenGroups.every(tokens => (
    tokens.slice(0, -1).join('+') === modifierPrefix
  ));

  if (!shareModifiers) return shortcuts.map(formatShortcut).join(' / ');

  const directions = ['←', '↓', '↑', '→'];
  const keys = tokenGroups
    .map((tokens, index) => `${formatShortcut(tokens.at(-1) ?? '')}${directions[index]}`)
    .join(' ');
  return `${formatShortcut(modifierPrefix)} ${keys}`;
}

export default function AiOverlayPage() {
  return (
    <AnswerFontSizeProvider>
      <AiOverlayPageContent />
    </AnswerFontSizeProvider>
  );
}

function AiOverlayPageContent() {
  const [payload, setPayload] = useState<AiOverlayPayload | null>(null);
  const [status, setStatus] = useState<AiOverlayStatus>({ state: 'listening' });
  const [shortcutSettings, setShortcutSettings] = useState<InterviewShortcutSettings>(() => (
    getDefaultInterviewShortcutSettings()
  ));
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const { scale, increase, decrease, canIncrease, canDecrease } = useAnswerFontSize();

  useEffect(() => {
    void getCurrentWindow().setAlwaysOnTop(true);
    void emitTo('main', AI_OVERLAY_ACTION_EVENT, {
      type: 'overlay-ready',
    } satisfies AiOverlayAction);
    setPayload(readStoredPayload());

    const unlistenUpdate = listen<AiOverlayPayload>(AI_OVERLAY_EVENT, event => {
      setPayload(current => ({ ...current, ...event.payload }));
    });
    const unlistenStatus = listen<AiOverlayStatus>(AI_OVERLAY_STATUS_EVENT, event => {
      setStatus(event.payload);
    });
    const unlistenControl = listen<AiOverlayControl>(AI_OVERLAY_CONTROL_EVENT, event => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const distance = Math.max(160, Math.round(container.clientHeight * 0.7));
      container.scrollBy({
        top: event.payload === 'scroll-up' ? -distance : distance,
        behavior: 'smooth',
      });
    });

    return () => {
      void unlistenUpdate.then(dispose => dispose());
      void unlistenStatus.then(dispose => dispose());
      void unlistenControl.then(dispose => dispose());
    };
  }, []);

  const requestHideOverlay = async () => {
    try {
      await emitTo('main', AI_OVERLAY_ACTION_EVENT, {
        type: 'hide-overlay',
      } satisfies AiOverlayAction);
      await getCurrentWindow().hide();
    } catch {
      await getCurrentWindow().hide();
    }
  };

  useEffect(() => {
    setShortcutSettings(loadInterviewShortcutSettings());

    const handleShortcutsChanged = (event: Event) => {
      setShortcutSettings((event as CustomEvent<InterviewShortcutSettings>).detail);
    };
    const handleStorageChanged = (event: StorageEvent) => {
      if (event.key === INTERVIEW_SHORTCUTS_STORAGE_KEY) {
        setShortcutSettings(loadInterviewShortcutSettings());
      }
    };

    window.addEventListener(INTERVIEW_SHORTCUTS_CHANGED_EVENT, handleShortcutsChanged);
    window.addEventListener('storage', handleStorageChanged);
    return () => {
      window.removeEventListener(INTERVIEW_SHORTCUTS_CHANGED_EVENT, handleShortcutsChanged);
      window.removeEventListener('storage', handleStorageChanged);
    };
  }, []);

  const requestExtractAndAnswer = async () => {
    if (status.state === 'extracting') return;
    setStatus({ state: 'extracting', message: 'Finding the newest question…' });
    try {
      await emitTo('main', AI_OVERLAY_ACTION_EVENT, {
        type: 'extract-and-answer',
      } satisfies AiOverlayAction);
    } catch (error) {
      setStatus({
        state: 'error',
        message: error instanceof Error ? error.message : 'Could not request an answer.',
      });
    }
  };

  const requestDirectAnswer = async (question: string) => {
    if (status.state === 'extracting' || !question.trim()) return;
    setStatus({ state: 'extracting', message: 'Answering the selected transcript line…' });
    try {
      await emitTo('main', AI_OVERLAY_ACTION_EVENT, {
        type: 'ask-transcript-line',
        question,
      } satisfies AiOverlayAction);
    } catch (error) {
      setStatus({
        state: 'error',
        message: error instanceof Error ? error.message : 'Could not request an answer.',
      });
    }
  };

  const transcript = payload?.transcript ?? [];
  const isExtracting = status.state === 'extracting';

  return (
    <main className="h-screen overflow-hidden bg-transparent p-2 text-white">
      <section className="relative flex h-full flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950/[0.94] shadow-2xl backdrop-blur-md">
        <header
          className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-slate-900/80 px-3"
          data-tauri-drag-region
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-slate-100" data-tauri-drag-region>
            <GripHorizontal className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="truncate" data-tauri-drag-region>Interview Copilot</span>
          </div>
          <div className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
            <span className={`h-1.5 w-1.5 rounded-full ${isExtracting ? 'animate-pulse bg-blue-400' : 'bg-emerald-400'}`} />
            {isExtracting ? 'Answering' : 'Listening'}
          </div>
          <div className="inline-flex h-7 items-center rounded-md border border-white/10 bg-white/[0.04]" role="group" aria-label="Answer font size">
            <button
              type="button"
              onClick={decrease}
              disabled={!canDecrease}
              className="grid h-7 w-7 place-items-center rounded-l-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:text-slate-700"
              aria-label="Decrease answer font size"
              title="Decrease answer font size"
            >
              <Minus className="h-3 w-3" aria-hidden="true" />
            </button>
            <span className="min-w-7 border-x border-white/10 px-1 text-center text-[9px] font-semibold tabular-nums text-slate-500">
              {Math.round(scale * 100)}
            </span>
            <button
              type="button"
              onClick={increase}
              disabled={!canIncrease}
              className="grid h-7 w-7 place-items-center rounded-r-md text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:text-slate-700"
              aria-label="Increase answer font size"
              title="Increase answer font size"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => void requestHideOverlay()}
            className="grid h-7 w-7 place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            aria-label="Hide interview overlay"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-1 min-[720px]:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="hidden min-h-0 flex-col border-r border-white/10 bg-slate-900/45 min-[720px]:flex" aria-label="Recent live transcript">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/10 px-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">
              Live transcript
              <AudioLines className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              {transcript.length > 0 ? (
                <div className="space-y-3">
                  {transcript.map((line, index) => (
                    <div key={`${line.time}-${index}`} className="group grid grid-cols-[34px_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs leading-5">
                      <span className="font-mono text-[10px] text-slate-600">{line.time}</span>
                      <span className={index === transcript.length - 1 ? 'text-slate-100' : 'text-slate-400'}>{line.text}</span>
                      <button
                        type="button"
                        onClick={() => void requestDirectAnswer(line.text)}
                        disabled={isExtracting}
                        className="col-start-2 inline-flex h-6 w-fit items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-1.5 text-[10px] font-medium leading-none text-slate-400 transition-colors hover:border-blue-400/40 hover:bg-blue-500/10 hover:text-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-wait disabled:opacity-40"
                        aria-label={`Ask AI about transcript at ${line.time}`}
                      >
                        <MessageCircleQuestion className="h-3 w-3" aria-hidden="true" />
                        Ask
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="grid h-full place-items-center text-center text-xs leading-5 text-slate-500">
                  Live speech will appear here during an interview.
                </div>
              )}
            </div>
          </aside>

          <section className="flex min-h-0 min-w-0 flex-col bg-slate-950/90">
            {payload?.question && (
              <div className="shrink-0 border-b border-white/10 bg-slate-900/35 px-4 py-3">
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">Current question</p>
                <p className="max-w-[75ch] text-sm font-medium leading-5 text-white">{payload.question}</p>
              </div>
            )}

            <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 min-[720px]:px-5">
              {isExtracting ? (
                <div className="grid h-full min-h-48 place-items-center text-center">
                  <div>
                    <Loader2 className="mx-auto mb-3 h-5 w-5 animate-spin text-blue-400" aria-hidden="true" />
                    <p className="text-sm font-medium text-slate-200">Preparing your answer</p>
                    <p className="mt-1 text-xs text-slate-500">{status.message ?? 'Listening continues in the background.'}</p>
                  </div>
                </div>
              ) : payload?.answer ? (
                <AiAnswerCard
                  answer={payload.answer}
                  appearance="overlay"
                />
              ) : (
                <div className="grid h-full min-h-48 place-items-center px-6 text-center">
                  <div className="max-w-sm">
                    <Sparkles className="mx-auto mb-3 h-5 w-5 text-blue-400" aria-hidden="true" />
                    <p className="text-sm font-medium text-slate-200">Ready for the next question</p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">Wait for the interviewer to finish, then extract and answer from here or use the global shortcut.</p>
                  </div>
                </div>
              )}
            </div>

            <div className="flex min-h-14 shrink-0 items-center gap-3 border-t border-white/10 bg-slate-900/60 px-3 py-2">
              <button
                type="button"
                onClick={() => void requestExtractAndAnswer()}
                disabled={isExtracting}
                className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-wait disabled:bg-blue-500/60"
              >
                {isExtracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
                {isExtracting ? 'Extracting…' : 'Extract & answer'}
                {shortcutSettings.enabled && (
                  <kbd className="rounded border border-blue-300/40 bg-blue-500/40 px-1.5 py-0.5 font-mono text-[10px] text-blue-50">
                    {formatShortcut(shortcutSettings.bindings.extractAndAnswer)}
                  </kbd>
                )}
              </button>
              <p className={`min-w-0 flex-1 truncate text-[11px] ${status.state === 'error' ? 'text-red-300' : 'text-slate-500'}`}>
                {status.message ?? 'Uses speech received since the last extraction.'}
              </p>
            </div>
          </section>
        </div>

        {shortcutSettings.enabled && (
          <footer
            className="flex min-h-6 shrink-0 items-center justify-between gap-2 border-t border-white/10 bg-slate-950/80 px-2 text-[10px] text-slate-500"
            aria-label="Overlay keyboard shortcuts"
          >
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <kbd className="font-mono font-semibold text-slate-300">{formatMoveShortcuts(shortcutSettings)}</kbd>
              <span className="hidden min-[720px]:inline">Move</span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <kbd className="font-mono font-semibold text-slate-300">{formatShortcut(shortcutSettings.bindings.scrollOverlayUp)} / {formatShortcut(shortcutSettings.bindings.scrollOverlayDown)}</kbd>
              <span className="hidden min-[720px]:inline">Scroll</span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <kbd className="font-mono font-semibold text-slate-300">{formatShortcut(shortcutSettings.bindings.toggleOverlayClickThrough)}</kbd>
              <span className="hidden min-[720px]:inline">Pass</span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <kbd className="font-mono font-semibold text-slate-300">{formatShortcut(shortcutSettings.bindings.hideOverlay)}</kbd>
              <span className="hidden min-[720px]:inline">Hide</span>
            </span>
          </footer>
        )}

        <button
          type="button"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            void getCurrentWindow().startResizeDragging('SouthEast');
          }}
          className="absolute bottom-0 right-0 grid h-5 w-5 cursor-se-resize place-items-center text-slate-500 transition-colors hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
          aria-label="Resize interview overlay"
        >
          <Maximize2 className="h-3 w-3 rotate-90" aria-hidden="true" />
        </button>
      </section>
    </main>
  );
}
