import { IconCheck, IconX } from '@tabler/icons-react';

export interface ToastItem {
  id: number;
  message: string;
}

export interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-label="Notifications"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="pointer-events-auto flex items-start gap-2.5 rounded-md border border-border-strong border-l-3 border-l-primary bg-surface px-3 py-2.5 text-xs text-foreground shadow-lg"
        >
          <IconCheck
            className="mt-0.5 size-3.5 shrink-0 text-success"
            aria-hidden="true"
          />
          <span className="flex-1 leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-muted-foreground hover:bg-surface-hover hover:text-foreground cursor-pointer shrink-0"
          >
            <IconX className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
