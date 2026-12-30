import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';

const renderMock = vi.fn(() => ({
  promise: Promise.resolve(),
  cancel: vi.fn(),
}));
const getTextContentMock = vi.fn(async () => ({
  items: [
    {
      str: 'Prompt diphoton cross section',
      transform: [1, 0, 0, 1, 72, 700],
      width: 160,
      height: 12,
    },
  ],
}));
const getPageMock = vi.fn(async () => ({
  getViewport: ({ scale }: { scale: number }) => ({
    width: 600 * scale,
    height: 800 * scale,
    transform: [scale, 0, 0, -scale, 0, 800 * scale],
  }),
  render: renderMock,
  getTextContent: getTextContentMock,
}));
const destroyDocMock = vi.fn(async () => {});
const getDocumentMock = vi.fn();

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (args: unknown) => getDocumentMock(args),
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/mock-pdf.worker.mjs',
}));

import { PdfReader } from '@/components/PdfReader';

const PAPER: ArxivPaper = {
  id: '0704.0001',
  submitter: 'Pavel Nadolsky',
  authors: 'C. Balázs',
  title: 'Test Paper',
  comments: null,
  'journal-ref': null,
  doi: null,
  'report-no': null,
  categories: 'hep-ph',
  license: null,
  abstract: 'Abstract',
  versions: [
    { version: 'v1', created: 'Mon, 2 Apr 2007 19:18:42 GMT' },
    { version: 'v2', created: 'Tue, 24 Jul 2007 20:10:27 GMT' },
  ],
  update_date: '2008-11-26',
};

describe('PdfReader', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 3,
        getPage: getPageMock,
        destroy: destroyDocMock,
      }),
      destroy: vi.fn(async () => {}),
    });
  });

  it('does not auto-download when inspecting; downloads on click and opens local copy', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v2',
            downloaded: false,
            sizeBytes: null,
            relativePath: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v2',
            downloaded: true,
            sizeBytes: 2048,
            relativePath: 'arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
            source: 'gcs',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const onNotify = vi.fn();
    const user = userEvent.setup();
    render(<PdfReader paper={PAPER} onNotify={onNotify} />);

    // Wait for status check to finish
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Download' }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('PDF not downloaded locally')).toBeInTheDocument();
    expect(getDocumentMock).not.toHaveBeenCalled();

    // Choose GCS source and click Download
    await user.selectOptions(
      screen.getByRole('combobox', { name: /Select PDF source/i }),
      'gcs',
    );
    await user.click(screen.getByRole('button', { name: 'Download' }));

    await waitFor(() => {
      expect(screen.getByText('/ 3')).toBeInTheDocument();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/pdf-status/0704.0001?version=v2',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/pdf-download/0704.0001?source=gcs&version=v2',
      { method: 'POST' },
    );
    expect(screen.getByText(/Stored locally/i)).toBeInTheDocument();
    expect(getDocumentMock).toHaveBeenCalledWith({
      url: '/api/pdf/0704.0001?version=v2',
      withCredentials: false,
    });
    expect(onNotify).toHaveBeenCalledWith(
      expect.stringContaining('0704.0001'),
    );
  });

  it('loads already-downloaded local PDF immediately and supports navigation, zoom, version switch, and Native viewer', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v2',
            downloaded: true,
            sizeBytes: 4096,
            relativePath: 'arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
            source: 'local',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v1',
            downloaded: false,
            sizeBytes: null,
            relativePath: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = userEvent.setup();
    render(<PdfReader paper={PAPER} />);

    await waitFor(() => {
      expect(screen.getByText('/ 3')).toBeInTheDocument();
    });
    expect(screen.getByText(/Stored locally \(4\.00 KB\)/)).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Next PDF page/i }));
    await waitFor(() => {
      expect(getPageMock).toHaveBeenCalledWith(2);
    });

    await user.click(screen.getByRole('button', { name: /Zoom in PDF/i }));
    expect(screen.getByText('140%')).toBeInTheDocument();

    // Switch to Native iframe viewer (should preserve page 2 via #page=2)
    await user.click(screen.getByRole('button', { name: 'Native' }));
    const iframe = screen.getByTitle('PDF document for 0704.0001');
    expect(iframe).toBeInTheDocument();
    expect(iframe).toHaveAttribute('src', '/api/pdf/0704.0001?version=v2#page=2');

    // Switch to version that isn't downloaded yet -> shows Download button
    await user.selectOptions(
      screen.getByRole('combobox', { name: /Select paper version/i }),
      'v1',
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Download' }),
      ).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/pdf-status/0704.0001?version=v1',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('shows error alert with retry and source switch when Download fails', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v2',
            downloaded: false,
            sizeBytes: null,
            relativePath: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: 'Upstream HTTP 502' }),
          { status: 502, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v2',
            downloaded: true,
            sizeBytes: 1024,
            relativePath: 'arxiv/arxiv/pdf/0704/0704.0001v2.pdf',
            source: 'gcs',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = userEvent.setup();
    render(<PdfReader paper={PAPER} />);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Download' }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Upstream HTTP 502');
    });
    expect(screen.getByRole('link', { name: /Open on arXiv/i })).toHaveAttribute(
      'href',
      'https://arxiv.org/pdf/0704.0001v2',
    );

    await user.click(
      screen.getByRole('button', { name: /Switch to GCS Bucket/i }),
    );
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => {
      expect(screen.getByText('/ 3')).toBeInTheDocument();
    });
  });

  it('jumps to initialPage/initialVersion, renders highlight overlays, and supports Markdown & Side-by-Side modes', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: '0704.0001',
            version: 'v1',
            downloaded: true,
            sizeBytes: 4096,
            relativePath: 'arxiv/arxiv/pdf/0704/0704.0001v1.pdf',
            source: 'local',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            catalogueId: 'arxiv',
            itemId: '0704.0001',
            canonicalId: 'arxiv:0704.0001',
            version: 'v1',
            pageCount: 3,
            pages: [
              { pageNum: 1, markdown: '### Intro\nPage one body', charCount: 24, lowText: false, hasImages: false },
              { pageNum: 2, markdown: '### Methods\nPage two body', charCount: 25, lowText: false, hasImages: false },
              { pageNum: 3, markdown: '### Results\nDiphoton peak confirmed.', charCount: 36, lowText: false, hasImages: false },
            ],
            fullMarkdown: '## Page 1\n\nIntro',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const user = userEvent.setup();
    render(
      <PdfReader
        paper={PAPER}
        initialPage={3}
        initialVersion="v1"
        highlightQuery="diphoton"
      />,
    );

    await waitFor(() => {
      expect(getPageMock).toHaveBeenCalledWith(3);
    });
    await waitFor(() => {
      expect(screen.getAllByTestId('pdf-highlight-box').length).toBeGreaterThan(0);
    });

    await user.click(screen.getByRole('button', { name: 'Markdown' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: 'Results' })).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/passages/markdown/0704.0001?version=v1',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await user.click(screen.getByRole('button', { name: 'Side-by-Side' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: 'Results' })).toBeInTheDocument();
      expect(screen.getByLabelText(/Page 3 of 3 for 0704.0001/)).toBeInTheDocument();
    });
  });
});
