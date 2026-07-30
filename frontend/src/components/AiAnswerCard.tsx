import React from 'react';

interface AiAnswerCardProps {
  questionContext?: string;
  answer: string;
}

// Splits fenced code blocks (```lang\n...\n```) out of an answer so they render in a
// monospace block, separate from prose paragraphs. No syntax highlighting yet - this is
// explicitly deferred - but keeping code segments structurally distinct means a
// highlighter (e.g. shiki/prism) can be dropped into the <pre>/<code> below later without
// restructuring how answers are rendered.
function renderAnswerContent(answer: string): React.ReactNode[] {
  const parts = answer.split(/```(?:\w*)\n?([\s\S]*?)```/g);
  // String.split with one capturing group interleaves: [text, code, text, code, ..., text]
  const nodes: React.ReactNode[] = [];

  parts.forEach((part, index) => {
    const isCode = index % 2 === 1;
    if (!part) return;

    if (isCode) {
      nodes.push(
        <pre
          key={`code-${index}`}
          className="bg-gray-900 text-gray-100 rounded-md p-3 overflow-x-auto text-sm my-2 font-mono"
        >
          <code>{part.replace(/\n$/, '')}</code>
        </pre>
      );
    } else if (part.trim()) {
      nodes.push(
        <p key={`text-${index}`} className="whitespace-pre-wrap leading-relaxed">
          {part.trim()}
        </p>
      );
    }
  });

  return nodes;
}

export function AiAnswerCard({ questionContext, answer }: AiAnswerCardProps) {
  return (
    <div className="border rounded-lg bg-white p-4 shadow-sm">
      {questionContext && (
        <div className="text-xs font-semibold text-gray-500 mb-2">Q: {questionContext}</div>
      )}
      <div className="text-sm text-gray-800 space-y-1">
        {renderAnswerContent(answer)}
      </div>
    </div>
  );
}
