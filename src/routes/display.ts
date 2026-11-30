// What the fridge frame polls. Every route here is behind `deviceAuth` (see worker.ts).
import { Hono } from 'hono';
import { getNotesRev, listCalendars, listPeople } from '../db/repos';
import { fromDb, type NoteRow, type PhotoRow } from '../db/rows';
import { getSettings } from '../db/settings';
import { listEventsInRange, listPhotoCandidates } from '../display/queries';
import { buildDisplayState, isFilming, storedEventBounds } from '../display/state';
import type { AppEnv } from '../env';
import { buildPlaylist } from '../photos/playlist';
import type { PhotoRef } from '../shared/types';
import { readCachedWeather } from '../weather/openMeteo';

/** Photos sent in the state. */
const MAX_PHOTOS = 200;

export const displayRoutes = new Hono<AppEnv>();

/** Lowercase hex SHA-256 of `text`. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whether an `If-None-Match` header lists `etag` (compared weakly, as for this header) or is `*`. */
function ifNoneMatch(header: string | undefined, etag: string): boolean {
  return (header ?? '').split(',').some((tag) => {
    const candidate = tag.trim();
    return candidate === '*' || candidate.replace(/^W\//, '') === etag;
  });
}

/**
 * The playlist for the frame (see `buildPlaylist`) at `now`, from the candidates `listPhotoCandidates`
 * reads, with each photo's `source` kept for the state to apply Filming mode.
 */
async function listPhotos(
  db: D1Database,
  { now, tz, filming }: { now: number; tz: string; filming: boolean },
): Promise<(PhotoRef & { source: PhotoRow['source'] })[]> {
  const rows = await listPhotoCandidates(db, filming);
  const sources = new Map(rows.map((row) => [row.id, row.source]));
  return buildPlaylist(rows, now, MAX_PHOTOS, tz).map((ref) => ({ ...ref, source: sources.get(ref.id)! }));
}

/** Notes that have not been dismissed, newest first; the state drops the expired ones. */
async function listOpenNotes(db: D1Database): Promise<NoteRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM notes WHERE dismissed_at IS NULL ORDER BY created_at DESC, id')
    .all<Record<string, unknown>>();
  return results.map((raw) => fromDb<NoteRow>(raw));
}

/**
 * The notes revision, for the fridge's quick check: one row read, so it can ask every few seconds
 * and fetch the whole state only when the number moves.
 */
displayRoutes.get('/notes-rev', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ rev: await getNotesRev(c.env.DB) });
});

/**
 * The display state. It answers from the database alone: weather is read from its cache, which the
 * cron keeps fresh, so a slow Open-Meteo can never slow a poll. The ETag is a hash of the body
 * without `serverTime`, which changes on every poll, so an idle fridge polls for a bodiless 304.
 * `Cache-Control: no-store` means the browser never answers for the server; the page sends the
 * ETag back itself.
 */
displayRoutes.get('/state', async (c) => {
  const now = Date.now();
  const db = c.env.DB;
  const settings = await getSettings(db);
  const [people, calendars, events, notes, photos, weather] = await Promise.all([
    listPeople(db),
    listCalendars(db),
    listEventsInRange(db, storedEventBounds(now, settings.timezone)),
    listOpenNotes(db),
    listPhotos(db, { now, tz: settings.timezone, filming: isFilming(settings, now) }),
    readCachedWeather(db, settings.location, settings.timezone),
  ]);
  const state = buildDisplayState({
    now, settings, people, events, calendars, weather, notes, photos, version: c.env.APP_VERSION,
  });

  const { serverTime: _serverTime, ...stable } = state;
  const etag = `"${await sha256Hex(JSON.stringify(stable))}"`;
  c.header('ETag', etag);
  c.header('Cache-Control', 'no-store');
  if (ifNoneMatch(c.req.header('If-None-Match'), etag)) return c.body(null, 304);
  return c.json(state);
});
