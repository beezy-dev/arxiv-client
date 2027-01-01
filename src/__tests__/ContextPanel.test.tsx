import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARXIV_KAGGLE_DATASET_URL } from '../../server/types.ts';
import { ContextPanel, type ContextPanelProps } from '@/components/ContextPanel';

function baseProps(overrides: Partial<ContextPanelProps> = {}): ContextPanelProps {
  return {
    open: true,
    activeTab: 'help',
    onTabChange: vi.fn(),
    helpTopic: 'arxiv',
    onHelpTopicChange: vi.fn(),
    contextItem: null,
    catalogues: [],
    selectedQueue: [],
    onClose: vi.fn(),
    onOpenPaper: vi.fn(),
    onOpenLibraryItem: vi.fn(),
    onFindSimilar: vi.fn(),
    onOpenSettingsTab: vi.fn(),
    onNotify: vi.fn(),
    ...overrides,
  };
}

describe('ContextPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('has no search tab (search lives in the command palette)', () => {
    render(<ContextPanel {...baseProps()} />);
    expect(screen.queryByRole('tab', { name: /Search/i })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Context/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Help/i })).toBeInTheDocument();
  });

  it('shows Settings Help with the Kaggle URL and opens the matching settings tab', async () => {
    const onOpenSettingsTab = vi.fn();
    const user = userEvent.setup();
    render(<ContextPanel {...baseProps({ onOpenSettingsTab })} />);

    const kaggleLink = screen.getByRole('link', {
      name: /Kaggle: Cornell-University\/arxiv/i,
    });
    expect(kaggleLink).toHaveAttribute('href', ARXIV_KAGGLE_DATASET_URL);

    const openTabBtns = screen.getAllByRole('button', { name: /Open tab/i });
    await user.click(openTabBtns[0]);
    expect(onOpenSettingsTab).toHaveBeenCalledWith('arxiv');
  });

  it('shows the focused item with related items', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          source: { catalogueId: 'arxiv', itemId: '2401.00001', canonicalId: 'arxiv:2401.00001' },
          modelSlug: 'qwen3',
          dims: 256,
          items: [],
          queryTimeMs: 2,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    render(
      <ContextPanel
        {...baseProps({
          activeTab: 'context',
          contextItem: {
            kind: 'paper',
            paper: {
              id: '2401.00001',
              submitter: null,
              authors: 'Jane Doe',
              title: 'Structured Context Retrieval',
              comments: null,
              'journal-ref': null,
              doi: null,
              'report-no': null,
              categories: 'cs.IR cs.LG',
              license: null,
              abstract: 'A concise abstract about context panels.',
              versions: [{ version: 'v1', created: 'Mon, 1 Jan 2024 00:00:00 GMT' }],
              update_date: '2024-01-01',
            },
          },
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Structured Context Retrieval')).toBeInTheDocument();
    });
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
  });

  it('supports clearing focused context item explicitly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          source: { catalogueId: 'arxiv', itemId: '2401.00001', canonicalId: 'arxiv:2401.00001' },
          modelSlug: 'qwen3',
          dims: 256,
          items: [],
          queryTimeMs: 2,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const onClearContext = vi.fn();
    const user = userEvent.setup();

    render(
      <ContextPanel
        {...baseProps({
          activeTab: 'context',
          onClearContext,
          contextItem: {
            kind: 'paper',
            paper: {
              id: '2401.00001',
              submitter: null,
              authors: 'Jane Doe',
              title: 'Structured Context Retrieval',
              comments: null,
              'journal-ref': null,
              doi: null,
              'report-no': null,
              categories: 'cs.IR',
              license: null,
              abstract: 'Abstract',
              versions: [{ version: 'v1', created: 'Mon, 1 Jan 2024 00:00:00 GMT' }],
              update_date: '2024-01-01',
            },
          },
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Clear focused item' }));
    expect(onClearContext).toHaveBeenCalledTimes(1);
  });

  it('resizes with the keyboard and clamps to bounds', async () => {
    const onWidthChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ContextPanel {...baseProps({ width: 360, onWidthChange })} />,
    );
    const handle = screen.getByRole('separator', { name: 'Resize context panel' });
    expect(handle).toHaveAttribute('aria-valuenow', '360');

    handle.focus();
    await user.keyboard('{ArrowLeft}');
    expect(onWidthChange).toHaveBeenLastCalledWith(384);
    await user.keyboard('{ArrowRight}');
    expect(onWidthChange).toHaveBeenLastCalledWith(336);
    await user.keyboard('{End}');
    expect(onWidthChange).toHaveBeenLastCalledWith(640);
    await user.keyboard('{Home}');
    expect(onWidthChange).toHaveBeenLastCalledWith(300);
  });
});
