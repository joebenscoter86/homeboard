// What the 5-minute health cron deletes, so that no table grows for as long as the fridge runs. Each
// rule keeps well clear of anything that is still read, and each delete is answered from an index
// (migrations 0003–0005; the plan tests in test/prune.test.ts pin that), so a run reads only the rows
// it deletes. The `cache` table is never touched: each entry's expiry is its own business.

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * How long heartbeats, sync runs, the email and text logs, handled text-event ids, fridge-add keys and
 * resolved alerts are kept. The soak route looks back up to 30 days (and reads the last beat from
 * before that), and the PRD's success metric is 30 days of heartbeat history.
 */
const HISTORY_DAYS = 35;
/** How long an event is kept after it ends. Sync reads back one day, the display from yesterday (local). */
const EVENT_DAYS = 3;
/** How long a note is kept once it is dismissed, done or expired. Neither the phone nor the fridge shows it then. */
const NOTE_DAYS = 7;

/** One delete: `sql` takes a single parameter, `cutoff`, and deletes the rows older than it. */
export interface PruneStatement {
  sql: string;
  cutoff: string;
}

/**
 * The deletes for a run at `now`. Events come in two shapes, so they take two:
 * - a timed event stores its end as a UTC instant, and goes once that is more than 3 days ago;
 * - an all-day event stores an exclusive end date, whole days in a zone the server does not know. In
 *   UTC-12, the zone furthest behind, it ends at noon UTC on that date, so it goes once its end date
 *   is before the UTC date of the cutoff less 12 hours: by then it has been over a day longer than
 *   that even there.
 */
export function pruneStatements(now: number): PruneStatement[] {
  const before = (days: number): string => new Date(now - days * DAY_MS).toISOString();
  const allDayCutoff = new Date(now - EVENT_DAYS * DAY_MS - 12 * HOUR_MS).toISOString().slice(0, 10);
  return [
    { sql: 'DELETE FROM heartbeats WHERE at < ?', cutoff: before(HISTORY_DAYS) },
    { sql: 'DELETE FROM sync_runs WHERE started_at < ?', cutoff: before(HISTORY_DAYS) },
    { sql: 'DELETE FROM events WHERE end < ? AND all_day = 0', cutoff: before(EVENT_DAYS) },
    { sql: 'DELETE FROM events WHERE end < ? AND all_day = 1', cutoff: allDayCutoff },
    { sql: 'DELETE FROM notes WHERE dismissed_at < ?', cutoff: before(NOTE_DAYS) },
    { sql: 'DELETE FROM notes WHERE expires_at < ?', cutoff: before(NOTE_DAYS) },
    { sql: 'DELETE FROM notes WHERE done_at < ?', cutoff: before(NOTE_DAYS) },
    { sql: 'DELETE FROM photo_ingest_log WHERE at < ?', cutoff: before(HISTORY_DAYS) },
    // Handled event ids need only outlast Telnyx's retries; they go with the logs.
    { sql: 'DELETE FROM sms_events WHERE at < ?', cutoff: before(HISTORY_DAYS) },
    { sql: 'DELETE FROM sms_log WHERE at < ?', cutoff: before(HISTORY_DAYS) },
    { sql: 'DELETE FROM fridge_adds WHERE created_at < ?', cutoff: before(HISTORY_DAYS) },
    // An open alert has no resolved_at, so it never matches.
    { sql: 'DELETE FROM alerts WHERE resolved_at < ?', cutoff: before(HISTORY_DAYS) },
  ];
}

/** Runs every delete of `pruneStatements(now)` in one batch: all of them land, or none. */
export async function pruneHistory(db: D1Database, now: number): Promise<void> {
  await db.batch(pruneStatements(now).map(({ sql, cutoff }) => db.prepare(sql).bind(cutoff)));
}
