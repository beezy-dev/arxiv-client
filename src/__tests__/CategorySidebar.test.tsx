import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CategorySidebar } from '@/components/CategorySidebar';

describe('CategorySidebar', () => {
  it('displays the full category name as the primary focus label with muted code reference', async () => {
    const user = userEvent.setup();
    const onSelectCategory = vi.fn();

    render(
      <CategorySidebar
        categories={[
          { code: 'cs.LG', count: 12345 },
          { code: 'hep-ph', count: 6789 },
        ]}
        selectedCategory=""
        onSelectCategory={onSelectCategory}
      />,
    );

    const mlLabel = screen.getByText('Machine Learning');
    const mlCode = screen.getByText('cs.LG');
    expect(mlLabel).toHaveClass('text-foreground');
    expect(mlCode).toHaveClass('text-muted-foreground');
    expect(screen.getByText('12,345')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Machine Learning/i }));
    expect(onSelectCategory).toHaveBeenCalledWith('cs.LG');
  });
});
