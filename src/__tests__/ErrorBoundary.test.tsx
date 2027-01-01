import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/ErrorBoundary';

function Boom(): never {
  throw new Error('Synthetic reader failure');
}

describe('ErrorBoundary', () => {
  it('renders fallback alert instead of blanking the page and calls onBack', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onBack = vi.fn();
    const user = userEvent.setup();

    render(
      <ErrorBoundary onBack={onBack}>
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Synthetic reader failure');
    await user.click(screen.getByRole('button', { name: 'Back to results' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
