import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SemanticMap } from '@/components/SemanticMap';

describe('SemanticMap', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows empty state CTA when no vectors exist', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/semantic/models') {
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          modelSlug: 'qwen3-embedding-0.6b',
          dims: 512,
          totalIndexedItems: 0,
          points: [],
          queryTimeMs: 1,
          error: 'No semantic index built yet for qwen3-embedding-0.6b (512d).',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const onConfigure = vi.fn();
    const user = userEvent.setup();
    render(
      <SemanticMap
        onOpenItem={vi.fn()}
        onFindSimilar={vi.fn()}
        onConfigureEmbeddings={onConfigure}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/No semantic index built yet/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Configure Embeddings' }));
    expect(onConfigure).toHaveBeenCalledTimes(1);
  });

  it('projects sampled cross-catalogue vectors onto canvas and toggles colour mode', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/semantic/models') {
        return new Response(JSON.stringify({ models: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          modelSlug: 'qwen3-embedding-0.6b',
          dims: 4,
          totalIndexedItems: 3,
          queryTimeMs: 2,
          points: [
            {
              canonicalId: 'arxiv:1',
              catalogueId: 'arxiv',
              itemId: '1',
              title: 'Quantum Paper',
              authors: 'Alice',
              primaryTag: 'quant-ph',
              tags: ['quant-ph'],
              format: 'pdf',
              downloaded: false,
              vector: [1, 0, 0, 0],
            },
            {
              canonicalId: 'gutenberg:1342',
              catalogueId: 'gutenberg',
              itemId: '1342',
              title: 'Pride and Prejudice',
              authors: 'Jane Austen',
              primaryTag: 'Classics',
              tags: ['Classics'],
              format: 'epub',
              downloaded: true,
              vector: [0, 1, 0, 0],
            },
            {
              canonicalId: 'personal:note.md',
              catalogueId: 'personal',
              itemId: 'note.md',
              title: 'Vault Note',
              authors: 'Me',
              primaryTag: 'notes',
              tags: ['notes'],
              format: 'md',
              downloaded: true,
              vector: [0.9, 0.1, 0, 0],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const user = userEvent.setup();
    render(
      <SemanticMap
        onOpenItem={vi.fn()}
        onFindSimilar={vi.fn()}
        onConfigureEmbeddings={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Interactive cross-catalogue UMAP semantic map')).toBeInTheDocument();
    });
    expect(screen.getByText('3 / 3 items')).toBeInTheDocument();

    const tagBtn = screen.getByRole('button', { name: 'Tag' });
    await user.click(tagBtn);
    expect(tagBtn).toHaveAttribute('aria-pressed', 'true');
  });
});
