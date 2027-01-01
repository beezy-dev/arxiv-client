import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-sans text-xs font-medium transition-colors cursor-pointer disabled:pointer-events-none disabled:opacity-50 shrink-0 [&_svg]:size-4 [&_svg]:shrink-0 min-h-8',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground border border-primary hover:opacity-90',
        secondary:
          'bg-background-subtle text-foreground border border-border hover:bg-surface-hover hover:border-border-strong',
        outline:
          'border border-primary/70 bg-background-subtle text-foreground hover:bg-primary-soft hover:border-primary',
        ghost:
          'text-foreground hover:bg-surface-hover',
        soft:
          'bg-primary-soft text-primary border border-primary/30 hover:opacity-90',
        destructive:
          'bg-destructive-soft text-destructive border border-destructive/30 hover:opacity-90',
        link:
          'text-primary underline-offset-4 hover:underline min-h-0 px-0 py-0',
      },
      size: {
        default: 'h-9 px-3.5 py-2',
        sm: 'h-8 rounded-md px-2.5 text-xs',
        lg: 'h-10 rounded-md px-5 text-sm',
        icon: 'size-8',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type = 'button', ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        ref={ref}
        type={asChild ? undefined : type}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { buttonVariants };
