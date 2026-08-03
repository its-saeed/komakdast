'use client';

import React, { useEffect, useId, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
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
import { cn } from '@/lib/utils';

interface AiAnswerCardProps {
  questionContext?: string;
  answer: string;
  embedded?: boolean;
  showOverlayAction?: boolean;
  appearance?: 'default' | 'overlay';
  isStreaming?: boolean;
}

interface AiAnswerOverlayButtonProps {
  answer: string;
  questionContext?: string;
  className?: string;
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

function MermaidDiagram({ code }: { code: string }) {
  const reactId = useId();
  const renderId = `interview-flow-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setError(null);

    void import('mermaid')
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'neutral',
          flowchart: { htmlLabels: false, useMaxWidth: true },
        });
        return mermaid.render(renderId, code);
      })
      .then(result => {
        if (!cancelled) setSvg(result.svg);
      })
      .catch(renderError => {
        console.error('[Mermaid] Failed to render AI diagram:', renderError);
        if (!cancelled) setError('The diagram could not be rendered.');
      });

    return () => {
      cancelled = true;
      document.getElementById(`d${renderId}`)?.remove();
    };
  }, [code, renderId]);

  if (error) {
    return (
      <div className="not-prose my-3 overflow-hidden rounded-lg border border-amber-200 bg-amber-50">
        <div className="border-b border-amber-200 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-amber-700">
          Mermaid source · {error}
        </div>
        <pre className="m-0 overflow-x-auto p-3 text-xs leading-5 text-slate-700"><code>{code}</code></pre>
      </div>
    );
  }

  return (
    <div
      className="not-prose my-3 min-h-24 overflow-x-auto rounded-lg border border-slate-200 bg-white p-3 text-center [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
      aria-label="Algorithm flow diagram"
      aria-busy={!svg}
    >
      {svg ? (
        <div dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="grid min-h-20 place-items-center text-xs text-slate-400">Rendering diagram…</div>
      )}
    </div>
  );
}

// `prose` (Tailwind Typography) gives real structure to the model's markdown - bold terms,
// bullet/numbered lists, and section headers - instead of one flat wall of prose text. This
// is the main lever for "skimmable under interview time pressure": a bolded phrase or a
// bullet list scans far faster than an equivalent paragraph. Fenced code blocks opt out via
// `not-prose` and keep their own highlight.js-based rendering (see the `pre`/`code`
// overrides below) rather than Typography's generic <pre> styling.
function proseClassName(isOverlay: boolean) {
  return cn(
    'prose max-w-none prose-base md:prose-lg',
    isOverlay ? 'prose-invert' : 'prose-slate',
    'prose-p:my-2 prose-p:leading-relaxed prose-p:whitespace-pre-wrap first:prose-p:mt-0 last:prose-p:mb-0',
    'prose-headings:mb-1.5 prose-headings:mt-4 first:prose-headings:mt-0 prose-headings:text-sm prose-headings:font-semibold prose-headings:uppercase prose-headings:tracking-wide',
    isOverlay ? 'prose-headings:text-slate-300' : 'prose-headings:text-slate-500',
    'prose-strong:font-semibold',
    isOverlay ? 'prose-strong:text-white' : 'prose-strong:text-slate-950',
    'prose-ul:my-2 prose-ul:space-y-1 prose-ol:my-2 prose-ol:space-y-1 prose-li:my-0 prose-li:leading-relaxed prose-li:marker:text-blue-500',
    'prose-a:font-medium prose-a:text-blue-600 prose-a:no-underline hover:prose-a:underline',
    'prose-code:font-normal prose-code:before:content-none prose-code:after:content-none',
    isOverlay ? 'prose-code:bg-white/10 prose-code:text-white' : 'prose-code:bg-slate-100 prose-code:text-slate-800',
    'prose-table:text-sm'
  );
}

export function AiAnswerOverlayButton({
  answer,
  questionContext,
  className,
}: AiAnswerOverlayButtonProps) {
  const platform = usePlatform();

  if (platform !== 'macos') return null;

  const openOverlay = async () => {
    try {
      await showAiAnswerOverlay({ answer, question: questionContext });
    } catch (error) {
      console.error('[AiOverlay] Failed to show answer overlay:', error);
      toast.error('Could not open the AI answer overlay');
    }
  };

  return (
    <button
      type="button"
      onClick={() => void openOverlay()}
      className={cn(
        'inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2',
        className
      )}
      aria-label="Show this answer in the always-on-top overlay"
    >
      <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
      Overlay
    </button>
  );
}

export function AiAnswerCard({
  questionContext,
  answer,
  showOverlayAction = true,
  appearance = 'default',
  isStreaming = false,
}: AiAnswerCardProps) {
  const isOverlay = appearance === 'overlay';

  return (
    <div className={appearance === 'overlay' ? 'w-full bg-transparent' : 'w-full bg-white'}>
      {showOverlayAction && (
        <div className="mb-1.5 flex justify-end">
          <AiAnswerOverlayButton answer={answer} questionContext={questionContext} />
        </div>
      )}
      {/* Capped to a comfortable reading measure (~70 characters) rather than stretching to
          the full panel width - the panel itself can be much wider than that on a large
          monitor, and long lines are what make text slow to skim under time pressure. */}
      <div className={cn('max-w-[70ch]', proseClassName(isOverlay))}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            pre({ children }) {
              const codeElement = children as React.ReactElement<{ className?: string; children?: React.ReactNode }>;
              const className = codeElement?.props?.className ?? '';
              const match = /language-(\w+)/.exec(className);
              const languageHint = (match?.[1] ?? '').toLowerCase();
              const codeString = String(codeElement?.props?.children ?? '').replace(/\n$/, '');

              if (languageHint === 'mermaid') {
                return <MermaidDiagram code={codeString} />;
              }

              return (
                <div className="not-prose my-3 overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
                  <div className="border-b border-slate-800 px-3 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-400">
                    {languageHint || 'code'}
                  </div>
                  <pre className="hljs m-0 overflow-x-auto p-3 text-sm leading-6">
                    <code dangerouslySetInnerHTML={{ __html: highlightedCode(codeString, languageHint) }} />
                  </pre>
                </div>
              );
            },
            // Only reached for genuine inline code - fenced blocks are fully handled by the
            // `pre` override above, since remark never wraps inline code in a `pre` element.
            code({ children }) {
              return <code>{children}</code>;
            },
          }}
        >
          {answer}
        </ReactMarkdown>
        {isStreaming && (
          <span
            className="ml-0.5 inline-block h-4 w-1 animate-pulse rounded-full bg-blue-500 align-text-bottom"
            aria-label="AI answer is streaming"
          />
        )}
      </div>
    </div>
  );
}
