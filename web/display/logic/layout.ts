// Which events go in which of Home's day columns. Pure: the events, the server's "now" and the
// household's zone in, columns out, so the rules (a three-day event on each of its days, the 25-hour
// day when the clocks go back, "+N more") are tested without a screen. Everything here is date
// arithmetic on `@time/tz` and calendar dates, never on a day being 24 hours long. The Week and
// Month views' grids are built on the same columns, so a day holds the same events in all of them.
import type { AgendaEvent, Person } from '@shared/types';
import { WINDOW_DAYS } from '@shared/window';
import { localDate, zonedToUtc } from '@time/tz';
import { titleOf } from './events';

export interface DayColumn {
  /** The local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** "Today", or the short weekday ("Fri"). */
  label: 'Today' | string;
  /** The all-day events that cover this day. */
  allDay: AgendaEvent[];
  /** The timed events that overlap this day, by the time they start (or the day's start, if they began earlier). */
  timed: AgendaEvent[];
  /** How many events were left out because the day has more than `maxPerDay`. */
  more: number;
  /**
   * Today only: where the "NOW" line goes in `timed`, as the number of events that have started by
   * now (so a line at 0 is above the first, and one at `timed.length` is below the last). Null on
   * other days, and on today when nothing is timed.
   */
  nowIndex: number | null;
  /** Today only: the first timed event that starts after now. */
  nextId: string | null;
}

export interface LayoutOptions {
  /** Server time in ms. */
  nowMs: number;
  tz: string;
  /** Columns, starting today. */
  days: number;
  /** All-day and timed events together; the rest are counted in `more`. */
  maxPerDay: number;
  /** Person ids. Keeps the events with one of them; null keeps all. An empty set therefore keeps none. */
  filter: Set<string> | null;
}

/** `date` (`YYYY-MM-DD`) moved by `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

const weekdayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

/** The short weekday of a calendar date: it names the day itself, so no zone is involved. */
export const weekdayOf = (date: string): string => weekdayFormat.format(Date.parse(`${date}T12:00:00Z`));

/**
 * Whether the event is on the day that runs from `dayStart` to `dayEnd` (the instants of its two local
 * midnights, so a day with a clock change is the right length). An all-day event covers the dates from
 * `start` up to, but not including, `end`.
 */
function onDay(event: AgendaEvent, date: string, dayStart: number, dayEnd: number): boolean {
  if (event.allDay) return event.start <= date && (event.end > date || event.start === date);
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  if (!(start < dayEnd)) return false; // also false for a time that cannot be read
  if (end > start) return end > dayStart; // one that ends at the stroke of midnight is not on the next day
  return start >= dayStart; // no length, or an end that cannot be read: it is where it starts
}

/**
 * Chooses `room` of the timed events (in order). When some must go, the ones that are over go first,
 * the oldest of them: at 5 pm the morning matters less than the evening, and the first six events
 * of a busy day would otherwise be all there is to see.
 */
function keepUpcoming(timed: AgendaEvent[], room: number, nowMs: number): AgendaEvent[] {
  const over = (event: AgendaEvent) => Date.parse(event.end) <= nowMs;
  const ahead = timed.filter((event) => !over(event)).slice(0, room);
  const spare = room - ahead.length;
  const recent = spare > 0 ? timed.filter(over).slice(-spare) : [];
  const keep = new Set([...ahead, ...recent]);
  return timed.filter((event) => keep.has(event));
}

/**
 * Where the NOW line goes among `timed` (sorted by start) and which event is next: the line sits after
 * the events that have started, and the next one is the first that has not. Both null when there is
 * nothing timed.
 */
export function nowMarks(timed: AgendaEvent[], nowMs: number): { nowIndex: number | null; nextId: string | null } {
  if (timed.length === 0) return { nowIndex: null, nextId: null };
  const ahead = timed.findIndex((event) => Date.parse(event.start) > nowMs);
  return ahead === -1 ? { nowIndex: timed.length, nextId: null } : { nowIndex: ahead, nextId: timed[ahead]!.id };
}

/**
 * `column` with one event fewer and one more in `more`, for a column whose events do not fit on the
 * screen (the view measures; see DayColumn). On today it is the oldest event that is over, so what is
 * still to come stays; otherwise the last timed event, and the banners only once none is left.
 */
export function dropOne(column: DayColumn, nowMs: number): DayColumn {
  const isToday = column.nowIndex !== null;
  const over = isToday ? column.timed.findIndex((event) => Date.parse(event.end) <= nowMs) : -1;
  let { allDay, timed } = column;
  if (over !== -1) timed = timed.filter((_, index) => index !== over);
  else if (timed.length > 0) timed = timed.slice(0, -1);
  else allDay = allDay.slice(0, -1);
  return { ...column, allDay, timed, more: column.more + 1, ...(isToday ? nowMarks(timed, nowMs) : {}) };
}

/**
 * The columns for today and the days after it. A multi-day event is in each column it covers. The
 * server already sorts events by their local day, all-day first; a column re-sorts its timed events
 * by when they begin on that day, so one that started yesterday comes first. `maxPerDay` caps by
 * count; whether that many fit on the screen is for the view to measure, which then uses `dropOne`.
 */
export function layoutDays(events: AgendaEvent[], options: LayoutOptions): DayColumn[] {
  const { nowMs, tz, days, maxPerDay, filter } = options;
  const today = localDate(nowMs, tz);
  const shown = filter === null ? events : events.filter((event) => event.people.some((id) => filter.has(id)));

  return Array.from({ length: days }, (_, index): DayColumn => {
    const date = addDays(today, index);
    const isToday = index === 0;
    const dayStart = Date.parse(zonedToUtc(date, '00:00', tz));
    const dayEnd = Date.parse(zonedToUtc(addDays(date, 1), '00:00', tz));

    const onThisDay = shown.filter((event) => onDay(event, date, dayStart, dayEnd));
    const allDay = onThisDay.filter((event) => event.allDay);
    const timed = onThisDay
      .filter((event) => !event.allDay)
      .map((event, order) => ({ event, order, from: Math.max(Date.parse(event.start), dayStart) }))
      .sort((a, b) => a.from - b.from || a.order - b.order)
      .map(({ event }) => event);

    const allDayShown = allDay.slice(0, maxPerDay);
    const room = maxPerDay - allDayShown.length;
    const timedShown = timed.length <= room ? timed : isToday ? keepUpcoming(timed, room, nowMs) : timed.slice(0, room);

    const { nowIndex, nextId } = isToday ? nowMarks(timedShown, nowMs) : { nowIndex: null, nextId: null };

    return {
      date,
      label: isToday ? 'Today' : weekdayOf(date),
      allDay: allDayShown,
      timed: timedShown,
      more: allDay.length + timed.length - allDayShown.length - timedShown.length,
      nowIndex,
      nextId,
    };
  });
}

// ---- Week, Month and the day sheet ----

/** Many more than a day holds: the day sheet and the month want all of a day, not a count. */
const NO_LIMIT = 1000;
const WEEK_DAYS = 7;
const WEEK_MAX_PER_DAY = 5;
const MONTH_WEEKS = 6;
const MONTH_TITLES = 2;
const MONTH_DOTS = 4;
const DAY_MS = 86_400_000;

/** How many calendar days `to` is after `from` (negative when before). Both are dates, so there is no clock change in it. */
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export type GridOptions = Pick<LayoutOptions, 'nowMs' | 'tz' | 'filter'>;

/**
 * The seven days from today, for the Week view. They are the columns of Home with a lower cap, since
 * seven columns are narrow and wrap their titles: the view measures what fits (DayColumn) and counts
 * what it drops.
 */
export function weekGrid(events: AgendaEvent[], { nowMs, tz, filter }: GridOptions): DayColumn[] {
  return layoutDays(events, { nowMs, tz, filter, days: WEEK_DAYS, maxPerDay: WEEK_MAX_PER_DAY });
}

export interface MonthCell {
  /** The local calendar day, `YYYY-MM-DD`. */
  date: string;
  /** In the month that today is in; the days around it fill the first and last weeks. */
  inMonth: boolean;
  isToday: boolean;
  /**
   * Whether the screen has this day's events: from today through `WINDOW_DAYS` on. For any other day
   * (those before today above all) it has none, which is not the same as nothing being planned, so
   * the cell shows no dots or titles and is dimmed.
   */
  known: boolean;
  /** The colors of the people on the day's events, in the order of `people`, one for each color, at most 4. */
  dots: string[];
  /** What the first 2 events are called (all-day ones first); a busy one is "Busy". */
  titles: string[];
}

export interface MonthGridOptions extends GridOptions {
  /** In the order to draw their dots: an event for nobody in it gets no dot. */
  people: Person[];
}

/**
 * The month that today is in, as 6 weeks of 7 days that start on the Sunday on or before the 1st (so
 * it always has room for a month that begins late in a week). Days are the household's, and the events
 * on each are those of `layoutDays`, so a three-day trip is on all three and a day with a clock change
 * has the right events.
 */
export function monthGrid(events: AgendaEvent[], { nowMs, tz, filter, people }: MonthGridOptions): { weeks: MonthCell[][] } {
  const today = localDate(nowMs, tz);
  const first = `${today.slice(0, 8)}01`;
  const start = addDays(first, -new Date(`${first}T12:00:00Z`).getUTCDay());
  const lastKnown = addDays(today, WINDOW_DAYS);

  // Only the days the state covers need their events: from today to the end of the grid, or of the window.
  const lastWanted = addDays(start, MONTH_WEEKS * 7 - 1);
  const wanted = lastWanted < lastKnown ? lastWanted : lastKnown;
  const columns = new Map(
    layoutDays(events, { nowMs, tz, filter, days: Math.max(0, daysBetween(today, wanted) + 1), maxPerDay: NO_LIMIT }).map((c) => [c.date, c]),
  );

  const cells = Array.from({ length: MONTH_WEEKS * 7 }, (_, index): MonthCell => {
    const date = addDays(start, index);
    const column = columns.get(date);
    const shown = column ? [...column.allDay, ...column.timed] : [];
    const onIt = new Set(shown.flatMap((event) => event.people));
    const colors = people.filter((p) => onIt.has(p.id)).map((p) => p.color);
    return {
      date,
      inMonth: date.startsWith(today.slice(0, 7)),
      isToday: date === today,
      known: column !== undefined,
      dots: [...new Set(colors)].slice(0, MONTH_DOTS),
      titles: shown.slice(0, MONTH_TITLES).map(titleOf),
    };
  });
  return { weeks: Array.from({ length: MONTH_WEEKS }, (_, week) => cells.slice(week * 7, week * 7 + 7)) };
}

/**
 * All of one day, with no cap, for the day sheet: the column that Home and Week would draw, whole.
 * Null for a day before today, which the state has no events for.
 */
export function dayColumn(events: AgendaEvent[], { nowMs, tz, filter, date }: GridOptions & { date: string }): DayColumn | null {
  const offset = daysBetween(localDate(nowMs, tz), date);
  if (offset < 0) return null;
  return layoutDays(events, { nowMs, tz, filter, days: offset + 1, maxPerDay: NO_LIMIT })[offset] ?? null;
}
