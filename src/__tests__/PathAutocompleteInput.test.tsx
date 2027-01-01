import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PathAutocompleteInput } from '@/components/PathAutocompleteInput';

describe('PathAutocompleteInput', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches filesystem completions and populates datalist options', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          baseDir: '/data',
          entries: [
            { path: '/data/sub/', name: 'sub/', isDirectory: true },
            { path: '/data/arxiv.json', name: 'arxiv.json', isDirectory: false },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const onValueChange = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <PathAutocompleteInput
        aria-label="Snapshot path"
        kind="file"
        value=""
        onValueChange={onValueChange}
      />,
    );

    await user.type(screen.getByLabelText('Snapshot path'), '/data/');
    expect(onValueChange).toHaveBeenCalled();

    rerender(
      <PathAutocompleteInput
        aria-label="Snapshot path"
        kind="file"
        value="/data/"
        onValueChange={onValueChange}
      />,
    );

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/fs/autocomplete?path=%2Fdata%2F&kind=file',
        expect.any(Object),
      );
    });

    await waitFor(() => {
      const options = document.querySelectorAll('datalist option');
      expect(options).toHaveLength(2);
      expect(options[1]?.getAttribute('value')).toBe('/data/arxiv.json');
    });
  });
});
