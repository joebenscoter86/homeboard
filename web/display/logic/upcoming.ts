// Which events the quiet screens mention: the strip along the bottom of photo mode, and the dim clock
// at night. Day boundaries come from `layoutDays`, so a day that holds a clock change is the right
// length here as it is on Home.
import type { AgendaEvent, DisplayConfig } from '@shared/types';
import { localDate, localMinutes } from '@time/tz';
import { brightnessPlan } from './brightness';
import { layoutDays } from './layout';

/** Many more than a day holds: these screens want the first of the day, not a count. */
const NO_LIMIT = 1000;
/** How far ahead the strip looks, in days. */
const HORIZON_DAYS = 7;

export interface UpcomingEvent {
  event: AgendaEvent;
  /** "Today", "Tomorrow" or the short weekday. */
  day: 'Today' | 'Tomorrow' | string;
}

/**
 * The next `count` timed events that have not started yet, over the next week, soonest first.
 * All-day events are left out: they are on Home all day, and this is for what is next by the clock.
 */
export function nextEvents(events: AgendaEvent[], nowMs: number, tz: string, count: number): UpcomingEvent[] {
  const columns = layoutDays(events, { nowMs, tz, days: HORIZON_DAYS, maxPerDay: NO_LIMIT, filter: null });
  const seen = new Set<string>(); // an event that spans days is in each of their columns
  const upcoming: UpcomingEvent[] = [];
  columns.forEach((column, index) => {
    const day = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : column.label;
    for (const event of column.timed) {
      if (!(Date.parse(event.start) > nowMs) || seen.has(event.id)) continue;
      seen.add(event.id);
      upcoming.push({ event, day });
    }
  });
  return upcoming.slice(0, count);
}

export interface MorningFirst {
  /** The first thing on the morning, or null when it is empty. */
  event: AgendaEvent | null;
  /** The morning's date, for writing the event's time. */
  date: string;
  /** "This morning" after midnight, "Tomorrow" before it. */
  label: 'This morning' | 'Tomorrow';
}

/**
 * The first thing on the coming morning: the morning the dark ends in, by the brightness plan. That
 * is today's before `dayFrom` (at 00:30 the morning to wake up to is this one) and tomorrow's after
 * it. Of that day, the first timed event that has not started, since that says when to be up, or else
 * the first all-day one. The morning's date and its label come even when it is empty.
 */
export function morningFirst(
  events: AgendaEvent[],
  nowMs: number,
  tz: string,
  brightness: DisplayConfig['brightness'],
): MorningFirst {
  const plan = brightnessPlan(localMinutes(nowMs, tz), nowMs, brightness, tz);
  const columns = layoutDays(events, { nowMs, tz, days: 2, maxPerDay: NO_LIMIT, filter: null });
  const thisMorning = plan.kind === 'dark' && localDate(plan.wakeAtMs, tz) === columns[0]!.date;
  const column = columns[thisMorning ? 0 : 1]!;
  // Today's column also holds what is over, or under way, from the night before.
  const timed = thisMorning ? column.timed.filter((event) => Date.parse(event.start) > nowMs) : column.timed;
  return { event: timed[0] ?? column.allDay[0] ?? null, date: column.date, label: thisMorning ? 'This morning' : 'Tomorrow' };
}
