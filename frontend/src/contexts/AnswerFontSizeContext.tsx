'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

const STORAGE_KEY = 'komakdast-interview-answer-font-scale';
const MIN_SCALE = 0.9;
const MAX_SCALE = 1.5;
const SCALE_STEP = 0.1;
const DEFAULT_SCALE = 1.15;

interface AnswerFontSizeContextValue {
  scale: number;
  increase: () => void;
  decrease: () => void;
  canIncrease: boolean;
  canDecrease: boolean;
}

const AnswerFontSizeContext = createContext<AnswerFontSizeContextValue>({
  scale: 1,
  increase: () => undefined,
  decrease: () => undefined,
  canIncrease: true,
  canDecrease: true,
});

function clampScale(value: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 10) / 10));
}

export function AnswerFontSizeProvider({ children }: { children: ReactNode }) {
  const [scale, setScale] = useState(DEFAULT_SCALE);

  useEffect(() => {
    const stored = Number(window.localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(stored) && stored > 0) setScale(clampScale(stored));

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const next = Number(event.newValue);
      if (Number.isFinite(next) && next > 0) setScale(clampScale(next));
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const updateScale = useCallback((next: number) => {
    const clamped = clampScale(next);
    setScale(clamped);
    window.localStorage.setItem(STORAGE_KEY, String(clamped));
  }, []);

  return (
    <AnswerFontSizeContext.Provider value={{
      scale,
      increase: () => updateScale(scale + SCALE_STEP),
      decrease: () => updateScale(scale - SCALE_STEP),
      canIncrease: scale < MAX_SCALE,
      canDecrease: scale > MIN_SCALE,
    }}>
      {children}
    </AnswerFontSizeContext.Provider>
  );
}

export function useAnswerFontSize() {
  return useContext(AnswerFontSizeContext);
}
