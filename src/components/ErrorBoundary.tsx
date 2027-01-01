import { Component, type ErrorInfo, type ReactNode } from 'react';
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';

export interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string | number | null;
  onBack?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is captured in state and displayed inline.
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="flex h-full min-h-[20rem] flex-col items-center justify-center gap-3 rounded-md border border-destructive/40 bg-surface p-6 text-center"
        >
          <div className="flex size-10 items-center justify-center rounded-full bg-destructive-soft text-destructive">
            <IconAlertTriangle className="size-5" aria-hidden="true" />
          </div>
          <div className="space-y-1 max-w-md">
            <h2 className="text-sm font-semibold text-foreground">
              Unable to display this view
            </h2>
            <p className="text-xs text-muted-foreground break-words">
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" onClick={() => this.setState({ error: null })}>
              <IconRefresh className="size-3.5" aria-hidden="true" />
              <span>Retry</span>
            </Button>
            {this.props.onBack && (
              <Button size="sm" variant="outline" onClick={this.props.onBack}>
                Back to results
              </Button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
