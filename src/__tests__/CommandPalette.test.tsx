import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette, type PaletteCommand } from '@/components/CommandPalette';

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // jsdom does not implement <dialog> modal methods
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute('open');
    };
  });

  it('filters commands, runs one with Enter, and closes', async () => {
    const run = vi.fn();
    const onClose = vi.fn();
    const commands: PaletteCommand[] = [
      { id: 'go-map', label: 'Go to Semantic Map', run },
      { id: 'go-settings', label: 'Go to Settings', run: vi.fn() },
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { status: 404 }),
    );
    const user = userEvent.setup();
    render(
      <CommandPalette
        open
        onClose={onClose}
        commands={commands}
        onOpenLibraryItem={vi.fn()}
        onOpenPassage={vi.fn()}
      />,
    );

    const input = screen.getByRole('combobox', {
      name: 'Search commands, items and passages',
    });
    await user.type(input, 'semantic');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Go to Semantic Map');
    expect(screen.queryByText('Go to Settings')).not.toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(onClose).toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('shows library items and passages and opens them with arrow-key navigation', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/items?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                catalogueId: 'gutenberg',
                id: '2701',
                canonicalId: 'gutenberg:2701',
                title: 'Moby Dick',
                authors: 'Melville',
                summary: '',
                tags: [],
                format: 'epub',
                availableFormats: ['epub'],
                downloaded: false,
              },
            ],
            page: 1,
            pageSize: 6,
            total: 1,
            hasMore: false,
            queryTimeMs: 1,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/passages?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                catalogueId: 'arxiv',
                itemId: '2401.00001',
                canonicalId: 'arxiv:2401.00001',
                paperId: '2401.00001',
                version: 'v1',
                pageNum: 3,
                ordinal: 0,
                charStart: 0,
                charEnd: 10,
                snippet: 'a whale of a passage',
                text: 'a whale of a passage',
                score: 1,
                matchedTerms: ['whale'],
              },
            ],
            total: 1,
            offset: 0,
            limit: 6,
            hasMore: false,
            queryTimeMs: 1,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onOpenLibraryItem = vi.fn();
    const onOpenPassage = vi.fn();
    const user = userEvent.setup();
    render(
      <CommandPalette
        open
        onClose={vi.fn()}
        commands={[]}
        onOpenLibraryItem={onOpenLibraryItem}
        onOpenPassage={onOpenPassage}
      />,
    );

    await user.type(screen.getByRole('combobox'), 'whale');
    await waitFor(() => {
      expect(screen.getByText('Moby Dick')).toBeInTheDocument();
    });
    expect(screen.getByText(/a whale of a passage/)).toBeInTheDocument();

    // First option = library item; ArrowDown moves to the passage
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onOpenPassage).toHaveBeenCalledTimes(1);
    expect(onOpenPassage.mock.calls[0][0].pageNum).toBe(3);
    expect(onOpenLibraryItem).not.toHaveBeenCalled();
  });
});
