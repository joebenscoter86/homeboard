// The planned 03:00 reload (PRD 7.4): a fresh page every night clears whatever a month of running on
// 1 GB of RAM leaves behind. It runs on server time and the household's timezone, so a frame with a
// wrong clock still reloads at the right hour, and once per local day.
import { localDate, localMinutes } from '@time/tz';
import { canLoadPage } from './reload';

const STAMP_KEY = 'hb:reloadedOn';
const CHECK_EVERY_MS = 20_000;
/** The reload may happen from 03:00 up to this many minutes later (the soak summary treats 03:00 to 03:10 as planned). */
const WINDOW_START_MIN = 3 * 60;
const WINDOW_MINUTES = 10;

export interface DailyReloadOptions {
  clock: { now(): number };
  /** The IANA zone to read the hour in, or null while it is not known yet (no state has arrived). */
  timezone(): string | null;
  reload(): void;
  /** Can the page be loaded again right now? Default: fetch it (see `canLoadPage`). */
  canReload?: () => Promise<boolean>;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

/**
 * Checks every 20 s whether server time in the household's zone is in 03:00 to 03:10, and if so
 * reloads, once per local date, provided the page can be loaded again (a reload that lands on the
 * WebView's error page is a dead screen; offline, with no worker to serve it, it stays up and tries
 * again at the next check, through the rest of the window). The date is written to localStorage just
 * before the reload, so the page that comes back up inside the window finds today already done and
 * does not reload again. If the stamp cannot be kept, there is no reload: it could not be told apart
 * from a loop. Returns the function that stops the checks.
 */
export function scheduleDailyReload(options: DailyReloadOptions): () => void {
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const canReload = options.canReload ?? (() => canLoadPage());
  let timer: unknown = null;
  let stopped = false;
  let probing = false;

  /** True once today's date is stamped, and also if storage cannot be read (no stamp, no reload). */
  function done(date: string): boolean {
    try {
      return localStorage.getItem(STAMP_KEY) === date;
    } catch {
      return true;
    }
  }

  /** True the first time it is asked on a local date. */
  function claim(date: string): boolean {
    try {
      if (localStorage.getItem(STAMP_KEY) === date) return false;
      localStorage.setItem(STAMP_KEY, date);
      return true;
    } catch {
      return false;
    }
  }

  async function reloadIfLoadable(date: string): Promise<void> {
    probing = true;
    let loads = false;
    try {
      loads = await canReload();
    } catch {
      // Counts as "does not load".
    }
    probing = false;
    if (loads && !stopped && claim(date)) options.reload();
  }

  function check(): void {
    timer = setTimer(check, CHECK_EVERY_MS);
    const tz = options.timezone();
    if (!tz || probing) return;
    try {
      const now = options.clock.now();
      const minutes = localMinutes(now, tz);
      if (minutes < WINDOW_START_MIN || minutes >= WINDOW_START_MIN + WINDOW_MINUTES) return;
      const date = localDate(now, tz);
      if (!done(date)) void reloadIfLoadable(date);
    } catch {
      // A timezone name Intl does not know (a bad setting): no reload tonight.
    }
  }

  timer = setTimer(check, CHECK_EVERY_MS);
  return () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
  };
}
