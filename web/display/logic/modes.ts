// Which screen the fridge shows, from when it was last touched and last approached: Home or one of
// its views, the board (photos, notes and the day; the mode is still called `photos`), the dim clock
// for a visitor at night, or nothing. Pure, so the timings (2 min back to Home, 5 min to the board,
// 60 s of night light) are tested without a screen.
import type { DisplayConfig } from '@shared/types';
import type { BrightnessPlan } from './brightness';

export type Mode = 'interactive' | 'photos' | 'night-dark' | 'night-wake';
export type View = 'home' | 'week' | 'month' | 'add';

export interface ModeInput {
  /** Server time, ms. Every stamp below is server time too, taken when the event arrived. */
  nowMs: number;
  lastTouchMs: number;
  lastPresenceMs: number;
  plan: BrightnessPlan;
  idle: DisplayConfig['idle'];
  nightWakeMs: number;
  /** The view the screen is on, as it was left. */
  view: View;
  /**
   * At night: a tap on the night clock opened the board (and a touch on it, Home), and it has been
   * touched within `homeAfterMs` since. The screen machine keeps this, and which of the two is up;
   * here it only means the screen stays lit on the view it is on.
   */
  nightOpen?: boolean;
}

/**
 * The mode and the view for `s`.
 * - At night (the plan is dark) it is dark, except for `nightWakeMs` after a touch or someone being
 *   seen, when it is `night-wake`, or while `nightOpen` (a tap on the night clock opened the board),
 *   when it is `interactive` on the view it is on (the screen machine shows the board over it). The view is Home again by day.
 * - By day it is `photos` (the board) once it has been `photoAfterMs` since the last touch and the
 *   last sighting; until then `interactive`. Photos or not: the board without them still shows the
 *   notes and the day.
 * - The view goes back to `home` `homeAfterMs` after the last touch. A sighting does not count:
 *   someone walking past is no reason to keep the month open.
 */
export function nextMode(s: ModeInput): { mode: Mode; view: View } {
  const lastActiveMs = Math.max(s.lastTouchMs, s.lastPresenceMs);

  if (s.plan.kind === 'dark') {
    if (s.nightOpen) return { mode: 'interactive', view: s.view };
    return { mode: s.nowMs - lastActiveMs < s.nightWakeMs ? 'night-wake' : 'night-dark', view: 'home' };
  }
  if (s.nowMs - lastActiveMs >= s.idle.photoAfterMs) return { mode: 'photos', view: 'home' };
  return { mode: 'interactive', view: s.nowMs - s.lastTouchMs >= s.idle.homeAfterMs ? 'home' : s.view };
}
