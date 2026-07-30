'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useInterviewSession } from '@/contexts/InterviewSessionContext';

const POLL_INTERVAL_MS = 2000;
export const NO_CAPTURE_TARGET = '__none__';

export interface CaptureTarget {
  id: string;
  title: string;
  kind: 'window' | 'monitor';
}

type PreviewStatus = 'no-target' | 'loading' | 'live' | 'error';

/**
 * Drives the live capture-target preview: fetches the target list, lets the user pick
 * one (persisted as InterviewSessionContext's shared defaultCaptureTargetId, so the
 * Camera button's default-capture behavior stays in sync automatically), and polls
 * capture_screenshot for that target every ~2s.
 *
 * Polling is a self-rescheduling setTimeout chain rather than setInterval: the next
 * tick is only scheduled once the current capture_screenshot call resolves, so a slow
 * capture (e.g. a large monitor) can never overlap with the next one - capture.rs's
 * capture_target_image re-enumerates all windows/monitors on every call, so overlapping
 * ticks would double up that cost for no benefit.
 */
export function useCaptureTargetPreview() {
  const { defaultCaptureTargetId, setDefaultCaptureTargetId } = useInterviewSession();

  const [targets, setTargets] = useState<CaptureTarget[]>([]);
  const [status, setStatus] = useState<PreviewStatus>('no-target');
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  // Guards against a stale in-flight capture response landing after the target has
  // already changed or been cleared.
  const activeTargetIdRef = useRef<string | null>(null);

  const loadTargets = useCallback(() => {
    invoke<CaptureTarget[]>('list_capture_targets')
      .then(setTargets)
      .catch((error) => console.error('Failed to load capture targets:', error));
  }, []);

  useEffect(() => {
    loadTargets();
  }, [loadTargets]);

  const selectTarget = useCallback((id: string) => {
    setDefaultCaptureTargetId(id === NO_CAPTURE_TARGET ? null : id);
  }, [setDefaultCaptureTargetId]);

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const runCapture = useCallback((targetId: string) => {
    invoke<string>('capture_screenshot', { targetId })
      .then((base64) => {
        if (activeTargetIdRef.current !== targetId) return;
        setImageBase64(base64);
        setStatus('live');
        timerRef.current = setTimeout(() => runCapture(targetId), POLL_INTERVAL_MS);
      })
      .catch((error) => {
        if (activeTargetIdRef.current !== targetId) return;
        setErrorMessage(error instanceof Error ? error.message : String(error));
        setStatus('error');
        // Deliberately not rescheduled: a "not found" error means this id no longer
        // exists (window closed / monitor disconnected), so retrying on a timer would
        // just keep paying the re-enumeration cost for no chance of recovery. The user
        // reselecting a target via the Select is the retry.
      });
  }, []);

  useEffect(() => {
    activeTargetIdRef.current = defaultCaptureTargetId;
    stopPolling();
    setImageBase64(null);
    setErrorMessage(null);

    if (!defaultCaptureTargetId) {
      setStatus('no-target');
      return;
    }

    setStatus('loading');
    runCapture(defaultCaptureTargetId);

    return stopPolling;
  }, [defaultCaptureTargetId, runCapture, stopPolling]);

  const currentTitle = targets.find((t) => t.id === defaultCaptureTargetId)?.title ?? null;

  return {
    targets,
    status,
    imageBase64,
    errorMessage,
    currentTitle,
    defaultCaptureTargetId,
    loadTargets,
    selectTarget,
  };
}
