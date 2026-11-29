// What the fridge's "+" sheet sends, and what it becomes: the validation, the Google event, and the
// id that makes a retried POST harmless. Pure: the clock and the known people come in as arguments,
// so the rules are tested without a database or Google. The route (routes/displayEvents.ts) owns
// the I/O and the idempotency claim.
import type { GEvent } from '../google/calendar';
import { MAX_DAYS_AHEAD, MAX_TITLE_CHARS } from '../shared/fridgeAdd';
import { localDate, zonedToUtc } from '../time/tz';

export const MAX_KEY_CHARS = 100;
const DURATIONS_MIN = [30, 60, 90, 120];
const DEFAULT_DURATION_MIN = 60;

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A validated request. An all-day event has no time of day or length. */
export type FridgeAdd = {
  idempotencyKey: string;
  /** Trimmed. */
  title: string;
  /** `YYYY-MM-DD`, a real day from local today through `MAX_DAYS_AHEAD` days on. */
  date: string;
  /** Known person ids, at least one, no repeats. */
  people: string[];
} & ({ allDay: true } | { allDay: false; startTime: string; durationMin: number });

export type ParseResult = { ok: true; add: FridgeAdd } | { ok: false; error: string };

export interface ParseContext {
  now: number;
  /** The settings time zone: it decides which day "today" is. */
  tz: string;
  personIds: ReadonlySet<string>;
}

const fail = (error: string): ParseResult => ({ ok: false, error });

/** `date` moved by `days` whole days. Calendar arithmetic, so no time zone or DST gets involved. */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Whether `text` is `YYYY-MM-DD` and a day that exists (not 2026-02-30). */
function isRealDay(text: string): boolean {
  if (!DAY.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Checks a request body. The error is a fixed sentence about the field, never an echo of what was
 * sent. For an all-day event `startTime` and `durationMin` are ignored, whatever they hold.
 */
export function parseFridgeAdd(body: unknown, ctx: ParseContext): ParseResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('The body must be a JSON object');
  const { idempotencyKey, title, date, allDay, startTime, durationMin, people } = body as Record<string, unknown>;

  if (typeof idempotencyKey !== 'string' || idempotencyKey === '' || idempotencyKey.length > MAX_KEY_CHARS) {
    return fail(`idempotencyKey must be 1 to ${MAX_KEY_CHARS} characters`);
  }

  if (typeof title !== 'string') return fail('title must be text');
  const trimmed = title.trim();
  if (trimmed === '') return fail('title is required');
  // Characters as people count them: an emoji is one, though it is two UTF-16 units.
  if ([...trimmed].length > MAX_TITLE_CHARS) return fail(`title must be at most ${MAX_TITLE_CHARS} characters`);

  if (typeof date !== 'string' || !isRealDay(date)) return fail('date must be a day as YYYY-MM-DD');
  // YYYY-MM-DD sorts as text in date order.
  const today = localDate(ctx.now, ctx.tz);
  if (date < today) return fail('date must be today or later');
  if (date > addDays(today, MAX_DAYS_AHEAD)) return fail(`date must be within ${MAX_DAYS_AHEAD} days from today`);

  if (typeof allDay !== 'boolean') return fail('allDay must be true or false');

  let when: { allDay: true } | { allDay: false; startTime: string; durationMin: number } = { allDay: true };
  if (!allDay) {
    if (typeof startTime !== 'string' || !CLOCK.test(startTime)) return fail('startTime must be a time of day as HH:MM');
    if (durationMin !== undefined && !DURATIONS_MIN.some((minutes) => minutes === durationMin)) {
      return fail(`durationMin must be ${DURATIONS_MIN.slice(0, -1).join(', ')} or ${DURATIONS_MIN.at(-1)}`);
    }
    when = { allDay: false, startTime, durationMin: (durationMin as number | undefined) ?? DEFAULT_DURATION_MIN };
  }

  if (!Array.isArray(people) || people.length === 0 || people.some((id) => typeof id !== 'string')) {
    return fail('people must list at least one person');
  }
  const ids = people as string[];
  if (new Set(ids).size !== ids.length) return fail('people must not repeat a person');
  if (ids.some((id) => !ctx.personIds.has(id))) return fail('people must all be known people');

  return { ok: true, add: { idempotencyKey, title: trimmed, date, people: ids, ...when } };
}

// Lowercase base32hex, the alphabet Google allows in an event id (a-v and 0-9). It is also the digit
// order of `Number#toString(32)`.
const BASE32HEX = '0123456789abcdefghijklmnopqrstuv';
/** 25 bytes are 200 bits, exactly 40 characters: collision-free in practice, and short enough to read in a log. */
const ID_HASH_BYTES = 25;

/**
 * The Google event id for an idempotency key: `hb` plus base32hex of its SHA-256. Google takes 5 to
 * 1024 characters of a-v and 0-9, and refuses (409) an insert of an id it has already seen on that
 * calendar, so a retried insert can never make a second event.
 */
export async function googleEventId(idempotencyKey: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(idempotencyKey)));
  let id = '';
  let bits = 0;
  let buffer = 0;
  for (const byte of digest.subarray(0, ID_HASH_BYTES)) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      id += BASE32HEX[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1; // keep only the bits not yet written
  }
  return `hb${id}`;
}

/**
 * The event to insert into Google. A timed event starts at the wall time asked for, in `tz`, and
 * ends at an exact instant: the start plus its length, which stays right across midnight and a
 * clock change (an end given as a wall time could fall in the hour that happens twice). An all-day
 * event is the day, ending the day after (the end is exclusive).
 */
export function googleEvent(add: FridgeAdd, id: string, tz: string): Omit<GEvent, 'status'> {
  const common = {
    id,
    summary: add.title,
    extendedProperties: { private: { homeboardPeople: add.people.join(','), homeboardSource: 'fridge' } },
  };
  if (add.allDay) return { ...common, start: { date: add.date }, end: { date: addDays(add.date, 1) } };

  const startMs = Date.parse(zonedToUtc(add.date, add.startTime, tz));
  return {
    ...common,
    start: { dateTime: `${add.date}T${add.startTime}:00`, timeZone: tz },
    end: { dateTime: new Date(startMs + add.durationMin * 60_000).toISOString(), timeZone: tz },
  };
}
