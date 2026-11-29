// The display's heartbeat of data: GET the state every 30 s on a chain of setTimeouts (never
// setInterval, so a slow answer cannot pile requests up), back off when it fails, and reload the
// page if nothing good has come back for 10 minutes. See PRD 7.4, "Self-healing".
import type { DisplayState } from '@shared/types';
import { defaultFetch, resolveTimers, withTimeout, type FetchImpl, type Timers } from './http';
import { canLoadPage, RELOAD_RETRY_MS } from './reload';

export const POLL_INTERVAL_MS = 30_000;
/** After the nth failure in a row the next poll comes `interval` times this much later: 30, 60, 120, then 300 s for good. */
const BACKOFF_FACTORS = [1, 2, 4, 10];
export const WATCHDOG_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

export interface PollerOptions {
  url: string;
  /** Default 30 s. */
  intervalMs?: number;
  fetchImpl?: FetchImpl;
  /** A new state: the answer was a 200 (the server sends 304 when nothing changed, which calls nothing). */
  onState(state: DisplayState): void;
  /** The device cookie is missing or revoked (401). The poller stops: the pairing screen takes over. */
  onUnpaired(): void;
  /** One failed poll: the network, a timeout, a server error, or an answer that is not a state. */
  onError(error: Error): void;
  /**
   * The server's time as the answer carried it: the `serverTime` of a 200, the `Date` header of a
   * 304. `receivedAtMs` is the device clock when the answer arrived. This is what feeds `serverClock`.
   */
  onServerTime?(serverIso: string, receivedAtMs: number): void;
  timers?: Partial<Timers>;
  /** What the watchdog does. Default: `location.reload()`. */
  reload?: () => void;
  /**
   * Asked before the watchdog reloads: can the page be loaded again right now? If not, the page stays up
   * and the watchdog asks again a minute later. Default: fetch the page (see `canLoadPage`).
   */
  canReload?: () => Promise<boolean>;
}

export interface Poller {
  /** Polls now, then every interval. Does nothing if already started. */
  start(): void;
  stop(): void;
  /** Polls at once, without waiting out the interval (after the fridge adds an event, say). */
  pokeNow(): void;
  /**
   * When the last good poll (a 200 or a 304) finished, on the monotonic clock (`performance.now()`,
   * not an epoch time): subtract it from `performance.now()` for an age. Null before the first one,
   * which a view should treat as stale.
   */
  lastGoodAt(): number | null;
}

export function createPoller(options: PollerOptions): Poller {
  const { url, onState, onUnpaired, onError, onServerTime } = options;
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const timers = resolveTimers(options.timers);
  const reload = options.reload ?? (() => location.reload());
  const canReload = options.canReload ?? (() => canLoadPage({ fetchImpl, timers: options.timers }));

  let running = false;
  let inFlight = false;
  let pokeAgain = false;
  let failures = 0;
  let etag: string | null = null;
  let lastGood: number | null = null;
  let startedAt = 0;
  let pollTimer: unknown = null;
  let watchdogTimer: unknown = null;
  /** Bumped by stop(), so the answer to a request from before it is ignored. */
  let generation = 0;

  const clear = (timer: unknown) => {
    if (timer !== null) timers.clearTimeout(timer);
  };

  // The watchdog is its own timer, so it still fires if a request or the chain itself is stuck. It
  // is set again after each good poll, and when it fires it checks the age on the monotonic clock.
  function armWatchdog(afterMs: number): void {
    clear(watchdogTimer);
    watchdogTimer = timers.setTimeout(() => {
      watchdogTimer = null;
      void watchdogDue();
    }, afterMs);
  }

  const watchdogAge = () => timers.now() - (lastGood ?? startedAt);

  async function watchdogDue(): Promise<void> {
    if (!running) return;
    const age = watchdogAge();
    if (age < WATCHDOG_MS) return armWatchdog(WATCHDOG_MS - age);
    // A reload that lands on the WebView's error page cannot be undone, so first see that the page loads.
    let loads = false;
    try {
      loads = await canReload();
    } catch {
      // Counts as "does not load".
    }
    if (!running || watchdogAge() < WATCHDOG_MS) return; // stopped, or a good poll got through meanwhile
    if (loads) {
      stop();
      reload();
    } else {
      armWatchdog(RELOAD_RETRY_MS);
    }
  }

  function scheduleNext(afterMs: number): void {
    clear(pollTimer);
    pollTimer = timers.setTimeout(() => {
      pollTimer = null;
      void poll();
    }, afterMs);
  }

  function markGood(): void {
    lastGood = timers.now();
    failures = 0;
    armWatchdog(WATCHDOG_MS);
  }

  /** How long to wait after the poll that just ended: the interval, or the backoff step for the failures so far. */
  function nextDelay(): number {
    return failures === 0 ? intervalMs : intervalMs * BACKOFF_FACTORS[Math.min(failures, BACKOFF_FACTORS.length) - 1]!;
  }

  async function poll(): Promise<void> {
    if (!running || inFlight) return;
    inFlight = true;
    const mine = generation;
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (etag) headers['If-None-Match'] = etag;
      // The timeout covers the body too; what is done with the answer comes after, outside it.
      const answer = await withTimeout(timers, REQUEST_TIMEOUT_MS, async (signal) => {
        const res = await fetchImpl(url, { headers, cache: 'no-store', credentials: 'same-origin', signal });
        const receivedAtMs = timers.wallNow();
        const body: unknown = res.status === 200 ? await res.json() : undefined;
        return { status: res.status, etag: res.headers?.get('ETag') ?? null, date: res.headers?.get('Date') ?? null, body, receivedAtMs };
      });
      if (mine !== generation) return;

      if (answer.status === 401) {
        stop();
        onUnpaired();
        return;
      }
      if (answer.status === 304) {
        const serverMs = answer.date ? Date.parse(answer.date) : NaN;
        if (Number.isFinite(serverMs)) onServerTime?.(new Date(serverMs).toISOString(), answer.receivedAtMs);
      } else if (answer.status !== 200) {
        throw new Error(`state poll failed: HTTP ${answer.status}`);
      } else if (typeof answer.body !== 'object' || answer.body === null || Array.isArray(answer.body)) {
        throw new Error('state poll failed: the answer is not a display state');
      } else {
        // The Worker and the page are one deploy, so the shape is trusted; this only keeps a stray page
        // (a captive portal's) that happens to parse as JSON from reaching the views.
        const state = answer.body as DisplayState;
        if (typeof state.serverTime === 'string') onServerTime?.(state.serverTime, answer.receivedAtMs);
        onState(state);
        etag = answer.etag; // only once the state is delivered, so a failure to show it is retried, not skipped by a 304
      }
      markGood();
    } catch (err) {
      if (mine !== generation) return;
      failures += 1;
      onError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      if (mine === generation) inFlight = false;
    }
    if (!running || mine !== generation) return;
    if (pokeAgain) {
      pokeAgain = false;
      void poll();
    } else {
      scheduleNext(nextDelay());
    }
  }

  function stop(): void {
    running = false;
    generation += 1;
    pokeAgain = false;
    inFlight = false;
    clear(pollTimer);
    clear(watchdogTimer);
    pollTimer = null;
    watchdogTimer = null;
  }

  return {
    start() {
      if (running) return;
      running = true;
      startedAt = timers.now();
      armWatchdog(WATCHDOG_MS);
      void poll();
    },
    stop,
    pokeNow() {
      if (!running) return;
      if (inFlight) {
        pokeAgain = true; // its answer may predate whatever made us poke
        return;
      }
      clear(pollTimer);
      void poll();
    },
    lastGoodAt: () => lastGood,
  };
}
