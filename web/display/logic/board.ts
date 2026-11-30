// What the idle board's calendar column says: the rest of today and then tomorrow, in a fixed number
// of lines. Day boundaries and which events are on a day come from `layoutDays`, so a day with a clock
// change is the right length here as it is on Home.
import type { AgendaEvent } from '@shared/types';
import { layoutDays } from './layout';

/** Many more than a day holds: the cut is made below, across both days. */
const NO_LIMIT = 1000;

export interface BoardAgenda {
  /** Today's events that have not ended: all-day first, then by start. */
  today: AgendaEvent[];
  /** Tomorrow's: all-day first, then by start. */
  tomorrow: AgendaEvent[];
  /** How many events did not fit in `maxLines`. */
  more: number;
}

export interface BoardAgendaOptions {
  nowMs: number;
  tz: string;
  /** The most events (lines) to return across both days. */
  maxLines: number;
}

/** Over once its end has passed; with no length, or an end that cannot be read, once its start has (as `layoutDays` places it). */
const isOver = (event: AgendaEvent, nowMs: number): boolean => {
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  return end > start ? end <= nowMs : start < nowMs;
};

/** Today fills the lines first; tomorrow gets what is left, and `more` counts the rest. */
export function boardAgenda(events: AgendaEvent[], { nowMs, tz, maxLines }: BoardAgendaOptions): BoardAgenda {
  const [today, tomorrow] = layoutDays(events, { nowMs, tz, days: 2, maxPerDay: NO_LIMIT, filter: null });
  // An all-day event has no end to pass; a timed one that is over has nothing left to say.
  const left = [...today!.allDay, ...today!.timed.filter((event) => !isOver(event, nowMs))];
  // A timed event still running past midnight is on today's list; it is not a second event tomorrow.
  const onToday = new Set(today!.timed.map((event) => event.id));
  const next = [...tomorrow!.allDay, ...tomorrow!.timed.filter((event) => !onToday.has(event.id))];
  const room = Math.max(0, maxLines);
  const shownToday = left.slice(0, room);
  const shownTomorrow = next.slice(0, room - shownToday.length);
  return { today: shownToday, tomorrow: shownTomorrow, more: left.length + next.length - shownToday.length - shownTomorrow.length };
}
