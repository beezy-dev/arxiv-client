import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/mock-pdf.worker.mjs',
}));

import { DocumentReaderDialog } from '@/components/DocumentReaderDialog';

describe('DocumentReaderDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows on-demand download buttons for Gutenberg book, downloads EPUB, and renders content', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '1342', format: 'epub', sizeBytes: 1234 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            catalogueId: 'gutenberg',
            itemId: '1342',
            canonicalId: 'gutenberg:1342',
            version: 'epub',
            pageCount: 2,
            pages: [
              { pageNum: 1, markdown: '# Chapter I\nIt is a truth universally acknowledged.', charCount: 48, lowText: false, hasImages: false },
              { pageNum: 2, markdown: '# Chapter II\nMr. Bennet was among the earliest.', charCount: 42, lowText: false, hasImages: false },
            ],
            fullMarkdown: '# Chapter I',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = userEvent.setup();
    render(
      <DocumentReaderDialog
        item={{
          catalogueId: 'gutenberg',
          id: '1342',
          canonicalId: 'gutenberg:1342',
          title: 'Pride and Prejudice',
          authors: 'Jane Austen',
          summary: 'Classic novel.',
          tags: ['Literature'],
          format: 'epub',
          availableFormats: ['epub', 'txt'],
          downloaded: false,
        }}
        highlightQuery="truth"
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /Download EPUB/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download Plain Text/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Download EPUB/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Chapter I' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Next section' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Chapter II' })).toBeInTheDocument();

    // Jump back via section selector
    await user.selectOptions(screen.getByLabelText('Jump to section'), '1');
    expect(screen.getByRole('heading', { level: 1, name: 'Chapter I' })).toBeInTheDocument();
  });

  it('fetches content with ?version=txt after downloading Plain Text', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '1342', format: 'txt', sizeBytes: 512 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            catalogueId: 'gutenberg',
            itemId: '1342',
            canonicalId: 'gutenberg:1342',
            version: 'txt',
            pageCount: 1,
            pages: [{ pageNum: 1, markdown: '# Plain Chapter', charCount: 15, lowText: false, hasImages: false }],
            fullMarkdown: '# Plain Chapter',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = userEvent.setup();
    render(
      <DocumentReaderDialog
        item={{
          catalogueId: 'gutenberg',
          id: '1342',
          canonicalId: 'gutenberg:1342',
          title: 'Pride and Prejudice',
          authors: 'Jane Austen',
          summary: 'Classic novel.',
          tags: ['Literature'],
          format: 'epub',
          availableFormats: ['epub', 'txt'],
          downloaded: false,
        }}
        onClose={vi.fn()}
        onNotify={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Download Plain Text/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Plain Chapter' })).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/items/gutenberg/1342/content?version=txt',
      expect.anything(),
    );
  });
});
