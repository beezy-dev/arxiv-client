import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Sidebar } from '@/components/Sidebar';

describe('Sidebar', () => {
  it('renders vertical navigation, nested catalogues, semantic setup cues, and footer actions', async () => {
    const onSelectSection = vi.fn();
    const onSelectCatalogue = vi.fn();
    const onChangeTheme = vi.fn();
    const onOpenCommandPalette = vi.fn();
    const onOpenSettingsHelp = vi.fn();
    const user = userEvent.setup();

    render(
      <Sidebar
        activeSection="catalogue"
        onSelectSection={onSelectSection}
        catalogues={[
          {
            id: 'arxiv',
            name: 'arXiv',
            description: '',
            enabled: true,
            itemCount: 1200,
            downloadedCount: 5,
            status: 'ready',
          },
          {
            id: 'gutenberg',
            name: 'Project Gutenberg',
            description: '',
            enabled: true,
            itemCount: 42,
            downloadedCount: 1,
            status: 'ready',
          },
        ]}
        activeCatalogue="arxiv"
        onSelectCatalogue={onSelectCatalogue}
        semanticReady={false}
        status={{
          mode: 'indexed',
          indexedCount: 1200,
          estimatedTotal: 1200,
          progressPercent: 100,
          fileSizeBytes: 5000,
          filePath: 'arxiv-metadata-oai-snapshot.json',
          error: null,
        }}
        theme="system"
        systemScheme="dark"
        onChangeTheme={onChangeTheme}
        onRebuildIndex={vi.fn()}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenSettingsHelp={onOpenSettingsHelp}
      />,
    );

    expect(screen.queryByText(/Sources & Bulk/i)).not.toBeInTheDocument();

    const libraryBtn = screen.getByRole('button', { name: 'Library' });
    expect(libraryBtn).toHaveAttribute('aria-current', 'page');

    // General Library Index aggregates across all catalogues (1200 + 42)
    expect(screen.getByText('Library Index')).toBeInTheDocument();
    expect(screen.getByText('1,242 indexed')).toBeInTheDocument();

    // Semantic Map & Compare show Setup cue when semanticReady is false
    expect(screen.getAllByText('Setup')).toHaveLength(2);

    // Clicking a nested catalogue selects it
    await user.click(screen.getByRole('button', { name: /Project Gutenberg/i }));
    expect(onSelectCatalogue).toHaveBeenCalledWith('gutenberg');

    await user.click(screen.getByRole('button', { name: /Semantic Map/i }));
    expect(onSelectSection).toHaveBeenCalledWith('map');

    await user.click(screen.getByRole('button', { name: /Compare/i }));
    expect(onSelectSection).toHaveBeenCalledWith('compare');

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onSelectSection).toHaveBeenCalledWith('settings');

    await user.click(screen.getByRole('button', { name: /Quick search/i }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Help & shortcuts/i }));
    expect(onOpenSettingsHelp).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Dark theme' }));
    expect(onChangeTheme).toHaveBeenCalledWith('dark');
  });

  it('supports collapsing to icon-only rail with collapse/expand toggle', async () => {
    const onToggleCollapse = vi.fn();
    const user = userEvent.setup();

    render(
      <Sidebar
        activeSection="catalogue"
        onSelectSection={vi.fn()}
        catalogues={[]}
        activeCatalogue="arxiv"
        onSelectCatalogue={vi.fn()}
        status={null}
        theme="dark"
        systemScheme="dark"
        onChangeTheme={vi.fn()}
        onRebuildIndex={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenSettingsHelp={vi.fn()}
        collapsed={true}
        onToggleCollapse={onToggleCollapse}
      />,
    );

    const expandBtn = screen.getByRole('button', { name: 'Expand sidebar' });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Talamasca Library')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Library' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();

    await user.click(expandBtn);
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });
});
