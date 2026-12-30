import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FilterBar } from '@/components/FilterBar';

describe('FilterBar', () => {
  it('renders Downloaded checkbox and toggles downloadedOnly state', async () => {
    const user = userEvent.setup();
    const onDownloadedOnlyChange = vi.fn();

    render(
      <FilterBar
        searchText=""
        onSearchTextChange={vi.fn()}
        field="all"
        onFieldChange={vi.fn()}
        yearMonth=""
        onYearMonthChange={vi.fn()}
        hasDoi={false}
        onHasDoiChange={vi.fn()}
        hasJournal={false}
        onHasJournalChange={vi.fn()}
        downloadedOnly={false}
        onDownloadedOnlyChange={onDownloadedOnlyChange}
        sort="newest"
        onSortChange={vi.fn()}
        viewMode="cards"
        onViewModeChange={vi.fn()}
        activeCategory=""
        onClearCategory={vi.fn()}
        onClearAll={vi.fn()}
        hasAnyFilter={false}
        isIndexed={true}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: 'Downloaded' });
    expect(checkbox).not.toBeChecked();

    await user.click(checkbox);
    expect(onDownloadedOnlyChange).toHaveBeenCalledWith(true);
  });

  it('renders removable qualifier chips and removes only the clicked token', async () => {
    const user = userEvent.setup();
    const onSearchTextChange = vi.fn();

    render(
      <FilterBar
        searchText="cat:cs.LG -cat:hep-ph transformer"
        onSearchTextChange={onSearchTextChange}
        field="all"
        onFieldChange={vi.fn()}
        yearMonth=""
        onYearMonthChange={vi.fn()}
        hasDoi={false}
        onHasDoiChange={vi.fn()}
        hasJournal={false}
        onHasJournalChange={vi.fn()}
        downloadedOnly={false}
        onDownloadedOnlyChange={vi.fn()}
        sort="newest"
        onSortChange={vi.fn()}
        viewMode="cards"
        onViewModeChange={vi.fn()}
        activeCategory=""
        onClearCategory={vi.fn()}
        onClearAll={vi.fn()}
        hasAnyFilter={true}
        isIndexed={true}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Remove qualifier cat:cs.LG' }),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Remove qualifier -cat:hep-ph' }),
    );
    expect(onSearchTextChange).toHaveBeenCalledWith('cat:cs.LG transformer');
  });
});
