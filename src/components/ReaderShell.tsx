import type { ReactNode, RefObject } from 'react';

export type ReaderVariant = 'dialog' | 'inline';

export interface ReaderShellProps {
  variant: ReaderVariant;
  open: boolean;
  dialogRef: RefObject<HTMLDialogElement | null>;
  labelledBy: string;
  dialogClassName: string;
  onDialogClose: () => void;
  children: ReactNode;
}

/**
 * Renders reader content either as a modal `<dialog>` (legacy) or as an inline
 * section that lives inside the center workspace panel.
 */
export function ReaderShell({
  variant,
  open,
  dialogRef,
  labelledBy,
  dialogClassName,
  onDialogClose,
  children,
}: ReaderShellProps) {
  if (variant === 'inline') {
    if (!open) return null;
    return (
      <section
        aria-labelledby={labelledBy}
        className="h-full min-h-[32rem] overflow-hidden rounded-md border border-border bg-surface"
      >
        {children}
      </section>
    );
  }
  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={labelledBy}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onDialogClose();
      }}
      className={dialogClassName}
    >
      {children}
    </dialog>
  );
}
