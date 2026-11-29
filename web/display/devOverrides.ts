// For `vite` (the dev server) only: main.tsx calls this under `import.meta.env.DEV`, so none of it
// is in a production build. It lets the screen modes be seen on a desktop, where there is no kiosk and
// it is not night:
// - `/display/?now=2026-10-22T22:31:00-07:00` sets the server clock to that time (and lets it run on);
// - with no `window.Homeboard`, a stand-in logs the brightness and dark calls to the console.
import type { HomeboardBridge } from '@shared/types';
import type { ServerClock } from './serverClock';

/** The clock `?now=` asks for, or null if there is no such parameter or it is not a time. */
export function devClock(
  search: string,
  monotonic: () => number = () => performance.now(),
): ServerClock | null {
  // A `+` in a query string is a space, and an offset like +05:30 is a likely thing to type.
  const iso = new URLSearchParams(search).get('now')?.trim().replace(' ', '+');
  const startMs = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(startMs)) return null;
  const startedAt = monotonic();
  return {
    // The server never speaks, so the override is not moved by it.
    update() {},
    now: () => startMs + (monotonic() - startedAt),
    // It is as good as the server's word, which is what going dark waits for.
    isLive: () => true,
  };
}

/** Puts a `window.Homeboard` that logs its calls where there is none. True if it did. */
export function installDevBridge(target: { Homeboard?: HomeboardBridge } = window, log: (...args: unknown[]) => void = console.log): boolean {
  if (target.Homeboard) return false;
  target.Homeboard = {
    setBrightness(level) {
      log('[homeboard dev] setBrightness', level);
      return true;
    },
    goDark(wakeAtEpochMs) {
      log('[homeboard dev] goDark', wakeAtEpochMs, new Date(wakeAtEpochMs).toISOString());
      return true;
    },
    // 'null' is not a health, so the heartbeat reports no kiosk rather than made-up numbers.
    getHealth: () => 'null',
    version: () => 'dev',
  };
  return true;
}

/** Installs the stand-in bridge and returns the clock for `?now=`, if it is there. */
export function devOverrides(): ServerClock | null {
  installDevBridge();
  return devClock(location.search);
}
