import katex from 'katex';

export interface MathSegment {
  type: 'text' | 'inline-math' | 'display-math';
  value: string;
}

/**
 * Splits text containing `$...$` and `$$...$$` LaTeX expressions into safe
 * typed segments. Escaped `\$` sequences stay as literal `$` text.
 */
export function parseMathSegments(input: string): MathSegment[] {
  if (!input) return [];
  const segments: MathSegment[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (textBuf.length > 0) {
      segments.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < input.length) {
    if (input[i] === '\\' && input[i + 1] === '$') {
      textBuf += '$';
      i += 2;
      continue;
    }

    if (input[i] === '$' && input[i + 1] === '$') {
      const end = findClosingDelimiter(input, i + 2, '$$');
      if (end !== -1 && end > i + 2) {
        flushText();
        segments.push({
          type: 'display-math',
          value: input.slice(i + 2, end).trim(),
        });
        i = end + 2;
        continue;
      }
      textBuf += '$$';
      i += 2;
      continue;
    }

    if (input[i] === '$') {
      const end = findClosingDelimiter(input, i + 1, '$');
      if (end !== -1 && end > i + 1) {
        const inner = input.slice(i + 1, end);
        // Avoid treating plain currency ranges like "$5 and $10" across long prose
        const looksLikeMath =
          !/^\d+([.,]\d+)?\s/.test(inner) && inner.length < 400;
        if (looksLikeMath) {
          flushText();
          segments.push({
            type: 'inline-math',
            value: inner,
          });
          i = end + 1;
          continue;
        }
      }
      textBuf += '$';
      i += 1;
      continue;
    }

    textBuf += input[i];
    i += 1;
  }

  flushText();
  return segments;
}

function findClosingDelimiter(
  input: string,
  fromIndex: number,
  delimiter: '$' | '$$',
): number {
  let idx = fromIndex;
  while (idx < input.length) {
    if (input[idx] === '\\') {
      idx += 2;
      continue;
    }
    if (delimiter === '$$') {
      if (input[idx] === '$' && input[idx + 1] === '$') {
        return idx;
      }
    } else if (input[idx] === '$') {
      return idx;
    }
    idx += 1;
  }
  return -1;
}

export function renderLatexToHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return '';
  }
}
