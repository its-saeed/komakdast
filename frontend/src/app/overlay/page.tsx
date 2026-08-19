'use client';

import { useEffect, useRef, useState } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { AudioLines, FileText, GripHorizontal, Loader2, Maximize2, MessageCircleQuestion, Minus, PanelLeftClose, PanelLeftOpen, Plus, Sparkles, X } from 'lucide-react';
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
  type AiOverlayFeedEntry,
  type AiOverlayPayload,
  type AiOverlayStatus,
  type AiOverlayTranscriptLine,
} from '@/lib/ai-overlay';
import {
  INTERVIEW_SHORTCUTS_CHANGED_EVENT,
  INTERVIEW_SHORTCUTS_STORAGE_KEY,
  formatShortcut,
  getDefaultInterviewShortcutSettings,
  loadInterviewShortcutSettings,
  type InterviewShortcutSettings,
} from '@/lib/interview-shortcuts';

const OVERLAY_TRANSCRIPT_VISIBILITY_STORAGE_KEY = 'komakdast:ai-overlay-transcript-visible';
const OVERLAY_OPACITY_STORAGE_KEY = 'komakdast:ai-overlay-background-opacity';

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
  const [feedEntries, setFeedEntries] = useState<AiOverlayFeedEntry[]>([]);
  const [transcript, setTranscript] = useState<AiOverlayTranscriptLine[]>([]);
  const [status, setStatus] = useState<AiOverlayStatus>({ state: 'listening' });
  const [isTranscriptVisible, setIsTranscriptVisible] = useState(true);
  const [backgroundOpacity, setBackgroundOpacity] = useState(0.94);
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
    const addPayloadToFeed = (next: AiOverlayPayload) => {
      if (next.transcript) setTranscript(next.transcript);
      const entry = next.entry ?? (next.answer ? {
        id: `legacy-answer-${next.question ?? ''}-${next.answer}`,
        kind: 'answer' as const,
        question: next.question ?? 'Interview answer',
        content: next.answer,
        createdAt: Date.now(),
      } : null);
      if (!entry) return;
      setFeedEntries(previous => {
        const withoutExisting = previous.filter(item => item.id !== entry.id);
        return [entry, ...withoutExisting].slice(0, 24);
      });
      requestAnimationFrame(() => scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' }));
    };

    const storedPayload = readStoredPayload();
    if (storedPayload) {
      addPayloadToFeed(storedPayload);
    }

    setIsTranscriptVisible(
      localStorage.getItem(OVERLAY_TRANSCRIPT_VISIBILITY_STORAGE_KEY) !== 'false'
    );
    const storedOpacity = Number(localStorage.getItem(OVERLAY_OPACITY_STORAGE_KEY));
    if (Number.isFinite(storedOpacity) && storedOpacity >= 0 && storedOpacity <= 1) {
      setBackgroundOpacity(storedOpacity);
    }

    const unlistenUpdate = listen<AiOverlayPayload>(AI_OVERLAY_EVENT, event => {
      addPayloadToFeed(event.payload);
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
    if (status.state === 'extracting' || status.state === 'summarizing') return;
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
    if (status.state === 'extracting' || status.state === 'summarizing' || !question.trim()) return;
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

  const requestSummarizeSoFar = async () => {
    if (status.state === 'extracting' || status.state === 'summarizing') return;
    setStatus({ state: 'summarizing', message: 'Summarizing the interview so far…' });
    try {
      await emitTo('main', AI_OVERLAY_ACTION_EVENT, {
        type: 'summarize-so-far',
      } satisfies AiOverlayAction);
    } catch (error) {
      setStatus({
        state: 'error',
        message: error instanceof Error ? error.message : 'Could not create a checkpoint.',
      });
    }
  };

  const requestCheckpointAnswer = async (questionId: string) => {
    if (status.state === 'extracting' || status.state === 'summarizing') return;
    setStatus({ state: 'extracting', message: 'Answering the checkpoint question…' });
    await emitTo('main', AI_OVERLAY_ACTION_EVENT, {
      type: 'answer-checkpoint-question',
      questionId,
    } satisfies AiOverlayAction);
  };

  const isExtracting = status.state === 'extracting';
  const isSummarizing = status.state === 'summarizing';
  const isBusy = isExtracting || isSummarizing;
  const toggleTranscript = () => {
    setIsTranscriptVisible(current => {
      const next = !current;
      localStorage.setItem(OVERLAY_TRANSCRIPT_VISIBILITY_STORAGE_KEY, String(next));
      return next;
    });
  };

  return (
    <main className="h-screen overflow-hidden bg-transparent p-1 text-white">
      <section
        className="relative flex h-full flex-col overflow-hidden rounded-xl border border-white/15 shadow-2xl backdrop-blur-md"
        style={{ backgroundColor: `rgba(2, 6, 23, ${backgroundOpacity})` }}
      >
        <header
          className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-slate-900/80 px-3"
          data-tauri-drag-region
        >
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-slate-100" data-tauri-drag-region>
            <GripHorizontal className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="truncate" data-tauri-drag-region>Interview Copilot</span>
          </div>
          <div className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
            <span className={`h-1.5 w-1.5 rounded-full ${isBusy ? 'animate-pulse bg-blue-400' : 'bg-emerald-400'}`} />
            {isSummarizing ? 'Summarizing' : isExtracting ? 'Answering' : 'Listening'}
          </div>
          <label className="hidden items-center gap-1.5 text-[9px] text-slate-500 min-[900px]:inline-flex">
            Background
            <input
              type="range"
              min="0"
              max="100"
              value={Math.round(backgroundOpacity * 100)}
              onChange={(event) => {
                const next = Number(event.target.value) / 100;
                setBackgroundOpacity(next);
                localStorage.setItem(OVERLAY_OPACITY_STORAGE_KEY, String(next));
              }}
              className="h-1 w-16 cursor-pointer accent-blue-500"
              aria-label="Overlay background opacity"
            />
            <span className="w-7 text-right tabular-nums text-slate-400">{Math.round(backgroundOpacity * 100)}%</span>
          </label>
          <button
            type="button"
            onClick={toggleTranscript}
            className="grid h-7 w-7 place-items-center rounded-md text-slate-200 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            aria-label={isTranscriptVisible ? 'Hide live transcript' : 'Show live transcript'}
            title={isTranscriptVisible ? 'Hide live transcript' : 'Show live transcript'}
          >
            {isTranscriptVisible
              ? <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
              : <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <div className="inline-flex h-7 items-center" role="group" aria-label="Answer font size">
            <button
              type="button"
              onClick={decrease}
              disabled={!canDecrease}
              className="grid h-7 w-7 place-items-center rounded-l-md text-slate-200 transition-colors hover:text-white focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:text-slate-600"
              aria-label="Decrease answer font size"
              title="Decrease answer font size"
            >
              <Minus className="h-3 w-3" aria-hidden="true" />
            </button>
            <span className="min-w-8 px-1 text-center text-[9px] font-semibold tabular-nums text-slate-200" aria-live="polite">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button"
              onClick={increase}
              disabled={!canIncrease}
              className="grid h-7 w-7 place-items-center rounded-r-md text-slate-200 transition-colors hover:text-white focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:text-slate-600"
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

        <div className={isTranscriptVisible
          ? 'grid min-h-0 flex-1 grid-cols-[240px_minmax(0,1fr)]'
          : 'grid min-h-0 flex-1 grid-cols-1'}>
          {isTranscriptVisible && <aside className="flex min-h-0 flex-col border-r border-white/10 bg-slate-900/45" aria-label="Recent live transcript">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/10 px-3 text-[11px] font-semibold text-slate-200">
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
                        disabled={isBusy}
                        className="col-start-2 inline-flex h-6 w-fit items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-1.5 text-[10px] font-medium leading-none text-slate-200 transition-colors hover:border-blue-400/40 hover:bg-blue-500/10 hover:text-blue-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-wait disabled:opacity-40"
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
          </aside>}

          <section className="flex min-h-0 min-w-0 flex-col bg-transparent">
            <div
              ref={scrollContainerRef}
              className="min-h-0 flex-1 overflow-y-auto px-1 py-1 [scrollbar-gutter:stable] [&::-webkit-scrollbar]:w-1 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-white/20 [&::-webkit-scrollbar-track]:bg-transparent"
            >
              <div className="space-y-1" aria-live="polite">
                {isBusy && (
                  <article className="flex items-center gap-3 rounded-xl border border-blue-400/20 bg-blue-500/10 px-4 py-3">
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-300" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-semibold text-blue-100">
                        {isSummarizing ? 'Creating interview checkpoint…' : 'Preparing your answer…'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{status.message}</p>
                    </div>
                  </article>
                )}

                {feedEntries.map(entry => entry.kind === 'answer' ? (
                  <article key={entry.id} className="overflow-hidden rounded-xl border border-white/10 bg-slate-900/75 shadow-lg">
                    <div className="border-b border-white/10 bg-slate-800/75 px-4 py-3">
                      <p className="mb-1 text-[9px] font-semibold uppercase tracking-[0.11em] text-blue-300">Answer</p>
                      <p className="max-w-[75ch] text-sm font-medium leading-5 text-white">{entry.question}</p>
                    </div>
                    <div className="px-4 py-4">
                      <AiAnswerCard answer={entry.content} appearance="overlay" />
                    </div>
                  </article>
                ) : (
                  <article key={entry.id} className="overflow-hidden rounded-xl border border-violet-400/20 bg-slate-900/75 shadow-lg">
                    <div className="border-b border-violet-300/10 bg-violet-950/35 px-4 py-3">
                      <p className="text-[9px] font-semibold uppercase tracking-[0.11em] text-violet-300">Interview checkpoint</p>
                      <p className="mt-1 text-sm font-semibold text-white">Summary so far</p>
                    </div>
                    <div className="grid gap-4 px-4 py-4 min-[820px]:grid-cols-2">
                      <div>
                        <p className="mb-2 text-[9px] font-semibold uppercase tracking-[0.1em] text-violet-300">Discussion</p>
                        <AiAnswerCard answer={entry.summary || 'No summary was returned.'} appearance="overlay" />
                      </div>
                      <div>
                        <p className="mb-2 text-[9px] font-semibold uppercase tracking-[0.1em] text-violet-300">New questions</p>
                        {entry.questions.length > 0 ? (
                          <div className="space-y-2">
                            {entry.questions.map(question => (
                              <div key={question.id} className="flex items-start gap-2 rounded-lg border border-white/10 bg-white/[0.04] p-2.5">
                                <button
                                  type="button"
                                  onClick={() => void requestCheckpointAnswer(question.id)}
                                  disabled={isBusy}
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-2 text-[10px] font-semibold text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-50"
                                >
                                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                                  Answer
                                </button>
                                <p className="text-xs leading-5 text-slate-200">{question.text}</p>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs leading-5 text-slate-500">No new questions in this checkpoint.</p>
                        )}
                      </div>
                    </div>
                  </article>
                ))}

                {!isBusy && feedEntries.length === 0 && (
                  <div className="grid min-h-52 place-items-center px-6 text-center">
                    <div className="max-w-sm">
                      <Sparkles className="mx-auto mb-3 h-5 w-5 text-blue-400" aria-hidden="true" />
                      <p className="text-sm font-medium text-slate-200">Ready for the next question</p>
                      <p className="mt-1 text-xs leading-5 text-slate-500">New answers and interview checkpoints will appear here, newest first.</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-t border-white/10 bg-slate-900/60 px-3 py-2">
              <button
                type="button"
                onClick={() => void requestExtractAndAnswer()}
                disabled={isBusy}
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
              <button
                type="button"
                onClick={() => void requestSummarizeSoFar()}
                disabled={isBusy}
                className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border border-violet-300/20 bg-violet-500/15 px-3 text-xs font-semibold text-violet-100 transition-colors hover:bg-violet-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:cursor-wait disabled:opacity-50"
              >
                {isSummarizing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FileText className="h-3.5 w-3.5" aria-hidden="true" />}
                {isSummarizing ? 'Summarizing…' : 'Summarize so far'}
                {shortcutSettings.enabled && (
                  <kbd className="rounded border border-violet-300/20 bg-violet-400/10 px-1.5 py-0.5 font-mono text-[10px] text-violet-100">
                    {formatShortcut(shortcutSettings.bindings.summarizeSoFar)}
                  </kbd>
                )}
              </button>
              <p className={`min-w-0 flex-1 truncate text-[11px] ${status.state === 'error' ? 'text-red-300' : 'text-slate-500'}`}>
                {status.message ?? 'New results appear at the top.'}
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
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            void getCurrentWindow().startResizeDragging('SouthEast');
          }}
          className="absolute bottom-0 right-0 z-20 grid h-9 w-9 cursor-se-resize place-items-end p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
          aria-label="Resize interview overlay"
          title="Drag to resize"
        >
          <Maximize2 className="h-4 w-4 rotate-90" aria-hidden="true" />
        </button>
      </section>
    </main>
  );
}
