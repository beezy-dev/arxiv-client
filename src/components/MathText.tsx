import { useMemo } from 'react';
import { parseMathSegments, renderLatexToHtml } from '@/lib/math';

export interface MathTextProps {
  text: string;
  className?: string;
}

export function MathText({ text, className }: MathTextProps) {
  const segments = useMemo(() => parseMathSegments(text), [text]);

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <span key={idx}>{seg.value}</span>;
        }
        const displayMode = seg.type === 'display-math';
        const html = renderLatexToHtml(seg.value, displayMode);
        if (!html) {
          return (
            <code key={idx} className="font-mono text-xs">
              {displayMode ? `$$${seg.value}$$` : `$${seg.value}$`}
            </code>
          );
        }
        return displayMode ? (
          <span
            key={idx}
            className="block my-2 overflow-x-auto"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <span
            key={idx}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        );
      })}
    </span>
  );
}
