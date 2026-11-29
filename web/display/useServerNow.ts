// Home's heartbeat: it redraws on a timer, because the clock, the "Updated N min ago" stamp and the
// "that one is over" marks move with time, and a poll every 30 s (or none, offline) is no way to
// drive them. Time is the server's (`clock.now()`), never the frame's own, which can be years off.
import { useEffect, useState } from 'preact/hooks';
import type { ServerClock } from './serverClock';

/** The longest Home goes without redrawing. */
const TICK_MS = 15_000;
/** The redraw for a new minute comes this long after it starts, so it never lands just before it. */
const MINUTE_SLACK_MS = 50;

/**
 * Server time in ms, read at each render, with a redraw every 15 s and at each change of the minute
 * (so the big clock is never a minute late), and one as soon as the screen is shown again after a
 * sleep. Reading it at render means a redraw for any other reason, a new state say, shows the
 * current time too.
 */
export function useServerNow(clock: ServerClock): number {
  const [, setCount] = useState(0);

  useEffect(() => {
    const redraw = () => setCount((count) => count + 1);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const toNextMinute = 60_000 - (clock.now() % 60_000);
      timer = setTimeout(() => {
        redraw();
        schedule();
      }, Math.min(TICK_MS, toNextMinute + MINUTE_SLACK_MS));
    };
    const redrawIfVisible = () => {
      if (!document.hidden) redraw();
    };
    schedule();
    document.addEventListener('visibilitychange', redrawIfVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', redrawIfVisible);
    };
  }, [clock]);

  return clock.now();
}
