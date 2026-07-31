import React from 'react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import { PictureInPicture2 } from 'lucide-react';
import { toast } from 'sonner';
import { showAiAnswerOverlay } from '@/lib/ai-overlay';
import { usePlatform } from '@/hooks/usePlatform';

interface AiAnswerCardProps {
  questionContext?: string;
  answer: string;
  embedded?: boolean;
  showOverlayAction?: boolean;
  appearance?: 'default' | 'overlay';
}

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('css', css);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);

const LANGUAGE_ALIASES: Record<string, string> = {
  html: 'xml',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  ts: 'typescript',
  tsx: 'typescript',
};

function highlightedCode(code: string, languageHint: string): string {
  const normalizedLanguage = LANGUAGE_ALIASES[languageHint] ?? languageHint;

  if (normalizedLanguage && hljs.getLanguage(normalizedLanguage)) {
    return hljs.highlight(code, { language: normalizedLanguage }).value;
  }

  return hljs.highlightAuto(code).value;
}

// Splits fenced code blocks from prose while preserving their language hint.
function renderAnswerContent(answer: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const fencedCodePattern = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let partIndex = 0;

  const appendProse = (prose: string) => {
    if (!prose.trim()) return;

    nodes.push(
      <p key={`text-${partIndex++}`} className="whitespace-pre-wrap leading-relaxed">
        {prose.trim()}
      </p>
    );
  };

  while ((match = fencedCodePattern.exec(answer)) !== null) {
    appendProse(answer.slice(cursor, match.index));

    const languageHint = match[1].trim().toLowerCase();
    const code = match[2].replace(/^\n|\n$/g, '');
    const displayLanguage = languageHint || 'code';

    nodes.push(
      <div key={`code-${partIndex++}`} className="my-3 overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
        <div className="border-b border-slate-800 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">
          {displayLanguage}
        </div>
        <pre className="hljs m-0 overflow-x-auto p-3 text-sm leading-6">
          <code dangerouslySetInnerHTML={{ __html: highlightedCode(code, languageHint) }} />
        </pre>
      </div>
    );

    cursor = fencedCodePattern.lastIndex;
  }

  appendProse(answer.slice(cursor));

  return nodes;
}

export function AiAnswerCard({
  questionContext,
  answer,
  showOverlayAction = true,
  appearance = 'default',
}: AiAnswerCardProps) {
  const platform = usePlatform();

  const openOverlay = async () => {
    try {
      await showAiAnswerOverlay({ answer, question: questionContext });
    } catch (error) {
      console.error('[AiOverlay] Failed to show answer overlay:', error);
      toast.error('Could not open the AI answer overlay');
    }
  };

  return (
    <div className={appearance === 'overlay' ? 'w-full bg-transparent' : 'w-full bg-white'}>
      {showOverlayAction && platform === 'macos' && (
        <div className="mb-1.5 flex justify-end">
          <button
            type="button"
            onClick={() => void openOverlay()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2"
            aria-label="Show this answer in the always-on-top overlay"
            title="Show in overlay"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
            Overlay
          </button>
        </div>
      )}
      <div className={`space-y-2 text-base md:text-lg ${appearance === 'overlay' ? 'text-white' : 'text-slate-900'}`}>
        {renderAnswerContent(answer)}
      </div>
    </div>
  );
}
