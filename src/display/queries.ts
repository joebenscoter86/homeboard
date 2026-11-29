// The two reads behind the display state that grow with the household's history: the photo library
// and the events table. The frame polls every 30 s (about 2,880 times a day, 304s included) and D1
// bills every row a query scans, so each is written to be answered from an index and to stop early.
// Without that, a library or a few years of events would use up the free plan's 5 million rows a day
// and `/api/display/state` would start failing. The indexes are in migrations 0002 and 0003; the
// tests pin the query plans.
import { eventFromDb, fromDb, type EventRow, type PhotoRow } from '../db/rows';

/**
 * Photos read for the playlist to choose from, newest first. The playlist sends at most 200, so more
 * candidates only buy variety. This bounds what a poll reads, and a library bigger than this loses
 * its oldest photos from the slideshow.
 */
export const MAX_CANDIDATES = 400;

/**
 * Index `photos_playlist (hidden, added_at DESC, id)` holds the visible photos already in this order,
 * so SQLite walks it and stops at the limit: outside Filming mode that is `MAX_CANDIDATES` rows and
 * no sort. In Filming mode only `demo` photos can be shown, so only those are asked for (otherwise
 * newer family photos could push every demo photo out of the candidates); the filter is applied as
 * the index is walked, so a Filming poll also reads past the family photos. Filming mode switches
 * itself off after 4 hours.
 */
export const PHOTO_CANDIDATES_SQL = `SELECT * FROM photos
  WHERE hidden = 0 AND (? = 0 OR source = 'demo') ORDER BY added_at DESC, id LIMIT ?`;

export async function listPhotoCandidates(db: D1Database, filming: boolean): Promise<PhotoRow[]> {
  const { results } = await db
    .prepare(PHOTO_CANDIDATES_SQL)
    .bind(filming ? 1 : 0, MAX_CANDIDATES)
    .all<Record<string, unknown>>();
  return results.map((raw) => fromDb<PhotoRow>(raw));
}

/**
 * The stored events that may fall in the display window (see `storedEventBounds`). Events are pruned
 * only three days after they end (db/prune.ts), and a calendar can hold years of future ones, so the
 * read is still bounded by index: `events_end (end)` starts it at today's events, not the oldest kept.
 * The unary plus on `start` takes `events_start` out of the running, whatever the planner's estimates:
 * that index can only bound the far end of the window, so it would walk all of history.
 */
export const EVENTS_IN_RANGE_SQL = 'SELECT * FROM events WHERE end >= ? AND +start < ?';

export async function listEventsInRange(
  db: D1Database,
  { endsFrom, startsBefore }: { endsFrom: string; startsBefore: string },
): Promise<EventRow[]> {
  const { results } = await db.prepare(EVENTS_IN_RANGE_SQL).bind(endsFrom, startsBefore).all<Record<string, unknown>>();
  return results.map(eventFromDb);
}
