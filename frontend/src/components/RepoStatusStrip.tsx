'use client';

import { GitBranch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useClipboardRepoDetection } from '@/hooks/useClipboardRepoDetection';

// Persistent strip showing the currently linked/indexed repo, plus an inline
// Clone & Index prompt (no popup) whenever the clipboard holds a different GitHub URL.
export function RepoStatusStrip() {
  const { enabled, activeRepo, detectedUrl, cloneAndIndex, isIndexing, forgetRepo, isForgetting } =
    useClipboardRepoDetection();

  if (!enabled && !activeRepo) return null;

  return (
    <div className="w-full bg-white border-t border-gray-200 px-4 py-2 text-sm space-y-1">
      <div className="flex items-center gap-2 text-gray-600 min-w-0">
        <GitBranch className="w-4 h-4 flex-shrink-0" />
        {activeRepo ? (
          <>
            <span className="truncate flex-1">
              {activeRepo.repo_url}{' '}
              <span className="text-gray-400">
                ({activeRepo.nodes} symbols, {activeRepo.edges} relationships)
              </span>
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={forgetRepo}
              disabled={isForgetting}
              className="flex-shrink-0"
            >
              {isForgetting ? 'Forgetting...' : 'Forget'}
            </Button>
          </>
        ) : (
          <span className="text-gray-400">No repo linked</span>
        )}
      </div>

      {detectedUrl && (
        <div className="flex items-center gap-2">
          <span className="text-gray-600 truncate flex-1">
            GitHub repo detected in clipboard: {detectedUrl}
          </span>
          <Button size="sm" onClick={() => cloneAndIndex(detectedUrl)} disabled={isIndexing}>
            {isIndexing ? 'Indexing...' : 'Clone & Index'}
          </Button>
        </div>
      )}
    </div>
  );
}
