// The fridge's "+" sheet: POST /api/display/events adds one event to Google Calendar. A laggy frame
// can double-tap Save or retry a POST, and that must make exactly one event. Three layers hold it:
// 1. the idempotency key is claimed in `fridge_adds` before anything is sent, so a repeat is
//    answered from there and a simultaneous twin is turned away;
// 2. the Google event id is derived from the key, and Google refuses (409) an id it has seen, so
//    even a lost claim cannot make a second event;
// 3. a failure of any kind frees the claim, so the retry that follows is not stuck behind it.
// Every route here is behind `deviceAuth` (see worker.ts).
import { Hono } from 'hono';
import { listPeople, NoWritableCalendarError, writableCalendar } from '../db/repos';
import type { CalendarRow, EventRow } from '../db/rows';
import { getSettings } from '../db/settings';
import { googleEvent, googleEventId, parseFridgeAdd } from '../display/fridgeAdd';
import { isFilming } from '../display/state';
import type { AppEnv, Env } from '../env';
import { GoogleApiError, insertEvent } from '../google/calendar';
import { FETCH_TIMEOUT_MS } from '../google/fetch';
import { normalizeEvent } from '../sync/normalize';
import { readJson } from './input';

export interface FridgeAddDeps {
  /** A Google access token (see makeTokenSource). */
  token: (env: Env) => Promise<string>;
  /** `fetch` for Google Calendar, with a time limit in production. */
  fetchImpl: typeof fetch;
}

/**
 * How old an unfinished claim must be before the next request takes it over. A live request holds
 * its claim for two Google calls at most (the token and the insert, `FETCH_TIMEOUT_MS` each) and a
 * few database writes, so this is twice that: only a request that died leaves a claim this old.
 * Taking it over is safe anyway, because the Google event id is the same, so Google refuses a
 * second insert.
 */
const CLAIM_STALE_MS = 4 * FETCH_TIMEOUT_MS;

/** Most events one frame may add in `ADD_WINDOW_MS`: a family adds a few a day, so this only stops a stolen cookie from filling the Family calendar. */
export const MAX_ADDS_PER_HOUR = 30;
const ADD_WINDOW_MS = 3_600_000;

type Claim = { state: 'claimed' } | { state: 'done'; eventId: string } | { state: 'busy' } | { state: 'limited' };

const addsSince = (now: number): string => new Date(now - ADD_WINDOW_MS).toISOString();

/**
 * Tries to own the key for `deviceId`. `fridge_adds.event_id` is '' while the owner is at work and
 * holds the Google event id once it has finished. A new key is taken only while the device has
 * fewer than `MAX_ADDS_PER_HOUR` claims in the last hour (counted in the same statement, so
 * simultaneous requests cannot all slip under); a repeat of a key already there is never limited.
 */
async function claimAdd(db: D1Database, key: string, deviceId: string, now: number): Promise<Claim> {
  const nowIso = new Date(now).toISOString();
  // Twice: the owner may free the key between our insert failing and our read of it.
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await db
      .prepare(
        `INSERT INTO fridge_adds (idempotency_key, event_id, created_at, device_id)
         SELECT ?, '', ?, ? WHERE (SELECT COUNT(*) FROM fridge_adds WHERE device_id = ? AND created_at >= ?) < ?
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING idempotency_key`,
      )
      .bind(key, nowIso, deviceId, deviceId, addsSince(now), MAX_ADDS_PER_HOUR)
      .first();
    if (inserted) return { state: 'claimed' };

    const existing = await db
      .prepare('SELECT event_id, created_at FROM fridge_adds WHERE idempotency_key = ?')
      .bind(key)
      .first<{ event_id: string; created_at: string }>();
    if (!existing) {
      // No row to blame the refusal on: either the device is at its limit, or the owner freed the key just now.
      const used = await db
        .prepare('SELECT COUNT(*) AS n FROM fridge_adds WHERE device_id = ? AND created_at >= ?')
        .bind(deviceId, addsSince(now))
        .first<{ n: number }>();
      if ((used?.n ?? 0) >= MAX_ADDS_PER_HOUR) return { state: 'limited' };
      continue;
    }
    if (existing.event_id !== '') return { state: 'done', eventId: existing.event_id };
    if (existing.created_at >= new Date(now - CLAIM_STALE_MS).toISOString()) return { state: 'busy' };

    // Left by a request that died. Of several that find it, only one gets to change its time.
    const taken = await db
      .prepare(
        `UPDATE fridge_adds SET created_at = ?, device_id = ? WHERE idempotency_key = ? AND event_id = '' AND created_at = ?
         RETURNING idempotency_key`,
      )
      .bind(nowIso, deviceId, key, existing.created_at)
      .first();
    return taken ? { state: 'claimed' } : { state: 'busy' };
  }
  return { state: 'busy' };
}

/** Frees an unfinished claim. A finished one (with an event id) is never touched. */
const releaseAdd = (db: D1Database, key: string) =>
  db.prepare("DELETE FROM fridge_adds WHERE idempotency_key = ? AND event_id = ''").bind(key).run();

// Only inserts. A row that is already there is the event sync has confirmed (or an earlier try of
// ours): sync owns it from then on, so it is left alone.
const INSERT_PENDING_EVENT = `
  INSERT INTO events (calendar_id, event_id, start, end, all_day, title, location, busy, people, pending, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  ON CONFLICT (calendar_id, event_id) DO NOTHING`;

/**
 * Closes the claim with the event id and shows the event on the fridge at once as pending (sync
 * confirms it). One batch, so the two land together or not at all.
 */
function recordAdd(db: D1Database, key: string, eventId: string, now: number, row: EventRow | null) {
  const nowIso = new Date(now).toISOString();
  return db.batch([
    db
      .prepare(
        `INSERT INTO fridge_adds (idempotency_key, event_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT (idempotency_key) DO UPDATE SET event_id = excluded.event_id`,
      )
      .bind(key, eventId, nowIso),
    ...(row
      ? [
          db.prepare(INSERT_PENDING_EVENT).bind(
            row.calendarId, row.eventId, row.start, row.end, row.allDay, row.title, row.location,
            row.busy, JSON.stringify(row.people), row.updatedAt,
          ),
        ]
      : []),
  ]);
}

/** What the frame is told when a role has no single calendar to write to. It names the role, never a calendar. */
function calendarProblem({ role, reason }: NoWritableCalendarError): string {
  const name = role === 'events' ? 'Family' : role;
  return reason === 'none' ? `No writable ${name} calendar is configured` : `More than one writable ${name} calendar is configured`;
}

/** The status Google answered with, or null if it never did (no token, no connection, a timeout). */
const googleStatus = (err: unknown): number | null => (err instanceof GoogleApiError ? err.status : null);

export function displayEventsRoutes(deps: FridgeAddDeps): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * Body: `{ idempotencyKey, title, date, allDay, startTime?, durationMin?, people }` (see
   * parseFridgeAdd). 201 `{ eventId }` for a new event; 200 `{ eventId }` for a key already
   * done; 409 `{ error: 'in progress' }` for a key another request is working on; 429
   * `{ error }` once the frame has added 30 events in the last hour; 400
   * `{ error }` for a bad body (or one not sent as application/json); 502 `{ error, status }` when Google fails.
   *
   * Outside Filming mode the event goes to the Family calendar. In it, to the filming calendar,
   * so what is added shows on camera, and never to the Family one.
   */
  routes.post('/events', async (c) => {
    const db = c.env.DB;
    const now = Date.now();

    const [settings, people] = await Promise.all([getSettings(db), listPeople(db)]);
    const parsed = parseFridgeAdd(await readJson(c), {
      now, tz: settings.timezone, personIds: new Set(people.map((person) => person.id)),
    });
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const { add } = parsed;

    const claim = await claimAdd(db, add.idempotencyKey, c.var.deviceId, now);
    if (claim.state === 'limited') return c.json({ error: 'too many events added; try again later' }, 429);
    if (claim.state === 'done') return c.json({ eventId: claim.eventId }, 200);
    if (claim.state === 'busy') return c.json({ error: 'in progress' }, 409);

    let recorded = false;
    try {
      const role = isFilming(settings, now) ? 'filming' : 'events';
      let calendar: CalendarRow;
      try {
        calendar = await writableCalendar(db, role);
      } catch (err) {
        if (!(err instanceof NoWritableCalendarError)) throw err;
        if (err.reason === 'none' && role === 'filming') {
          return c.json({ error: 'The filming calendar is not writable' }, 409);
        }
        return c.json({ error: calendarProblem(err) }, 500);
      }

      const eventId = await googleEventId(add.idempotencyKey);
      const event = googleEvent(add, eventId, settings.timezone);
      try {
        await insertEvent(await deps.token(c.env), calendar.source, event, deps.fetchImpl);
      } catch (err) {
        // 409: Google has this id already, so an earlier try of this add made the event and then
        // died before it was recorded. That is the result wanted, so carry on and record it.
        if (!(err instanceof GoogleApiError && err.status === 409)) {
          // Name and status only: the message can carry the calendar id or the event's text.
          console.error('Fridge add failed:', err instanceof Error ? err.name : 'unknown error', googleStatus(err));
          return c.json({ error: 'Could not add the event to Google Calendar', status: googleStatus(err) }, 502);
        }
      }

      const nowIso = new Date(now).toISOString();
      await recordAdd(db, add.idempotencyKey, eventId, now, normalizeEvent({ ...event, status: 'confirmed' }, calendar, nowIso));
      recorded = true;
      return c.json({ eventId }, 201);
    } finally {
      // Whatever went wrong, free the key so the retry is not turned away. If this fails too, the
      // claim goes stale and the next request takes it over.
      if (!recorded) await releaseAdd(db, add.idempotencyKey).catch(() => undefined);
    }
  });

  return routes;
}
