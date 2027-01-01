import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ArxivPaper } from '../../server/types.ts';
import { BulkQueueTray } from '@/components/BulkQueueTray';

const samplePaper: ArxivPaper = {
  id: '2401.00001',
  submitter: null,
  authors: 'Jane Doe',
  title: 'Attention Is Still Useful',
  comments: null,
  'journal-ref': null,
  doi: null,
  'report-no': null,
  categories: 'cs.LG',
  license: null,
  abstract: 'Abstract',
  versions: [{ version: 'v1', created: 'Mon, 1 Jan 2024 00:00:00 GMT' }],
  update_date: '2024-01-01',
};

describe('BulkQueueTray', () => {
  it('renders nothing when queue is empty', () => {
    const { container } = render(
      <BulkQueueTray
        papers={[]}
        onInspect={vi.fn()}
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onOpenGcsSettings={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('expands queue drawer, inspects/removes items, clears, and opens GCS commands', async () => {
    const onInspect = vi.fn();
    const onRemove = vi.fn();
    const onClear = vi.fn();
    const onOpenGcsSettings = vi.fn();
    const user = userEvent.setup();

    render(
      <BulkQueueTray
        papers={[samplePaper]}
        onInspect={onInspect}
        onRemove={onRemove}
        onClear={onClear}
        onOpenGcsSettings={onOpenGcsSettings}
      />,
    );

    const toggle = screen.getByRole('button', { name: /Queue\s*\(1\)/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: /Attention Is Still Useful/i }));
    expect(onInspect).toHaveBeenCalledWith(samplePaper);

    await user.click(screen.getByRole('button', { name: 'Remove 2401.00001 from queue' }));
    expect(onRemove).toHaveBeenCalledWith('2401.00001');

    await user.click(screen.getByRole('button', { name: 'GCS commands' }));
    expect(onOpenGcsSettings).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Clear bulk queue' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
