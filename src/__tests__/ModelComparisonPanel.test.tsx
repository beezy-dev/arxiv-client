import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelComparisonPanel } from '@/components/ModelComparisonPanel';

describe('ModelComparisonPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('submits a comparison query and renders side-by-side Qwen3 vs Nomic columns with overlap badge', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/semantic/models') {
        return new Response(
          JSON.stringify({
            models: [
              { slug: 'qwen3-embedding-0.6b', name: 'Qwen3-Embedding-0.6B', vectorStats: { activeVectors: 10 } },
              { slug: 'nomic-embed-text-v1.5', name: 'Nomic Embed Text v1.5', vectorStats: { activeVectors: 10 } },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          query: 'quantum gravity',
          queryTimeMs: 12,
          overlapCanonicalIds: ['arxiv:0704.0001'],
          columns: [
            {
              modelSlug: 'qwen3-embedding-0.6b',
              modelName: 'Qwen3-Embedding-0.6B',
              dims: 512,
              license: 'Apache-2.0',
              activeVectors: 10,
              latencyMs: 6,
              items: [
                {
                  score: 0.94,
                  item: {
                    catalogueId: 'arxiv',
                    id: '0704.0001',
                    canonicalId: 'arxiv:0704.0001',
                    title: 'Spacetime Paper',
                    authors: 'Einstein',
                    summary: '',
                    tags: ['gr-qc'],
                    format: 'pdf',
                    availableFormats: ['pdf'],
                    downloaded: false,
                  },
                },
              ],
            },
            {
              modelSlug: 'nomic-embed-text-v1.5',
              modelName: 'Nomic Embed Text v1.5',
              dims: 512,
              license: 'Apache-2.0',
              activeVectors: 10,
              latencyMs: 5,
              items: [
                {
                  score: 0.91,
                  item: {
                    catalogueId: 'arxiv',
                    id: '0704.0001',
                    canonicalId: 'arxiv:0704.0001',
                    title: 'Spacetime Paper',
                    authors: 'Einstein',
                    summary: '',
                    tags: ['gr-qc'],
                    format: 'pdf',
                    availableFormats: ['pdf'],
                    downloaded: false,
                  },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const user = userEvent.setup();
    render(
      <ModelComparisonPanel
        onOpenItem={vi.fn()}
        onFindSimilar={vi.fn()}
        onConfigureEmbeddings={vi.fn()}
      />,
    );

    await user.type(screen.getByLabelText('Comparison query'), 'quantum gravity');
    await user.click(screen.getByRole('button', { name: /Compare Models/i }));

    await waitFor(() => {
      expect(screen.getByText('Qwen3-Embedding-0.6B')).toBeInTheDocument();
      expect(screen.getByText('Nomic Embed Text v1.5')).toBeInTheDocument();
      expect(screen.getByText('1 shared top-10 item(s)')).toBeInTheDocument();
      expect(screen.getAllByText('Overlap').length).toBe(2);
    });
  });
});
