import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SourcesPanel } from '@/components/SourcesPanel';

describe('SourcesPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('adds a personal folder and syncs Gutenberg catalog', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ sources: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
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
        ),
      )
      .mockResolvedValueOnce(
        new Response(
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
        ),
      );

    const onCataloguesChanged = vi.fn();
    const user = userEvent.setup();

    render(
      <SourcesPanel
        catalogues={[]}
        selectedPapers={[]}
        onRemovePaper={vi.fn()}
        onClearSelection={vi.fn()}
        onCataloguesChanged={onCataloguesChanged}
        onNotify={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText('Personal folder path'), '/tmp/notes');
    await user.type(screen.getByLabelText('Personal folder label'), 'My Notes');
    await user.click(screen.getByRole('button', { name: /Add & Scan/i }));

    await waitFor(() => {
      expect(screen.getByText('My Notes')).toBeInTheDocument();
    });
    expect(onCataloguesChanged).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('tab', { name: 'Project Gutenberg' }));
    await user.click(screen.getByRole('button', { name: /Sync Official Catalog CSV/i }));
    await waitFor(() => {
      expect(onCataloguesChanged).toHaveBeenCalledTimes(2);
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/gutenberg/sync',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
