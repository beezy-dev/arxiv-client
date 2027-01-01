import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ToastStack } from '@/components/ToastStack';

describe('ToastStack', () => {
  it('renders toast messages and dismisses them on click', async () => {
    const onDismiss = vi.fn();
    const user = userEvent.setup();

    render(
      <ToastStack
        toasts={[{ id: 1, message: 'Copied 2401.00001 to clipboard.' }]}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText('Copied 2401.00001 to clipboard.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(onDismiss).toHaveBeenCalledWith(1);
  });
});
