// Calendar sync: copies each calendar's events for a rolling window from Google (or from an ICS
// feed) into the `events` table, which every screen reads. The rule that matters: a calendar that
// cannot be read keeps the events it had and is marked failing; an error never empties the fridge.
import { listCalendars } from '../db/repos';
import type { CalendarRow } from '../db/rows';
import { getSettings } from '../db/settings';
import { GoogleApiError, listEvents, PageLimitError, type GEvent } from '../google/calendar';
import { FetchFailure, isTimeoutError, withTimeout } from '../google/fetch';
import { fetchIcsEvents, IcsHttpError, IcsLimitError } from './ics';
import { normalizeEvent } from './normalize';

const DAY_MS = 86_400_000;
/** The window Google is asked for: from one day ago to 60 days ahead. */
const WINDOW_PAST_MS = 1 * DAY_MS;
const WINDOW_FUTURE_MS = 60 * DAY_MS;
/** The furthest ahead of UTC any time zone's clock runs (Line Islands, UTC+14). */
const MAX_UTC_OFFSET_MS = 14 * 3_600_000;

export interface SyncDeps {
  db: D1Database;
  /** A Google access token (see makeTokenSource). Asked for once per calendar; the source caches it. */
  token: () => Promise<string>;
  fetchImpl?: typeof fetch;
  now: () => number;
  /** Limit for each request to Google, in ms. Tests shorten it. */
  fetchTimeoutMs?: number;
}

/** `ok` counts the calendars that synced; `failed` lists the ones that did not, by their row id. */
export interface SyncResult {
  ok: number;
  failed: { calendarId: string; status: number | null }[];
}

/**
 * The span being synced, in the two shapes stored times come in: instants (`timeMin`, `timeMax`,
 * UTC ISO) for timed events and dates (`dateMin`, `dateMax`) for all-day ones.
 *
 * An all-day event is whole days in a zone sync does not know, anywhere from UTC-12 to UTC+14, so
 * the dates are chosen so that an all-day event inside them is one Google returns in every zone
 * (it returns events ending after `timeMin` and starting before `timeMax`). One near an edge is
 * left alone.
 * - `dateMin`: an event ending on date E ends no earlier than E 00:00Z minus 14 h, so it is surely
 *   after `timeMin` once E is later than the date of `timeMin + 14 h`.
 * - `dateMax`: an event starting on date S starts no later than S 12:00Z (UTC-12), so it is surely
 *   before `timeMax` once S is earlier than the date of `timeMax`. (Up to a day more careful than
 *   it needs to be; that edge is 60 days out.)
 */
interface SyncWindow {
  timeMin: string;
  timeMax: string;
  dateMin: string;
  dateMax: string;
}

function windowAt(nowMs: number): SyncWindow {
  const timeMin = new Date(nowMs - WINDOW_PAST_MS).toISOString();
  const timeMax = new Date(nowMs + WINDOW_FUTURE_MS).toISOString();
  const dateMin = new Date(Date.parse(timeMin) + MAX_UTC_OFFSET_MS).toISOString().slice(0, 10);
  return { timeMin, timeMax, dateMin, dateMax: timeMax.slice(0, 10) };
}

/** `deps.token()` rejected: the key is bad or revoked, or Google's token endpoint failed. */
class TokenFailure extends Error {
  constructor() {
    super('Could not get a Google access token');
    this.name = 'TokenFailure';
  }
}

type FetchEvents = (window: SyncWindow) => Promise<GEvent[]>;

/**
 * How to read one calendar's events. This is the one place the calendar kind decides it. `timezone`
 * is the household's, for an ICS feed's floating times (Google always answers with an offset).
 */
function eventSource(cal: CalendarRow, deps: SyncDeps, fetchImpl: typeof fetch, timezone: string): FetchEvents {
  switch (cal.kind) {
    case 'google':
      return async (w) => {
        const token = await deps.token().catch(() => {
          throw new TokenFailure(); // drop the cause: it can quote the key or Google's reply
        });
        return listEvents(token, cal.source, w.timeMin, w.timeMax, fetchImpl);
      };
    case 'ics':
      return (w) => fetchIcsEvents(cal.source, w.timeMin, w.timeMax, fetchImpl, timezone);
  }
}

/**
 * What goes in `last_error`, `sync_runs.error` and the result for a failed calendar: the HTTP
 * status, or a fixed word. Never the error's message, which can carry ids or event text.
 */
function failureOf(err: unknown): { status: number | null; code: string } {
  if (err instanceof GoogleApiError || err instanceof IcsHttpError) {
    return { status: err.status, code: String(err.status) };
  }
  if (err instanceof IcsLimitError) return { status: null, code: err.code };
  if (err instanceof FetchFailure) return { status: null, code: err.code };
  if (isTimeoutError(err)) return { status: null, code: 'timeout' }; // cut off while reading the body
  if (err instanceof PageLimitError) return { status: null, code: 'page-limit' };
  if (err instanceof TokenFailure) return { status: null, code: 'token' };
  return { status: null, code: 'error' }; // an unreadable reply, a database error, anything else
}

// Writes a row only when something changed, so an unchanged calendar costs no row writes (and
// `updated_at` means "last changed"). `pending` is in the comparison: an event the fridge added
// (pending 1) is confirmed, and set back to 0, the first time Google returns it.
const UPSERT_EVENT = `
  INSERT INTO events (calendar_id, event_id, start, end, all_day, title, location, busy, people, pending, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (calendar_id, event_id) DO UPDATE SET
    start = excluded.start, end = excluded.end, all_day = excluded.all_day, title = excluded.title,
    location = excluded.location, busy = excluded.busy, people = excluded.people,
    pending = excluded.pending, updated_at = excluded.updated_at
  WHERE (start, end, all_day, title, location, busy, people, pending) IS NOT
        (excluded.start, excluded.end, excluded.all_day, excluded.title, excluded.location,
         excluded.busy, excluded.people, excluded.pending)`;

/** Ids of the calendar's stored events that Google's own window filter would have returned. */
async function idsInWindow(db: D1Database, calendarId: string, w: SyncWindow): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT event_id FROM events WHERE calendar_id = ? AND (
         (all_day = 0 AND end > ? AND start < ?) OR (all_day = 1 AND end > ? AND start < ?))`,
    )
    .bind(calendarId, w.timeMin, w.timeMax, w.dateMin, w.dateMax)
    .all<{ event_id: string }>();
  return results.map((row) => row.event_id);
}

/**
 * Replaces the calendar's events in the window with what Google returned, in one batch: upserts,
 * removal of the events that are gone, and the calendar's `last_ok_at` all land together or not at all.
 */
async function syncCalendar(
  db: D1Database, cal: CalendarRow, fetchEvents: FetchEvents, w: SyncWindow, nowIso: string,
): Promise<void> {
  // Read what is stored before asking Google. An event the fridge adds after this point is not in
  // the list, so it cannot be mistaken for one Google dropped.
  const stored = await idsInWindow(db, cal.id, w);
  const rows = (await fetchEvents(w)).flatMap((g) => normalizeEvent(g, cal, nowIso) ?? []);
  const returned = new Set(rows.map((row) => row.eventId));

  await db.batch([
    ...rows.map((row) =>
      db.prepare(UPSERT_EVENT).bind(
        row.calendarId, row.eventId, row.start, row.end, row.allDay, row.title, row.location,
        row.busy, JSON.stringify(row.people), row.pending, row.updatedAt,
      ),
    ),
    ...stored
      .filter((id) => !returned.has(id))
      .map((id) => db.prepare('DELETE FROM events WHERE calendar_id = ? AND event_id = ?').bind(cal.id, id)),
    db
      .prepare('UPDATE calendars SET last_ok_at = ?, failing_since = NULL, last_error = NULL WHERE id = ?')
      .bind(nowIso, cal.id),
  ]);
}

/** Keeps the cached events. `failing_since` is set on the first failure and kept until a sync succeeds. */
async function markFailing(db: D1Database, calendarId: string, code: string, nowIso: string): Promise<void> {
  await db
    .prepare('UPDATE calendars SET failing_since = COALESCE(failing_since, ?), last_error = ? WHERE id = ?')
    .bind(nowIso, code, calendarId)
    .run();
}

/**
 * Syncs every calendar that is not hidden (Google or ICS), one after another, and records the run
 * in `sync_runs` (`ok` is the number of calendars that synced). A calendar that fails for any reason
 * keeps its cached events and is marked failing; the others still sync. Only a database failure
 * makes this reject.
 */
export async function syncAll(deps: SyncDeps): Promise<SyncResult> {
  const { db } = deps;
  const nowMs = deps.now();
  const nowIso = new Date(nowMs).toISOString();
  const window = windowAt(nowMs);
  const fetchImpl = withTimeout(deps.fetchImpl ?? ((input, init) => fetch(input, init)), deps.fetchTimeoutMs);

  const { meta } = await db.prepare('INSERT INTO sync_runs (started_at) VALUES (?)').bind(nowIso).run();

  const result: SyncResult = { ok: 0, failed: [] };
  const codes = new Set<string>();
  const { timezone } = await getSettings(db);
  for (const cal of await listCalendars(db)) {
    if (cal.displayMode === 'hidden') continue;
    const fetchEvents = eventSource(cal, deps, fetchImpl, timezone);
    try {
      await syncCalendar(db, cal, fetchEvents, window, nowIso);
      result.ok++;
    } catch (err) {
      const { status, code } = failureOf(err);
      result.failed.push({ calendarId: cal.id, status });
      codes.add(code);
      await markFailing(db, cal.id, code, nowIso);
    }
  }

  await db
    .prepare('UPDATE sync_runs SET finished_at = ?, ok = ?, failed_calendars = ?, error = ? WHERE id = ?')
    .bind(
      new Date(deps.now()).toISOString(), result.ok, result.failed.length,
      codes.size > 0 ? [...codes].join(',') : null, meta.last_row_id,
    )
    .run();
  return result;
}
