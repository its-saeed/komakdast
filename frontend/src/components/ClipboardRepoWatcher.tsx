'use client';

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { readText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from 'sonner';

const POLL_INTERVAL_MS = 2000;
const PROMPT_TOAST_DURATION_MS = 15000;

// Matches explicit GitHub URLs only (https or git@ssh form) - not bare "owner/repo"
// shorthand, to keep false-positive popups rare on arbitrary copied text. Repo/owner
// groups are greedy: [\w.-]+ naturally stops at the first "/", "?", "#", or whitespace,
// so it correctly captures the whole repo name (a lazy quantifier here would instead
// match only the first character, since everything following it is optional).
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

interface InterviewSettingsDto {
  clipboard_watch_enabled: boolean;
}

export function ClipboardRepoWatcher() {
  const [enabled, setEnabled] = useState(false);
  const lastClipboardRef = useRef<string>('');
  const lastPromptedUrlRef = useRef<string | null>(null);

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

    const handleChanged = (event: Event) => {
      const custom = event as CustomEvent<{ enabled: boolean }>;
      setEnabled(custom.detail.enabled);
    };
    window.addEventListener('interview-clipboard-watch-changed', handleChanged);
    return () => window.removeEventListener('interview-clipboard-watch-changed', handleChanged);
  }, []);

  const handleConfirm = async (repoUrl: string) => {
    const toastId = toast.loading(`Cloning and indexing ${repoUrl}...`);
    try {
      const summary = await invoke<{ repo_url: string; nodes: number; edges: number }>(
        'clone_and_index_repo',
        { repoUrl },
      );
      toast.success(`Indexed ${summary.nodes} symbols from ${summary.repo_url}`, { id: toastId });
    } catch (error) {
      toast.error('Failed to clone/index repo', {
        id: toastId,
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  useEffect(() => {
    if (!enabled) return;

    const interval = setInterval(async () => {
      try {
        const text = await readText();
        if (!text || text === lastClipboardRef.current) return;
        lastClipboardRef.current = text;

        const repoUrl = extractGithubRepoUrl(text);
        if (repoUrl && repoUrl !== lastPromptedUrlRef.current) {
          lastPromptedUrlRef.current = repoUrl;
          toast(`GitHub repository detected: ${repoUrl}`, {
            description: 'Clone and index it so Ask can reference its code?',
            duration: PROMPT_TOAST_DURATION_MS,
            action: {
              label: 'Clone & Index',
              onClick: () => handleConfirm(repoUrl),
            },
            cancel: {
              label: 'Dismiss',
              onClick: () => {},
            },
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/not allowed|permission/i.test(message)) {
          // Loud on purpose: this means the clipboard-manager Tauri capability is
          // missing/misconfigured, not a transient/expected clipboard read failure.
          console.error('Clipboard read denied - check the clipboard-manager permission in tauri.conf.json:', message);
        } else {
          // Clipboard may be empty/non-text/unavailable - not worth surfacing to the user
          console.debug('Clipboard read skipped:', message);
        }
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [enabled]);

  return null;
}
