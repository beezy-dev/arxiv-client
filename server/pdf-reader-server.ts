import { getLocalPdfStatus, readLocalPdfBuffer } from './pdf-proxy.ts';

export class PdfNotDownloadedError extends Error {
  constructor(id: string, version?: string) {
    super(
      `PDF not downloaded locally for ${id}${version ? ` (${version})` : ''}. Run download_paper_pdf first.`,
    );
    this.name = 'PdfNotDownloadedError';
  }
}

export interface PdfPageTextOptions {
  id: string;
  localPdfDir: string;
  version?: string;
  page?: number;
  maxChars?: number;
  charOffset?: number;
}

export interface PdfPageTextResult {
  id: string;
  version: string;
  page: number;
  totalPages: number;
  text: string;
  totalChars: number;
  truncated: boolean;
  nextOffset: number | null;
}

function ensureMinimalPdfJsGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === 'undefined') {
    g.DOMMatrix = class DOMMatrix {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
    };
  }
  if (typeof g.ImageData === 'undefined') {
    g.ImageData = class ImageData {
      width = 0;
      height = 0;
      data = new Uint8ClampedArray(0);
    };
  }
  if (typeof g.Path2D === 'undefined') {
    g.Path2D = class Path2D {};
  }
}

let cachedGetDocument:
  | typeof import('pdfjs-dist/legacy/build/pdf.mjs').getDocument
  | null = null;

async function loadPdfJsGetDocument() {
  if (cachedGetDocument) {
    return cachedGetDocument;
  }
  ensureMinimalPdfJsGlobals();
  const [pdfjs, pdfjsWorker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ]);
  const g = globalThis as Record<string, unknown>;
  if (!g.pdfjsWorker) {
    g.pdfjsWorker = pdfjsWorker;
  }
  cachedGetDocument = pdfjs.getDocument;
  return cachedGetDocument;
}

function joinTextItems(items: ReadonlyArray<unknown>): string {
  const parts: string[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as { str?: string; hasEOL?: boolean };
    if (typeof item.str === 'string') {
      parts.push(item.str);
      parts.push(item.hasEOL ? '\n' : ' ');
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export async function extractLocalPdfPageText(
  options: PdfPageTextOptions,
): Promise<PdfPageTextResult> {
  const status = getLocalPdfStatus(options.id, options.localPdfDir, options.version);
  if (!status.downloaded) {
    throw new PdfNotDownloadedError(options.id, options.version);
  }

  const pdf = await readLocalPdfBuffer(
    options.id,
    options.localPdfDir,
    status.version,
  );
  if (!pdf) {
    throw new PdfNotDownloadedError(options.id, status.version);
  }

  const getDocument = await loadPdfJsGetDocument();
  const loadingTask = getDocument({
    data: new Uint8Array(pdf.buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const doc = await loadingTask.promise;
  try {
    const totalPages = doc.numPages;
    const requestedPage = Math.floor(options.page ?? 1);
    if (requestedPage < 1 || requestedPage > totalPages) {
      throw new Error(
        `Page ${requestedPage} is out of range for ${options.id} (1..${totalPages}).`,
      );
    }

    const pdfPage = await doc.getPage(requestedPage);
    const textContent = await pdfPage.getTextContent();
    const fullText = joinTextItems(textContent.items);

    const maxChars = Math.min(50_000, Math.max(100, Math.floor(options.maxChars ?? 8_000)));
    const charOffset = Math.max(0, Math.floor(options.charOffset ?? 0));
    const slice = fullText.slice(charOffset, charOffset + maxChars);
    const nextEnd = charOffset + slice.length;
    const truncated = nextEnd < fullText.length;

    return {
      id: status.id,
      version: status.version,
      page: requestedPage,
      totalPages,
      text: slice,
      totalChars: fullText.length,
      truncated,
      nextOffset: truncated ? nextEnd : null,
    };
  } finally {
    await doc.destroy();
  }
}
