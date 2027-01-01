import { Fragment, type ReactNode } from 'react';
import { MathText } from '@/components/MathText';
import { cn } from '@/lib/utils';

export interface MarkdownViewProps {
  markdown: string;
  highlightTerms?: ReadonlyArray<string>;
  className?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function renderHighlightedText(
  text: string,
  terms: ReadonlyArray<string> | undefined,
  keyPrefix: string,
): ReactNode {
  const cleanTerms = Array.from(
    new Set(
      (terms ?? [])
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).sort((a, b) => b.length - a.length);

  if (cleanTerms.length === 0 || !text) {
    return text;
  }

  const pattern = new RegExp(`(${cleanTerms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  if (parts.length <= 1) return text;

  return parts.map((part, idx) => {
    const isMatch = idx % 2 === 1;
    if (!isMatch) {
      return <Fragment key={`${keyPrefix}-t-${idx}`}>{part}</Fragment>;
    }
    return (
      <mark
        key={`${keyPrefix}-m-${idx}`}
        className="rounded-xs bg-warning-soft px-0.5 text-foreground"
      >
        {part}
      </mark>
    );
  });
}

function renderInline(
  text: string,
  highlightTerms: ReadonlyArray<string> | undefined,
  keyPrefix: string,
): ReactNode {
  // Split inline code, bold, italic, and math segments safely
  const tokenRe =
    /(\$\$[\s\S]+?\$\$|\$[^$\n]+\$|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  const nodes: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(
        <Fragment key={`${keyPrefix}-plain-${partIdx++}`}>
          {renderHighlightedText(
            text.slice(lastIdx, match.index),
            highlightTerms,
            `${keyPrefix}-p-${partIdx}`,
          )}
        </Fragment>,
      );
    }

    const token = match[0];
    const k = `${keyPrefix}-tok-${partIdx++}`;
    if (token.startsWith('$$') || token.startsWith('$')) {
      nodes.push(<MathText key={k} text={token} />);
    } else if (token.startsWith('`')) {
      nodes.push(
        <code
          key={k}
          className="rounded bg-background-subtle px-1 py-0.5 font-mono text-[0.85em] text-foreground"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(
        <strong key={k} className="font-semibold text-foreground">
          {renderHighlightedText(token.slice(2, -2), highlightTerms, k)}
        </strong>,
      );
    } else if (token.startsWith('*')) {
      nodes.push(
        <em key={k} className="italic">
          {renderHighlightedText(token.slice(1, -1), highlightTerms, k)}
        </em>,
      );
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(
      <Fragment key={`${keyPrefix}-tail`}>
        {renderHighlightedText(
          text.slice(lastIdx),
          highlightTerms,
          `${keyPrefix}-tail`,
        )}
      </Fragment>,
    );
  }

  return nodes;
}

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'paragraph'; text: string };

function parseBlocks(markdown: string): Block[] {
  if (typeof markdown !== 'string' || !markdown) {
    return [];
  }
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        t.startsWith('```') ||
        t.startsWith('>') ||
        /^(?:---|\*\*\*|___)$/.test(t) ||
        /^#{1,4}\s+/.test(t) ||
        /^[-*]\s+/.test(t) ||
        /^\d+\.\s+/.test(t)
      ) {
        break;
      }
      paraLines.push(t);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

export function MarkdownView({
  markdown,
  highlightTerms,
  className,
}: MarkdownViewProps) {
  const blocks = parseBlocks(markdown);

  return (
    <div className={cn('space-y-3 text-sm leading-relaxed text-foreground', className)}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        if (block.type === 'hr') {
          return <hr key={key} className="my-4 border-border" />;
        }
        if (block.type === 'code') {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-lg border border-border bg-background-subtle p-3 font-mono text-xs text-foreground"
            >
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={key}
              className="border-l-2 border-primary/50 pl-3 italic text-muted-foreground"
            >
              {renderInline(block.text, highlightTerms, key)}
            </blockquote>
          );
        }
        if (block.type === 'ul') {
          return (
            <ul key={key} className="list-disc pl-5 space-y-1">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderInline(item, highlightTerms, `${key}-li-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.type === 'ol') {
          return (
            <ol key={key} className="list-decimal pl-5 space-y-1">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}-li-${itemIdx}`}>
                  {renderInline(item, highlightTerms, `${key}-li-${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }
        if (block.type === 'heading') {
          const content = renderInline(block.text, highlightTerms, key);
          if (block.level === 1) {
            return (
              <h1 key={key} className="text-xl font-bold tracking-tight text-foreground pt-2">
                {content}
              </h1>
            );
          }
          if (block.level === 2) {
            return (
              <h2 key={key} className="text-lg font-semibold tracking-tight text-foreground pt-2 border-b border-border pb-1">
                {content}
              </h2>
            );
          }
          if (block.level === 3) {
            return (
              <h3 key={key} className="text-base font-semibold text-foreground pt-1">
                {content}
              </h3>
            );
          }
          return (
            <h4 key={key} className="text-sm font-semibold text-foreground pt-1">
              {content}
            </h4>
          );
        }
        return (
          <p key={key} className="text-foreground/95">
            {renderInline(block.text, highlightTerms, key)}
          </p>
        );
      })}
    </div>
  );
}
