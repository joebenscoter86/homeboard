/**
 * Runs `fn`, and logs a throw instead of letting it out. Event handlers and timers are not under the
 * error boundary, and a throw from one of them would end the chain that keeps the screen working
 * (the mode's timer, a tap that opens a sheet). The next call tries again.
 */
export function guarded(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    console.error(error);
  }
}
