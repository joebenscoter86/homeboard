// Turns one Google Calendar event into the `events` row the display reads. Pure: no I/O, no clock
// (the caller passes `nowIso`), so privacy masking and time handling are unit-tested in isolation.
import type { CalendarRow, EventRow } from '../db/rows';
import type { GEvent } from '../google/calendar';
import { zonedToUtc } from '../time/tz';

const HAS_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/i;
const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/;

/**
 * A timed event's moment as a UTC ISO string (`toISOString()` form), so stored times compare as
 * strings. Google always sends an offset; an offset-less time (a feed that names its zone
 * separately) is read in `timeZone`, to the minute, and as UTC when there is none. Null if it is
 * not a time at all.
 */
function instantOf(dateTime: string, timeZone: string | undefined): string | null {
  let iso = dateTime;
  const local = LOCAL_DATE_TIME.exec(dateTime);
  if (!HAS_OFFSET.test(dateTime) && local) {
    try {
      iso = timeZone ? zonedToUtc(local[1]!, local[2]!, timeZone) : `${dateTime}Z`;
    } catch {
      return null; // a zone name Intl does not know
    }
  }
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** `homeboardPeople` is a comma list of person ids. */
function peopleOf(g: GEvent, cal: CalendarRow): string[] {
  const listed = (g.extendedProperties?.private?.homeboardPeople ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (listed.length > 0) return listed;
  return cal.personId ? [cal.personId] : [];
}

/** The calendar owner's own answer to an invitation, from the attendee marked `self`; undefined when the event has no invitation for them. */
const myResponse = (g: GEvent) => g.attendees?.find((attendee) => attendee.self === true)?.responseStatus;

/**
 * The row for `g` on `cal`, or null when nothing should be stored: the event is cancelled, the
 * calendar owner declined it, the calendar is `hidden`, or the event has no usable start and end.
 *
 * Timed events keep UTC ISO strings. All-day events keep the date-only strings Google sends, end
 * exclusive (a one-day event on the 1st ends on the 2nd). Private and confidential events,
 * events with no title, and every event on a `busy`-mode calendar become "busy": no title and no
 * location, but they still occupy their time. So does an invitation not yet answered
 * (`needsAction`): the fridge must not announce an invitation from a stranger, but the time may
 * well be taken. An accepted or tentative one shows as any event does.
 */
export function normalizeEvent(g: GEvent, cal: CalendarRow, nowIso: string): EventRow | null {
  if (g.status === 'cancelled' || cal.displayMode === 'hidden') return null;
  const response = myResponse(g);
  if (response === 'declined') return null;

  const allDay = g.start.date !== undefined;
  let start: string | null;
  let end: string | null;
  if (allDay) {
    start = g.start.date ?? null;
    end = g.end.date ?? null;
  } else {
    start = g.start.dateTime ? instantOf(g.start.dateTime, g.start.timeZone) : null;
    end = g.end.dateTime ? instantOf(g.end.dateTime, g.end.timeZone) : null;
  }
  if (start === null || end === null) return null;

  const title = g.summary?.trim() ? g.summary : null;
  const masked =
    g.visibility === 'private' || g.visibility === 'confidential' || title === null || cal.displayMode === 'busy' ||
    response === 'needsAction';

  return {
    calendarId: cal.id,
    eventId: g.id,
    start,
    end,
    allDay: allDay ? 1 : 0,
    title: masked ? null : title,
    location: masked ? null : g.location || null,
    busy: masked ? 1 : 0,
    people: peopleOf(g, cal),
    pending: 0,
    updatedAt: nowIso,
  };
}
