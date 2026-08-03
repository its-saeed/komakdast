'use client';

import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { GripHorizontal, X } from 'lucide-react';
import { AiAnswerCard } from '@/components/AiAnswerCard';
import {
  AI_OVERLAY_EVENT,
  AI_OVERLAY_CONTROL_EVENT,
  AI_OVERLAY_STORAGE_KEY,
  type AiOverlayControl,
  type AiOverlayPayload,
} from '@/lib/ai-overlay';

function readStoredAnswer(): AiOverlayPayload | null {
  try {
    const stored = localStorage.getItem(AI_OVERLAY_STORAGE_KEY);
    localStorage.removeItem(AI_OVERLAY_STORAGE_KEY);
    return stored ? JSON.parse(stored) as AiOverlayPayload : null;
  } catch {
    return null;
  }
}

export default function AiOverlayPage() {
  const [payload, setPayload] = useState<AiOverlayPayload | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPayload(readStoredAnswer());

    const unlistenUpdate = listen<AiOverlayPayload>(AI_OVERLAY_EVENT, event => {
      setPayload(event.payload);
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
      void unlistenControl.then(dispose => dispose());
    };
  }, []);

  return (
    <main className="h-screen overflow-hidden bg-transparent p-2 text-white">
      <section className="flex h-full flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950/50 shadow-2xl backdrop-blur-sm">
        <header
          className="flex h-9 shrink-0 items-center justify-between border-b border-white/10 px-2"
          data-tauri-drag-region
        >
          <div className="flex items-center gap-2 text-xs font-medium text-slate-200" data-tauri-drag-region>
            <GripHorizontal className="h-4 w-4 text-slate-400" aria-hidden="true" />
            AI answer
          </div>
          <button
            type="button"
            onClick={() => void getCurrentWindow().hide()}
            className="grid h-6 w-6 place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            aria-label="Hide AI answer overlay"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-auto p-3">
          {payload ? (
            <AiAnswerCard
              answer={payload.answer}
              showOverlayAction={false}
              appearance="overlay"
            />
          ) : (
            <div className="grid h-full place-items-center text-sm text-slate-300">
              Select an AI answer from the main window.
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
