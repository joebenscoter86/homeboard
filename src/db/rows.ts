// One row type per table in migrations/0001_init.sql (except `settings`, which settings.ts owns),
// with columns in camelCase. Flag columns (allDay, busy, pending, writable, hidden) are `number`,
// 0 or 1, exactly as SQLite stores and returns them and as the SQL elsewhere compares them
// (`writable = 1`). Convert to boolean only at the edge, such as the display state or an API body.
// Timestamps are ISO 8601 text. Raw rows come back from D1 with snake_case keys; read them with
// `fromDb` (or `eventFromDb` for events).

export type { Settings } from './settings';

export interface PersonRow {
  id: string;
  name: string;
  initial: string;
  color: string;
  sort: number;
}

export interface CalendarRow {
  id: string;
  kind: 'google' | 'ics';
  source: string;
  label: string;
  personId: string | null;
  role: 'events' | 'filming';
  writable: number;
  displayMode: 'full' | 'busy' | 'hidden';
  lastOkAt: string | null;
  failingSince: string | null;
  lastError: string | null;
}

export interface EventRow {
  calendarId: string;
  eventId: string;
  start: string;
  end: string;
  allDay: number;
  title: string | null;
  location: string | null;
  busy: number;
  /** Person ids. Stored as JSON text in `events.people`: write it with `JSON.stringify`. */
  people: string[];
  pending: number;
  updatedAt: string;
}

export interface SyncRunRow {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  ok: number | null;
  failedCalendars: number | null;
  error: string | null;
}

export interface DeviceRow {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string | null;
  appVersion: string | null;
  kioskVersion: string | null;
  revokedAt: string | null;
}

export interface PairingRow {
  pairId: string;
  code: string;
  createdAt: string;
  expiresAt: string;
  deviceId: string | null;
  token: string | null;
  /** Where the start came from (migrations/0006): a country code and a network name, when Cloudflare gave them. */
  country: string | null;
  network: string | null;
}

export interface HeartbeatRow {
  deviceId: string;
  at: string;
  uptimeS: number | null;
  socTempC: number | null;
  freeMemMb: number | null;
  darkStrategy: string | null;
  pir: string | null;
  appVersion: string | null;
}

export interface PhotoRow {
  id: string;
  r2Key: string;
  source: 'upload' | 'email' | 'demo';
  sender: string | null;
  width: number;
  height: number;
  bytes: number;
  addedAt: string;
  hidden: number;
}

export interface PhotoIngestLogRow {
  id: number;
  at: string;
  source: string;
  sender: string | null;
  outcome: string;
  detail: string | null;
}

export interface NoteRow {
  id: string;
  text: string;
  author: string;
  createdAt: string;
  expiresAt: string | null;
  dismissedAt: string | null;
  doneAt: string | null;
  doneBy: string | null;
}

export interface FridgeAddRow {
  idempotencyKey: string;
  eventId: string;
  createdAt: string;
}

export interface AlertRow {
  kind: string;
  subject: string;
  openedAt: string;
  notifiedAt: string | null;
  resolvedAt: string | null;
}

export interface CacheRow {
  key: string;
  value: string;
  expiresAt: string;
}

const camel = (column: string): string => column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/**
 * A raw D1 row with its snake_case column names turned into camelCase. The cast trusts the SELECT
 * to return the columns of `T`'s table; that holds for `SELECT *`. Use `eventFromDb` for events,
 * whose `people` column needs parsing.
 */
export function fromDb<T extends object>(raw: Record<string, unknown>): T {
  const row: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(raw)) row[camel(column)] = value;
  return row as T;
}

/** A raw `events` row as an `EventRow`, with the `people` JSON parsed. */
export function eventFromDb(raw: Record<string, unknown>): EventRow {
  const { people, ...rest } = fromDb<Omit<EventRow, 'people'> & { people: string }>(raw);
  return { ...rest, people: JSON.parse(people) as string[] };
}
