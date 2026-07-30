'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { readText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from 'sonner';

const POLL_INTERVAL_MS = 2000;

// Matches explicit GitHub URLs only (https or git@ssh form) - not bare "owner/repo"
// shorthand, to keep false positives rare. Repo/owner groups are greedy: [\w.-]+
// naturally stops at the first "/", "?", "#", or whitespace, so it correctly captures
// the whole repo name (a lazy quantifier here would instead match only the first
// character, since everything following it is optional).
const GITHUB_URL_PATTERN =
  /(?:https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)|git@github\.com:([\w.-]+)\/([\w.-]+?)\.git)/i;

function extractGithubRepoUrl(text: string): string | null {
  const match = GITHUB_URL_PATTERN.exec(text);
  if (!match) return null;
  const owner = match[1] ?? match[3];
  const repo = (match[2] ?? match[4])?.replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  return `https://github.com/${owner}/${repo}`;
}

export interface ActiveRepoStatus {
  repo_url: string;
  project_name: string;
  local_path: string;
  indexed_at: string;
  nodes: number;
  edges: number;
}

interface InterviewSettingsDto {
  clipboard_watch_enabled: boolean;
}

/**
 * Polls the clipboard for GitHub repo URLs (when enabled in Interview settings) and
 * tracks the currently active/indexed repo. `detectedUrl` only populates when the
 * clipboard's URL differs from the active repo, so RepoStatusStrip's prompt naturally
 * disappears once `cloneAndIndex` succeeds and the active repo catches up.
 */
export function useClipboardRepoDetection() {
  const [enabled, setEnabled] = useState(false);
  const [activeRepo, setActiveRepo] = useState<ActiveRepoStatus | null>(null);
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const [isIndexing, setIsIndexing] = useState(false);
  const [isForgetting, setIsForgetting] = useState(false);
  const lastClipboardRef = useRef<string>('');

  const loadActiveRepo = useCallback(() => {
    invoke<ActiveRepoStatus | null>('api_get_active_repo_status')
      .then(setActiveRepo)
      .catch((error) => console.error('Failed to load active repo status:', error));
  }, []);

  useEffect(() => {
    const loadEnabled = async () => {
      try {
        const settings = await invoke<InterviewSettingsDto>('api_get_interview_settings');
        setEnabled(settings.clipboard_watch_enabled);
      } catch (error) {
        console.error('Failed to load clipboard-watch setting:', error);
      }
    };
    loadEnabled();
    loadActiveRepo();

    const handleChanged = (event: Event) => {
      const custom = event as CustomEvent<{ enabled: boolean }>;
      setEnabled(custom.detail.enabled);
    };
    window.addEventListener('interview-clipboard-watch-changed', handleChanged);
    return () => window.removeEventListener('interview-clipboard-watch-changed', handleChanged);
  }, [loadActiveRepo]);

  useEffect(() => {
    if (!enabled) {
      setDetectedUrl(null);
      return;
    }

    const interval = setInterval(async () => {
      try {
        const text = await readText();
        if (!text || text === lastClipboardRef.current) return;
        lastClipboardRef.current = text;

        const repoUrl = extractGithubRepoUrl(text);
        setDetectedUrl(repoUrl && repoUrl !== activeRepo?.repo_url ? repoUrl : null);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/not allowed|permission/i.test(message)) {
          // Loud on purpose: this means the clipboard-manager Tauri capability is
          // missing/misconfigured, not a transient/expected clipboard read failure.
          console.error('Clipboard read denied - check the clipboard-manager permission in tauri.conf.json:', message);
        } else {
          console.debug('Clipboard read skipped:', message);
        }
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [enabled, activeRepo?.repo_url]);

  const cloneAndIndex = useCallback(async (url: string) => {
    setIsIndexing(true);
    const toastId = toast.loading(`Cloning and indexing ${url}...`);
    try {
      const summary = await invoke<{ repo_url: string; nodes: number; edges: number }>(
        'clone_and_index_repo',
        { repoUrl: url },
      );
      toast.success(`Indexed ${summary.nodes} symbols from ${summary.repo_url}`, { id: toastId });
      setDetectedUrl(null);
      loadActiveRepo();
    } catch (error) {
      toast.error('Failed to clone/index repo', {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsIndexing(false);
    }
  }, [loadActiveRepo]);

  const forgetRepo = useCallback(async () => {
    setIsForgetting(true);
    try {
      await invoke('api_clear_active_repo');
      setActiveRepo(null);
      toast.success('Repo forgotten');
    } catch (error) {
      toast.error('Failed to forget repo', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsForgetting(false);
    }
  }, []);

  return { enabled, activeRepo, detectedUrl, cloneAndIndex, isIndexing, forgetRepo, isForgetting };
}
