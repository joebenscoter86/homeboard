// Catches a view that throws while rendering, so the shell above it (poller, watchdog, heartbeat, 03:00
// reload) keeps running. Without it a throw in the first render escapes `render()` and leaves an empty
// page with none of those started, and nothing on the frame can bring it back.
import type { ComponentChildren } from 'preact';
import { useErrorBoundary } from 'preact/hooks';

export interface ErrorBoundaryProps {
  /** Called once per caught error, as it happens. */
  onError(error: unknown): void;
  fallback: ComponentChildren;
  children?: ComponentChildren;
}

/** Give it a new `key` to try its children again. */
export function ErrorBoundary({ onError, fallback, children }: ErrorBoundaryProps) {
  const [error] = useErrorBoundary(onError);
  return <>{error ? fallback : children}</>;
}
