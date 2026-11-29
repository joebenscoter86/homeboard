// A `fetch` wrapper for calls to Google, so one hung or failing request cannot stall a whole cron
// run. Plain `fetch` and `AbortSignal` only, so it works in Cloudflare Workers and in Node.

/** Longest one request to Google may take, headers and body included. A 2500-event page takes about a second. */
export const FETCH_TIMEOUT_MS = 15_000;

/**
 * A request that did not get an answer: `timeout` if it ran past the limit, `network` for any
 * other failure to connect or read. The message holds nothing from the request or the cause, so
 * it is safe to log and store.
 */
export class FetchFailure extends Error {
  readonly code: 'timeout' | 'network';

  constructor(code: 'timeout' | 'network') {
    super(`Request to Google failed: ${code}`);
    this.name = 'FetchFailure';
    this.code = code;
  }
}

/** True for the error an expired `AbortSignal.timeout` rejects with, when it hits mid-body as well as mid-request. */
export const isTimeoutError = (err: unknown): boolean => err instanceof Error && err.name === 'TimeoutError';

/**
 * `fetchImpl` with a time limit on every call. A call that fails (or is cut off) rejects with a
 * FetchFailure; an HTTP error status still resolves normally, for the caller to read.
 */
export function withTimeout(fetchImpl: typeof fetch, timeoutMs: number = FETCH_TIMEOUT_MS): typeof fetch {
  return async (input, init) => {
    try {
      return await fetchImpl(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new FetchFailure(isTimeoutError(err) ? 'timeout' : 'network');
    }
  };
}
