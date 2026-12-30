import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CatalogueRail } from '@/components/CatalogueRail';

describe('CatalogueRail', () => {
  it('renders all catalogue tabs with counts and switches active catalogue', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(
      <CatalogueRail
        activeCatalogue="arxiv"
        onSelectCatalogue={onSelect}
        catalogues={[
          {
            id: 'arxiv',
            name: 'arXiv',
            description: '',
            enabled: true,
            itemCount: 100,
            downloadedCount: 2,
            status: 'ready',
          },
          {
            id: 'gutenberg',
            name: 'Project Gutenberg',
            description: '',
            enabled: true,
            itemCount: 50,
            downloadedCount: 1,
            status: 'ready',
          },
          {
            id: 'personal',
            name: 'Personal Library',
            description: '',
            enabled: true,
            itemCount: 10,
            downloadedCount: 10,
            status: 'ready',
          },
        ]}
      />,
    );

    expect(screen.getByRole('button', { name: /All Catalogues.*160/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /arXiv.*100/i })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: /Project Gutenberg.*50/i }));
    expect(onSelect).toHaveBeenCalledWith('gutenberg');
  });
});
