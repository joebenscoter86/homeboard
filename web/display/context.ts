// What the views under App need from the shell, so Home (Task 17) and the screen modes (Task 18) take
// it from here instead of being handed props down every level.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { DisplayState } from '@shared/types';
import type { Poller } from './poller';
import type { ServerClock } from './serverClock';

export interface Display {
  /** The latest state: from the last poll, or the cache at boot before the first one. */
  state: DisplayState;
  /** Server time. Use `clock.now()` for "now", never `Date.now()`: the frame's own clock can be years off. */
  clock: ServerClock;
  /** `pokeNow()` polls at once (after the fridge adds an event); `lastGoodAt()` is for the stale stamp. */
  poller: Poller;
}

export const DisplayContext = createContext<Display | null>(null);

export function useDisplay(): Display {
  const display = useContext(DisplayContext);
  if (!display) throw new Error('useDisplay() was called outside the display shell');
  return display;
}
