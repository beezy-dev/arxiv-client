import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LibraryItem } from '../../server/types.ts';
import { LibraryItemTable } from '@/components/LibraryItemTable';

const items: LibraryItem[] = [
  {
    catalogueId: 'arxiv',
    id: '2401.00001',
    canonicalId: 'arxiv:2401.00001',
    title: 'Sparse Attention in Practice',
    authors: 'Ada Lovelace',
    summary: 'Abstract',
    tags: ['cs.LG'],
    format: 'pdf',
    availableFormats: ['pdf'],
    publishedDate: '2024-01-01',
    downloaded: false,
  },
  {
    catalogueId: 'gutenberg',
    id: '2701',
    canonicalId: 'gutenberg:2701',
    title: 'Moby-Dick',
    authors: 'Herman Melville',
    summary: 'Classic novel',
    tags: ['Adventure'],
    format: 'epub',
    availableFormats: ['epub', 'txt'],
    downloaded: true,
    externalUrl: 'https://www.gutenberg.org/ebooks/2701',
  },
];

describe('LibraryItemTable', () => {
  it('renders items in a table with full category names and row action menu', async () => {
    const onOpen = vi.fn();
    const onFindSimilar = vi.fn();
    const onSelectTag = vi.fn();
    const user = userEvent.setup();

    render(
      <LibraryItemTable
        items={items}
        onOpen={onOpen}
        onFindSimilar={onFindSimilar}
        onSelectTag={onSelectTag}
      />,
    );

    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    expect(screen.queryByText('2401.00001')).not.toBeInTheDocument();
    expect(screen.queryByText('2701')).not.toBeInTheDocument();
    expect(screen.getByText('Local')).toBeInTheDocument();
    expect(screen.getByText('Sparse Attention in Practice')).toBeInTheDocument();
    expect(screen.getByText('Moby-Dick')).toBeInTheDocument();
    expect(screen.getByText('Machine Learning')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Machine Learning' }));
    expect(onSelectTag).toHaveBeenCalledWith('cs.LG');

    await user.click(screen.getByRole('button', { name: 'Actions for Moby-Dick' }));
    await user.click(screen.getByRole('menuitem', { name: 'Find similar' }));
    expect(onFindSimilar).toHaveBeenCalledWith(items[1]);
  });
});
