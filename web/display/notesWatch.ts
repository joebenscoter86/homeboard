// The quick check for new notes: GET the notes revision every 3 s on a chain of setTimeouts (never
// setInterval) and call `onChange` when it moves, so the state poller fetches now instead of up to 30 s
// later. It has no watchdog of its own (the poller's stays the only one) and never reloads the page.
import { defaultFetch, resolveTimers, withTimeout, type FetchImpl, type Timers } from './http';

export const NOTES_CHECK_INTERVAL_MS = 3_000;
const REQUEST_TIMEOUT_MS = 5_000;
/** After the nth failure in a row the next check comes `interval` times this much later: 3, 6, 12, then 30 s. */
const BACKOFF_FACTORS = [1, 2, 4, 10];

export interface NotesWatchOptions {
  url: string;
  /** Default 3 s. */
  intervalMs?: number;
  /** Asked before each check: while false (page hidden, screen dark) nothing is fetched. */
  isActive(): boolean;
  /** The revision moved since the last answer. Never called for the first answer after `start()`. */
  onChange(): void;
  fetchImpl?: FetchImpl;
  timers?: Partial<Timers>;
}

export interface NotesWatch {
  start(): void;
  stop(): void;
}

export function createNotesWatch(options: NotesWatchOptions): NotesWatch {
  const { url, isActive, onChange } = options;
  const intervalMs = options.intervalMs ?? NOTES_CHECK_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const timers = resolveTimers(options.timers);

  let running = false;
  let failures = 0;
  let last: number | null = null;
  let timer: unknown = null;
  /** Bumped by stop(), so the answer to a request from before it is ignored. */
  let generation = 0;

  function schedule(afterMs: number): void {
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(() => {
      timer = null;
      void check();
    }, afterMs);
  }

  const nextDelay = () =>
    failures === 0 ? intervalMs : intervalMs * BACKOFF_FACTORS[Math.min(failures, BACKOFF_FACTORS.length) - 1]!;

  async function check(): Promise<void> {
    if (!running) return;
    const mine = generation;
    if (isActive()) {
      try {
        const answer = await withTimeout(timers, REQUEST_TIMEOUT_MS, async (signal) => {
          const res = await fetchImpl(url, {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
            credentials: 'same-origin',
            signal,
          });
          const body: unknown = res.status === 200 ? await res.json() : undefined;
          return { status: res.status, body };
        });
        if (mine !== generation) return;
        if (answer.status === 401) {
          stop(); // the poller owns unpairing
          return;
        }
        const value = (answer.body as { rev?: unknown } | null | undefined)?.rev;
        if (answer.status !== 200 || typeof value !== 'number') throw new Error(`notes check failed: HTTP ${answer.status}`);
        failures = 0;
        const moved = last !== null && value !== last;
        last = value;
        if (moved) onChange();
      } catch {
        if (mine !== generation) return;
        failures += 1;
      }
    }
    if (running && mine === generation) schedule(nextDelay());
  }

  function stop(): void {
    running = false;
    generation += 1;
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  }

  return {
    start() {
      if (running) return;
      running = true;
      last = null;
      failures = 0;
      void check();
    },
    stop,
  };
}
