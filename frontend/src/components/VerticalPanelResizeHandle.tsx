'use client';

import {
  KeyboardEvent,
  PointerEvent,
  RefObject,
  useRef,
} from 'react';

interface VerticalPanelResizeHandleProps {
  containerRef: RefObject<HTMLDivElement>;
  value: number;
  onChange: (value: number) => void;
  firstPanelId: string;
  secondPanelId: string;
  defaultValue?: number;
}

interface DragState {
  pointerId: number;
  startY: number;
  startValue: number;
  containerHeight: number;
}

const MIN_MONITOR_HEIGHT = 220;
const MIN_TRANSCRIPT_HEIGHT = 140;
const HANDLE_HEIGHT = 20;
const MIN_PERCENT = 25;
const MAX_PERCENT = 80;
const KEYBOARD_STEP = 5;

function clampSplit(value: number, containerHeight: number): number {
  if (containerHeight <= 0) return value;

  const usableHeight = Math.max(1, containerHeight - HANDLE_HEIGHT);
  const lowerBound = Math.max(MIN_PERCENT, (MIN_MONITOR_HEIGHT / usableHeight) * 100);
  const upperBound = Math.min(
    MAX_PERCENT,
    ((usableHeight - MIN_TRANSCRIPT_HEIGHT) / usableHeight) * 100
  );

  if (lowerBound > upperBound) return 50;
  return Math.min(upperBound, Math.max(lowerBound, value));
}

export function VerticalPanelResizeHandle({
  containerRef,
  value,
  onChange,
  firstPanelId,
  secondPanelId,
  defaultValue = 60,
}: VerticalPanelResizeHandleProps) {
  const dragStateRef = useRef<DragState | null>(null);

  const updateValue = (nextValue: number) => {
    const containerHeight = containerRef.current?.clientHeight ?? 0;
    onChange(clampSplit(nextValue, containerHeight));
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const containerHeight = containerRef.current?.clientHeight ?? 0;
    if (containerHeight <= 0) return;

    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startValue: value,
      containerHeight,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId) return;

    const deltaPercent = ((event.clientY - dragState.startY) / dragState.containerHeight) * 100;
    onChange(clampSplit(dragState.startValue + deltaPercent, dragState.containerHeight));
  };

  const finishDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current?.pointerId !== event.pointerId) return;
    dragStateRef.current = null;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      updateValue(value - KEYBOARD_STEP);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      updateValue(value + KEYBOARD_STEP);
    } else if (event.key === 'Home') {
      event.preventDefault();
      updateValue(MIN_PERCENT);
    } else if (event.key === 'End') {
      event.preventDefault();
      updateValue(MAX_PERCENT);
    }
  };

  return (
    <div
      role="separator"
      aria-label="Resize interview monitor and transcription panels"
      aria-orientation="horizontal"
      aria-controls={`${firstPanelId} ${secondPanelId}`}
      aria-valuemin={MIN_PERCENT}
      aria-valuemax={MAX_PERCENT}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`Interview monitor uses ${Math.round(value)} percent of the workspace`}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      className="group relative flex h-5 flex-none touch-none cursor-row-resize select-none items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDragging}
      onPointerCancel={finishDragging}
      onLostPointerCapture={() => {
        dragStateRef.current = null;
      }}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => updateValue(defaultValue)}
    >
      <span
        aria-hidden="true"
        className="h-1 w-12 rounded-full bg-slate-300 transition-colors duration-150 group-hover:bg-blue-400 group-focus-visible:bg-blue-500"
      />
    </div>
  );
}
