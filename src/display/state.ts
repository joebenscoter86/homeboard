// The display state: everything the fridge shows, built from rows the sync already wrote. It is a
// pure function of those rows and the clock, with no I/O, so the rules that keep things off the
// screen (hidden and busy calendars, Filming mode) live in one place and are tested without a
// database. The route (routes/display.ts) loads the rows and adds the HTTP details.
import { isNoteVisible } from '../notes/visibility';
import type { CalendarRow, EventRow, NoteRow, PhotoRow } from '../db/rows';
import type { Settings } from '../db/settings';
import type { AgendaEvent, DisplayState, Note, Person, PhotoRef, Weather } from '../shared/types';
import { WINDOW_DAYS } from '../shared/window';
import { localDate, zonedToUtc } from '../time/tz';

/** How long Filming mode stays on once it is switched on. */
export const FILMING_MS = 4 * 3_600_000;

export interface DisplayStateInput {
  now: number;
  settings: Settings;
  people: Person[];
  events: EventRow[];
  calendars: CalendarRow[];
  weather: Weather | null;
  notes: NoteRow[];
  /** Where a photo came from decides whether Filming mode may show it; the output drops it. */
  photos: (PhotoRef & { source: PhotoRow['source'] })[];
  version: string;
}

/** Whether Filming mode is on at `now`: `filmingUntil` is set and still ahead. */
export const isFilming = (settings: Pick<Settings, 'filmingUntil'>, now: number): boolean =>
  settings.filmingUntil !== null && Date.parse(settings.filmingUntil) > now;

/**
 * The state for the display at `now`. Outside Filming mode it shows the `events` calendars; in it,
 * only the `filming` ones, with the people, photos and notes cleared for the camera:
 * - people: only those whose name is in `filmingNames` (an exact match), here and on events;
 * - photos: only `demo` ones; no captions;
 * - events: no locations;
 * - notes: only those written since filming began (`filmingUntil` less `FILMING_MS`), with the
 *   author blanked (the text stays; the name could be anyone's).
 *
 * Calendars are judged at read time, so a mode change applies before the next sync: events of
 * `hidden` calendars are left out, and events of `busy` ones lose their title and location even
 * if the stored row still has them.
 */
export function buildDisplayState(input: DisplayStateInput): DisplayState {
  const { now, settings } = input;
  const filming = isFilming(settings, now);

  const calendars = onScreen(input.calendars, filming);
  const names = new Set(settings.filmingNames);
  const people = filming ? input.people.filter((person) => names.has(person.name)) : input.people;
  const filmingSince = filming ? Date.parse(settings.filmingUntil!) - FILMING_MS : null;

  return {
    serverTime: new Date(now).toISOString(),
    version: input.version,
    people: people.map(({ id, name, initial, color, sort }) => ({ id, name, initial, color, sort })),
    events: agenda(input.events, calendars, { now, tz: settings.timezone, filming, personIds: new Set(people.map((p) => p.id)) }),
    weather: input.weather,
    notes: visibleNotes(input.notes, now, filmingSince),
    photos: input.photos
      .filter((photo) => !filming || photo.source === 'demo')
      .map(({ id, url, caption, width, height }) => ({ id, url, caption: filming ? null : caption, width, height })),
    config: { timezone: settings.timezone, idle: settings.idle, brightness: settings.brightness, filming },
    lastSyncOkAt: oldestSyncOk(calendars),
  };
}

/** The calendars the display is showing: not hidden, and the filming ones if and only if filming. */
function onScreen(calendars: CalendarRow[], filming: boolean): Map<string, CalendarRow> {
  return new Map(
    calendars
      .filter((cal) => cal.displayMode !== 'hidden' && (cal.role === 'filming') === filming)
      .map((cal) => [cal.id, cal]),
  );
}

/**
 * The oldest `lastOkAt`, or null if one of the calendars has never synced OK (or has no usable
 * time), or there are none: "everything on screen was current at this moment" must not be claimed
 * when any of it is unknown.
 */
function oldestSyncOk(calendars: Map<string, CalendarRow>): string | null {
  let oldest: { ms: number; iso: string } | null = null;
  for (const { lastOkAt } of calendars.values()) {
    const ms = lastOkAt === null ? NaN : Date.parse(lastOkAt);
    if (lastOkAt === null || Number.isNaN(ms)) return null;
    if (oldest === null || ms < oldest.ms) oldest = { ms, iso: lastOkAt };
  }
  return oldest?.iso ?? null;
}

// ---- events ----

/** The window in the two shapes event times come in: local dates for all-day events, instants for timed ones. */
interface EventWindow {
  firstDay: string;
  lastDay: string;
  fromMs: number;
  /** Exclusive: the start of the day after `lastDay`. */
  toMs: number;
}

/** `date` (`YYYY-MM-DD`) moved by `days` calendar days. */
const addDays = (date: string, days: number): string => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

/** Local midnights are found by zone rules, not by adding 24 h, so a day with a clock change is the right length. */
function windowAt(now: number, tz: string): EventWindow {
  const firstDay = localDate(now, tz);
  const lastDay = addDays(firstDay, WINDOW_DAYS);
  return {
    firstDay,
    lastDay,
    fromMs: Date.parse(zonedToUtc(firstDay, '00:00', tz)),
    toMs: Date.parse(zonedToUtc(addDays(lastDay, 1), '00:00', tz)),
  };
}

/**
 * Bounds for reading events from the database: every event the display can show has
 * `end >= endsFrom` and `start < startsBefore`, comparing the stored text as it is. Timed events are
 * stored as UTC ISO timestamps and all-day ones as `YYYY-MM-DD` dates, and a timestamp sorts after
 * the date it falls on, so one pair of dates bounds both shapes. They are deliberately loose, by a
 * day or two: `agenda` does the exact test. Assumes an event never ends before it starts.
 * - `endsFrom`, the day before the first day: the window opens at local midnight, which in a zone
 *   from UTC-12 to UTC+14 falls on the UTC date of the first day or the one before; an event that
 *   ends after that ends on or after that UTC date. (An all-day event's end date is exclusive, so
 *   it is later than the first day.)
 * - `startsBefore`, two days after the last day: the window closes at local midnight after the last
 *   day, which falls on the UTC date of the last day or the one after; an event that starts before
 *   that starts on or before that UTC date.
 */
export function storedEventBounds(now: number, tz: string): { endsFrom: string; startsBefore: string } {
  const { firstDay, lastDay } = windowAt(now, tz);
  return { endsFrom: addDays(firstDay, -1), startsBefore: addDays(lastDay, 2) };
}

/**
 * Whether the event overlaps the window, so one that began yesterday and is still going counts.
 * All-day events compare by date (`end` is exclusive), timed ones by instant. One that is zero
 * length counts if it starts inside the window.
 */
function inWindow(row: EventRow, w: EventWindow): boolean {
  if (row.allDay !== 0) return row.start <= w.lastDay && (row.start >= w.firstDay || row.end > w.firstDay);
  const start = Date.parse(row.start);
  return start < w.toMs && (start >= w.fromMs || Date.parse(row.end) > w.fromMs);
}

/**
 * The events to show, in a fixed order (by local day, all-day first, then start, end and id), so
 * the same rows always give the same body and so the same ETag, whatever order they were read in.
 * `personIds` are the people on screen; while `filming`, an event names no one else.
 */
function agenda(
  rows: EventRow[],
  calendars: Map<string, CalendarRow>,
  { now, tz, filming, personIds }: { now: number; tz: string; filming: boolean; personIds: Set<string> },
): AgendaEvent[] {
  const window = windowAt(now, tz);
  const entries = rows.flatMap((row) => {
    const cal = calendars.get(row.calendarId);
    if (!cal || !inWindow(row, window)) return [];
    // A busy-mode calendar, or an event marked busy, shows when but not what or where.
    const masked = cal.displayMode === 'busy' || row.busy !== 0;
    const event: AgendaEvent = {
      id: eventId(row),
      title: masked ? null : row.title,
      start: row.start,
      end: row.end,
      allDay: row.allDay !== 0,
      location: masked || filming ? null : row.location,
      people: filming ? row.people.filter((id) => personIds.has(id)) : row.people,
      busy: masked,
      pending: row.pending !== 0,
    };
    const day = row.allDay !== 0 ? row.start : localDate(Date.parse(row.start), tz);
    return [{ event, day, startMs: Date.parse(row.start), endMs: Date.parse(row.end) }];
  });
  const cmp = <T extends string | number>(a: T, b: T): number => (a < b ? -1 : a > b ? 1 : 0);
  entries.sort(
    (a, b) =>
      cmp(a.day, b.day) ||
      cmp(Number(b.event.allDay), Number(a.event.allDay)) ||
      cmp(a.startMs, b.startMs) ||
      cmp(a.endMs, b.endMs) ||
      cmp(a.event.id, b.event.id),
  );
  return entries.map((entry) => entry.event);
}

/**
 * An id for the display to key an event by: the same on every poll, different for every event,
 * and made of neither the calendar id (an email address, for a Google calendar) nor the event id.
 * Not a secret: it cannot be unpicked by chance, which is all the display needs.
 */
function eventId(row: EventRow): string {
  // NUL cannot be in either id, so two different pairs never read as the same text.
  return shortHash(`${row.calendarId}\0${row.eventId}`);
}

/** cyrb53: a fast 53-bit string hash with no dependencies, as base 36. Sync, unlike `crypto.subtle`. */
function shortHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// ---- notes ----

/**
 * Notes still wanted (see `isNoteVisible`: new, or done within the last day), in the order given. While filming
 * (`filmingSince` is when it began), also only those created since, so an earlier note cannot
 * show on camera, and with no author: anyone may have posted it, not just the people cleared for
 * the camera, and with no `doneBy` for the same reason. A `createdAt` that cannot be read counts as earlier.
 */
function visibleNotes(notes: NoteRow[], now: number, filmingSince: number | null): Note[] {
  return notes
    .filter((n) => isNoteVisible(n, now) && (filmingSince === null || Date.parse(n.createdAt) >= filmingSince))
    .map(({ id, text, author, createdAt, doneAt, doneBy }) => ({
      id, text, createdAt, doneAt,
      author: filmingSince === null ? author : '',
      doneBy: filmingSince === null ? doneBy : null,
    }));
}
