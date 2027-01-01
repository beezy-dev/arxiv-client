import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CategorySidebar } from '@/components/CategorySidebar';

describe('CategorySidebar', () => {
  it('displays the complete category name without showing the short code reference', async () => {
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

    const heading = screen.getByRole('heading', { name: 'Categories' });
    expect(heading).toHaveClass('font-normal');
    expect(heading.querySelector('svg')).toBeNull();

    const mlLabel = screen.getByText('Machine Learning');
    expect(mlLabel).toHaveClass('text-foreground', 'font-normal');
    expect(screen.queryByText('cs.LG')).not.toBeInTheDocument();
    expect(screen.getByText('12,345')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Machine Learning/i }));
    expect(onSelectCategory).toHaveBeenCalledWith('cs.LG');
  });
});
