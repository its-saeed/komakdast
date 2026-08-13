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
import { ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAnswerFontSize } from '@/contexts/AnswerFontSizeContext';

interface AiAnswerCardProps {
  answer: string;
  embedded?: boolean;
  appearance?: 'default' | 'overlay';
  isStreaming?: boolean;
  answerSuggestions?: string[];
  onSuggestion?: (instruction: string) => void;
  suggestionsDisabled?: boolean;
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
    'prose prose-lg max-w-none',
    isOverlay ? 'prose-invert' : 'prose-slate',
    'prose-p:my-2.5 prose-p:whitespace-pre-wrap first:prose-p:mt-0 last:prose-p:mb-0',
    'prose-headings:mb-2 prose-headings:mt-5 first:prose-headings:mt-0 prose-headings:font-semibold prose-headings:tracking-tight',
    'prose-headings:text-[length:var(--answer-heading-size)]',
    isOverlay ? 'prose-headings:text-slate-300' : 'prose-headings:text-slate-500',
    'prose-strong:font-semibold',
    isOverlay ? 'prose-strong:text-white' : 'prose-strong:text-slate-950',
    'prose-ul:my-3 prose-ul:space-y-1.5 prose-ol:my-3 prose-ol:space-y-1.5 prose-li:my-0 prose-li:marker:text-blue-500',
    'prose-a:font-medium prose-a:text-blue-600 prose-a:no-underline hover:prose-a:underline',
    'prose-code:font-normal prose-code:before:content-none prose-code:after:content-none',
    isOverlay ? 'prose-code:bg-white/10 prose-code:text-white' : 'prose-code:bg-slate-100 prose-code:text-slate-800',
    isOverlay ? 'prose-table:text-lg' : 'prose-table:text-sm'
  );
}

const ANSWER_SECTION_HEADINGS = new Set([
  'say this first',
  'clarifying questions',
  'why this works',
  'implementation',
  'complexity',
  'edge cases',
  'likely follow-up',
  'trade-offs',
  'key design points',
  'approach',
]);

function answerSectionHeading(children: React.ReactNode): string | null {
  const text = React.Children.toArray(children)
    .filter((child): child is string | number => (
      typeof child === 'string' || typeof child === 'number'
    ))
    .join('')
    .trim();
  return ANSWER_SECTION_HEADINGS.has(text.toLowerCase()) ? text : null;
}

function normalizeAnswerMarkdown(answer: string): string {
  let inCodeFence = false;
  return answer
    .split('\n')
    .flatMap(line => {
      const trimmed = line.trim();
      if (trimmed.startsWith('```')) inCodeFence = !inCodeFence;
      if (!inCodeFence && ANSWER_SECTION_HEADINGS.has(trimmed.toLowerCase())) {
        return ['', `## ${trimmed}`, ''];
      }
      return [line];
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function AiAnswerCard({
  answer,
  embedded = false,
  appearance = 'default',
  isStreaming = false,
  answerSuggestions = [],
  onSuggestion,
  suggestionsDisabled = false,
}: AiAnswerCardProps) {
  const isOverlay = appearance === 'overlay';
  const { scale } = useAnswerFontSize();
  const baseBodySize = isOverlay ? 24 : 17;
  const answerTypography = {
    '--answer-body-size': `${baseBodySize * scale}px`,
    '--answer-heading-size': `${(isOverlay ? 24 : 18) * scale}px`,
    '--answer-line-height': isOverlay ? '1.5' : '1.65',
  } as React.CSSProperties;
  const answerBodyStyle = {
    fontSize: 'var(--answer-body-size)',
    lineHeight: 'var(--answer-line-height)',
  } as React.CSSProperties;

  return (
    <div
      className={appearance === 'overlay' || embedded ? 'w-full bg-transparent' : 'w-full bg-white'}
      style={answerTypography}
    >
      {/* Capped to a comfortable reading measure (~70 characters) rather than stretching to
          the full panel width - the panel itself can be much wider than that on a large
          monitor, and long lines are what make text slow to skim under time pressure. */}
      <div className={cn('max-w-[70ch]', proseClassName(isOverlay))}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h2({ children }) {
              const heading = answerSectionHeading(children);
              const isOpening = heading?.toLowerCase() === 'say this first';
              return (
                <h2 className={cn(
                  isOpening
                    ? 'not-prose mb-3 mt-0 inline-flex rounded-md bg-blue-600 px-2.5 py-1 text-sm font-semibold tracking-wide text-white'
                    : 'border-t pt-4 text-[length:var(--answer-heading-size)] font-semibold tracking-tight',
                  !isOpening && (isOverlay ? 'border-white/15 text-white' : 'border-slate-200 text-slate-950')
                )}>
                  {children}
                </h2>
              );
            },
            p({ children }) {
              const heading = answerSectionHeading(children);
              if (!heading) return <p style={answerBodyStyle}>{children}</p>;

              const isOpening = heading.toLowerCase() === 'say this first';
              return (
                <h2 className={cn(
                  isOpening
                    ? 'not-prose mb-3 mt-0 inline-flex rounded-md bg-blue-600 px-2.5 py-1 text-sm font-semibold tracking-wide text-white'
                    : 'not-prose mb-2 mt-5 border-t pt-4 text-[length:var(--answer-heading-size)] font-semibold tracking-tight',
                  !isOpening && (isOverlay ? 'border-white/15 text-white' : 'border-slate-200 text-slate-950')
                )}>
                  {heading}
                </h2>
              );
            },
            li({ children }) {
              return <li style={answerBodyStyle}>{children}</li>;
            },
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
          {normalizeAnswerMarkdown(answer)}
        </ReactMarkdown>
        {isStreaming && (
          <span
            className="ml-0.5 inline-block h-4 w-1 animate-pulse rounded-full bg-blue-500 align-text-bottom"
            aria-label="AI answer is streaming"
          />
        )}
      </div>
      {!isOverlay && onSuggestion && answerSuggestions.length > 0 && (
        <div className="mt-5 max-w-[70ch] border-t border-slate-200 pt-4">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            Improve this answer
          </p>
          <div className="flex flex-wrap gap-2">
            {answerSuggestions.map(suggestion => (
              <button
                key={suggestion}
                type="button"
                onClick={() => onSuggestion(suggestion)}
                disabled={suggestionsDisabled}
                className="group inline-flex min-h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-left text-xs font-medium leading-4 text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>{suggestion}</span>
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-600"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
