import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARXIV_KAGGLE_DATASET_URL } from '../../server/types.ts';
import { SettingsPanel } from '@/components/SourcesPanel';

describe('SettingsPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows arXiv Kaggle link, updates snapshot path, opens Help, and manages Personal/Gutenberg tabs', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === '/api/settings/arxiv' && (!init?.method || init.method === 'GET')) {
          return new Response(
            JSON.stringify({
              metadataPath: '/data/arxiv-metadata-oai-snapshot.json',
              exists: true,
              fileSizeBytes: 1024 * 1024,
              cacheDir: '/data/.arxiv-cache',
              localPdfDir: '/data/.arxiv-cache/pdfs',
              dbPath: '/data/.arxiv-cache/arxiv-index.sqlite',
              kaggleUrl: ARXIV_KAGGLE_DATASET_URL,
              indexStatus: {
                mode: 'indexed',
                indexedCount: 100,
                estimatedTotal: 100,
                progressPercent: 100,
                fileSizeBytes: 1024 * 1024,
                filePath: 'arxiv-metadata-oai-snapshot.json',
                error: null,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === '/api/settings/arxiv' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              metadataPath: '/new/arxiv-metadata-oai-snapshot.json',
              exists: true,
              fileSizeBytes: 2048 * 1024,
              cacheDir: '/data/.arxiv-cache',
              localPdfDir: '/data/.arxiv-cache/pdfs',
              dbPath: '/data/.arxiv-cache/arxiv-index.sqlite',
              kaggleUrl: ARXIV_KAGGLE_DATASET_URL,
              indexStatus: {
                mode: 'indexing',
                indexedCount: 0,
                estimatedTotal: null,
                progressPercent: 0,
                fileSizeBytes: 2048 * 1024,
                filePath: 'arxiv-metadata-oai-snapshot.json',
                error: null,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === '/api/personal/sources' && (!init?.method || init.method === 'GET')) {
          return new Response(JSON.stringify({ sources: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url === '/api/personal/sources' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              source: {
                id: 'notes-1234',
                name: 'My Notes',
                path: '/tmp/notes',
                addedAt: '2026-12-30T00:00:00Z',
              },
              scan: {
                scanned: 3,
                indexed: 3,
                removed: 0,
                summary: {
                  id: 'personal',
                  name: 'Personal Library',
                  description: '',
                  enabled: true,
                  itemCount: 3,
                  downloadedCount: 3,
                  status: 'ready',
                },
              },
            }),
            { status: 201, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url === '/api/gutenberg/sync' && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              imported: 25,
              summary: {
                id: 'gutenberg',
                name: 'Project Gutenberg',
                description: '',
                enabled: true,
                itemCount: 25,
                downloadedCount: 0,
                status: 'ready',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      });

    const onCataloguesChanged = vi.fn();
    const onArxivSettingsChanged = vi.fn();
    const onOpenHelp = vi.fn();
    const user = userEvent.setup();

    render(
      <SettingsPanel
        catalogues={[]}
        selectedPapers={[]}
        onRemovePaper={vi.fn()}
        onClearSelection={vi.fn()}
        onCataloguesChanged={onCataloguesChanged}
        onArxivSettingsChanged={onArxivSettingsChanged}
        onOpenHelp={onOpenHelp}
        onNotify={vi.fn()}
      />,
    );

    // Verify tab order matches sidebar: arXiv, Project Gutenberg, Personal Folders, Embeddings
    const tabLabels = screen.getAllByRole('tab').map((el) => el.textContent);
    expect(tabLabels).toEqual([
      'arXiv',
      'Project Gutenberg',
      'Personal Folders',
      'Embeddings',
    ]);
    expect(screen.queryByRole('tab', { name: /Bulk/i })).not.toBeInTheDocument();

    // Default tab is arXiv with Kaggle URL, consolidated GCS Bulk panel, and Help button
    const kaggleLink = await screen.findByRole('link', {
      name: ARXIV_KAGGLE_DATASET_URL,
    });
    expect(kaggleLink).toHaveAttribute('href', ARXIV_KAGGLE_DATASET_URL);
    expect(screen.getByText(/Google Cloud Storage/i)).toBeInTheDocument();

    const pathInput = screen.getByLabelText('JSON Index File Path');
    await waitFor(() => {
      expect(pathInput).toHaveValue('/data/arxiv-metadata-oai-snapshot.json');
    });

    await user.clear(pathInput);
    await user.type(pathInput, '/new/arxiv-metadata-oai-snapshot.json');
    await user.click(screen.getByRole('button', { name: /Save & Index/i }));

    await waitFor(() => {
      expect(onArxivSettingsChanged).toHaveBeenCalledTimes(1);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/settings/arxiv',
      expect.objectContaining({ method: 'POST' }),
    );

    await user.click(screen.getByRole('button', { name: 'Open Settings Help' }));
    expect(onOpenHelp).toHaveBeenCalledWith('arxiv');

    // Switch to Personal Folders tab
    await user.click(screen.getByRole('tab', { name: 'Personal Folders' }));
    await user.type(screen.getByLabelText('Personal folder path'), '/tmp/notes');
    await user.type(screen.getByLabelText('Personal folder label'), 'My Notes');
    await user.click(screen.getByRole('button', { name: /Add & Scan/i }));

    await waitFor(() => {
      expect(screen.getByText('My Notes')).toBeInTheDocument();
    });

    // Switch to Project Gutenberg tab
    await user.click(screen.getByRole('tab', { name: 'Project Gutenberg' }));
    await user.click(screen.getByRole('button', { name: /Sync Official Catalog CSV/i }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/gutenberg/sync',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });
});
