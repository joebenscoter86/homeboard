// What the display's timers and requests share: the clocks and timer functions every module takes as
// options (so a test can fake them), and a request that cannot hang for ever.

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  /** Monotonic ms (`performance.now()`). Every elapsed-time check uses this one, never `Date.now()` differences. */
  now(): number;
  /** The device's wall clock (`Date.now()`). Only for stamping when something arrived, as `serverClock` wants. */
  wallNow(): number;
}

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

/** The real timers, looked up at the moment of the call so a test's fake timers are the ones used. */
export function resolveTimers(timers?: Partial<Timers>): Timers {
  return {
    setTimeout: timers?.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
    clearTimeout: timers?.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>)),
    now: timers?.now ?? (() => performance.now()),
    wallNow: timers?.wallNow ?? (() => Date.now()),
  };
}

export const defaultFetch: FetchImpl = (url, init) => fetch(url, init);

/**
 * Runs `run` with an abort signal, and rejects if it has not finished after `timeoutMs`. A frame on
 * flaky Wi-Fi can leave a request open for minutes; this keeps one stuck request from stalling the
 * chain of polls behind it. `run` should cover the whole exchange, body included.
 */
export async function withTimeout<T>(
  timers: Timers,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: unknown;
  const timedOut = new Promise<never>((_, reject) => {
    timer = timers.setTimeout(() => {
      controller.abort();
      reject(new Error(`request timed out after ${timeoutMs / 1000} s`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timedOut]);
  } finally {
    timers.clearTimeout(timer);
  }
}
