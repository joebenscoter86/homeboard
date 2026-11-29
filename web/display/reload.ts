// When the page may reload itself. A reload that lands on the WebView's own error page leaves no
// JavaScript to try again, so the frame would stay dead until someone touched it. Every reload the page
// starts on its own (the watchdog, the 03:00 one, the one after a crash) therefore asks first whether the
// page can be loaded again, by fetching it: through the service worker if one is in control, which
// serves its cached copy offline. If it cannot be loaded, the current page stays up and tries later.
import { defaultFetch, resolveTimers, withTimeout, type FetchImpl, type Timers } from './http';

export const PROBE_TIMEOUT_MS = 10_000;
/** After a probe says no, ask again after this long. */
export const RELOAD_RETRY_MS = 60_000;
/** After a view crashes, wait this long (the calm message is on screen) before reloading. */
export const CRASH_RELOAD_DELAY_MS = 30_000;
/** A crash reloads the page at most this often, so a bug that survives a reload cannot make a loop. */
export const CRASH_RELOAD_GAP_MS = 10 * 60_000;

const CRASH_STAMP_KEY = 'hb:crashReloadAt';

export interface ProbeOptions {
  fetchImpl?: FetchImpl;
  timers?: Partial<Timers>;
  /** Default: the page's own path. */
  url?: string;
}

/** True if the page itself can be fetched right now, fresh from the network or from the worker's cache. */
export async function canLoadPage(options: ProbeOptions = {}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  try {
    const res = await withTimeout(resolveTimers(options.timers), PROBE_TIMEOUT_MS, (signal) =>
      fetchImpl(options.url ?? location.pathname, { cache: 'no-store', credentials: 'same-origin', signal }),
    );
    return res.ok;
  } catch {
    return false;
  }
}

export interface CrashReloadOptions {
  /** Server time, for the stamp: it is kept across reloads, where a monotonic clock starts again. */
  clock: { now(): number };
  /** Default: `canLoadPage()`. */
  canReload?: () => Promise<boolean>;
  reload?: () => void;
  /** Called when the schedule ends by reloading (the page is about to go, so this matters for tests). */
  onSettled?: () => void;
  timers?: Partial<Timers>;
}

/**
 * Reloads the page after a crash, to pick up a fixed build: 30 s after this is called, if the page can be
 * loaded, and at most once per 10 minutes (a stamp in localStorage, in server time, spans reloads). If the
 * last reload was less than 10 minutes ago it waits out the rest. If the stamp cannot be written it does
 * not reload, since it could not tell a loop from a first time. It goes ahead even if a state that renders
 * has come in since: the reload is cheap, and the fresh page is the one that has the fixed build.
 * Returns the function that cancels it.
 */
export function scheduleCrashReload(options: CrashReloadOptions): () => void {
  const timers = resolveTimers(options.timers);
  const canReload = options.canReload ?? (() => canLoadPage({ timers: options.timers }));
  const reload = options.reload ?? (() => location.reload());
  let timer: unknown = null;
  let cancelled = false;

  const settle = () => {
    timer = null;
    options.onSettled?.();
  };
  const later = (ms: number) => {
    timer = timers.setTimeout(() => void attempt(), ms);
  };

  /** How much of the 10 minutes since the last crash reload is left. A stamp from the future counts as expired. */
  function gapLeft(): number {
    try {
      const stamp = Number(localStorage.getItem(CRASH_STAMP_KEY));
      const age = options.clock.now() - stamp;
      return Number.isFinite(stamp) && stamp > 0 && age >= 0 && age < CRASH_RELOAD_GAP_MS ? CRASH_RELOAD_GAP_MS - age : 0;
    } catch {
      return 0;
    }
  }

  function writeStamp(): boolean {
    try {
      localStorage.setItem(CRASH_STAMP_KEY, String(options.clock.now()));
      return true;
    } catch {
      return false;
    }
  }

  async function attempt(): Promise<void> {
    if (cancelled) return;
    const wait = gapLeft();
    if (wait > 0) return later(wait);
    let ok = false;
    try {
      ok = await canReload();
    } catch {
      // Counts as "cannot be loaded".
    }
    if (cancelled) return;
    if (!ok) return later(RELOAD_RETRY_MS);
    settle();
    if (writeStamp()) reload();
  }

  later(CRASH_RELOAD_DELAY_MS);
  return () => {
    cancelled = true;
    if (timer !== null) timers.clearTimeout(timer);
  };
}
