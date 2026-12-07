import { Component, type ReactNode } from "react";

interface ThreadErrorBoundaryProps {
  /** The open thread; opening another one clears a caught error. */
  threadId: string;
  children: ReactNode;
}

/** Keeps a thread that fails to render from taking down the app, until another thread opens. */
export class ThreadErrorBoundary extends Component<
  ThreadErrorBoundaryProps,
  { hasError: boolean }
> {
  constructor(props: ThreadErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  override componentDidUpdate(previous: ThreadErrorBoundaryProps) {
    // The route keeps this mounted across threads, so the error belongs to the old one.
    if (this.state.hasError && previous.threadId !== this.props.threadId) {
      this.setState({ hasError: false });
    }
  }
  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
          <p className="text-lg font-medium text-foreground">Something went wrong</p>
          <p className="text-sm text-muted-foreground">
            An error occurred while rendering this thread.
          </p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              window.location.reload();
            }}
            className="rounded-full border border-border px-5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
