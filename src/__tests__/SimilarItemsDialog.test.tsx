import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimilarItemsDialog } from '@/components/SimilarItemsDialog';

describe('SimilarItemsDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('loads similar items, switches catalogue filter pills, and hops neighborhood', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          source: {
            catalogueId: 'arxiv',
            itemId: '0704.0001',
            canonicalId: 'arxiv:0704.0001',
            title: 'Diphoton Study',
          },
          modelSlug: 'qwen3-embedding-0.6b',
          dims: 512,
          queryTimeMs: 4,
          items: [
            {
              score: 0.92,
              bestPageNum: 2,
              item: {
                catalogueId: 'gutenberg',
                id: '1342',
                canonicalId: 'gutenberg:1342',
                title: 'Classic Companion',
                authors: 'Classic Author',
                summary: '',
                tags: ['Classics'],
                format: 'epub',
                availableFormats: ['epub'],
                downloaded: true,
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const onOpenItem = vi.fn();
    const onHopSimilar = vi.fn();
    const user = userEvent.setup();

    render(
      <SimilarItemsDialog
        source={{ catalogueId: 'arxiv', itemId: '0704.0001', title: 'Diphoton Study' }}
        onClose={vi.fn()}
        onOpenItem={onOpenItem}
        onHopSimilar={onHopSimilar}
        onConfigureEmbeddings={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Classic Companion')).toBeInTheDocument();
      expect(screen.getByText('92% match')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Gutenberg' }));
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('source=gutenberg'),
        expect.anything(),
      );
    });

    await user.click(screen.getByRole('button', { name: 'Find Similar' }));
    expect(onHopSimilar).toHaveBeenCalledWith(
      expect.objectContaining({ canonicalId: 'gutenberg:1342' }),
    );
  });
});
