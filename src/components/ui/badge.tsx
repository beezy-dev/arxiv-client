import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium transition-colors whitespace-nowrap',
  {
    variants: {
      variant: {
        default: 'border-primary/40 bg-primary-soft text-primary',
        secondary: 'border-border bg-background-subtle text-foreground',
        outline: 'border-border-strong bg-transparent text-muted-foreground',
        info: 'border-primary/40 bg-info-soft text-info',
        success: 'border-success/50 bg-success-soft text-success',
        warning: 'border-warning/50 bg-warning-soft text-warning',
        destructive: 'border-destructive/50 bg-destructive-soft text-destructive',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
