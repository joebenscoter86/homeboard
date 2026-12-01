// Typed access to the people, calendars and notes tables. Inputs and results use the camelCase row
// types from ./rows. Ids and timestamps come from the caller, so these functions stay deterministic
// and the HTTP layer decides how ids are made. A column left out of an input takes the schema's
// default (see migrations/0001_init.sql).
import { DONE_VISIBLE_MS, VISIBLE_SQL, isNoteVisible, visibleBinds } from '../notes/visibility';
import { fromDb, type CalendarRow, type NoteRow, type PersonRow } from './rows';

const snake = (field: string): string => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

async function selectOne<T extends object>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  const raw = await db.prepare(sql).bind(...params).first<Record<string, unknown>>();
  return raw ? fromDb<T>(raw) : null;
}

async function selectAll<T extends object>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await db.prepare(sql).bind(...params).all<Record<string, unknown>>();
  return results.map((raw) => fromDb<T>(raw));
}

// `table` and the field lists below are constants in this file, never request data, so building
// SQL from them is safe. Values are always bound.

/** INSERTs the given fields of `values` that are set (not undefined), so unset ones take the column default. */
function insertStmt(db: D1Database, table: string, fields: readonly string[], values: object): D1PreparedStatement {
  const given = fields.filter((field) => (values as Record<string, unknown>)[field] !== undefined);
  return db
    .prepare(`INSERT INTO ${table} (${given.map(snake).join(', ')}) VALUES (${given.map(() => '?').join(', ')})`)
    .bind(...given.map((field) => (values as Record<string, unknown>)[field]));
}

async function insertRow(db: D1Database, table: string, fields: readonly string[], values: object): Promise<void> {
  await insertStmt(db, table, fields, values).run();
}

/** UPDATEs the fields of `patch` that are set; `null` clears a nullable column. False if no row has that id. */
async function updateRow(
  db: D1Database, table: string, fields: readonly string[], id: string, patch: object,
): Promise<boolean> {
  const given = fields.filter((field) => (patch as Record<string, unknown>)[field] !== undefined);
  if (given.length === 0) return (await db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).bind(id).first()) !== null;
  const { meta } = await db
    .prepare(`UPDATE ${table} SET ${given.map((field) => `${snake(field)} = ?`).join(', ')} WHERE id = ?`)
    .bind(...given.map((field) => (patch as Record<string, unknown>)[field]), id)
    .run();
  return meta.changes > 0;
}

async function deleteRow(db: D1Database, table: string, id: string): Promise<boolean> {
  const { meta } = await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id).run();
  return meta.changes > 0;
}

// ---- people ----

const PERSON_FIELDS = ['name', 'initial', 'color', 'sort'] as const;

export type PersonInput = Pick<PersonRow, 'id' | 'name' | 'initial' | 'color'> & Partial<Pick<PersonRow, 'sort'>>;
export type PersonPatch = Partial<Omit<PersonRow, 'id'>>;

/** People in display order: `sort`, then name. */
export const listPeople = (db: D1Database): Promise<PersonRow[]> =>
  selectAll<PersonRow>(db, 'SELECT * FROM people ORDER BY sort, name, id');

export const getPerson = (db: D1Database, id: string): Promise<PersonRow | null> =>
  selectOne<PersonRow>(db, 'SELECT * FROM people WHERE id = ?', id);

export async function createPerson(db: D1Database, input: PersonInput): Promise<PersonRow> {
  await insertRow(db, 'people', ['id', ...PERSON_FIELDS], input);
  return (await getPerson(db, input.id))!;
}

/** The updated person, or null if there is no such id. */
export async function updatePerson(db: D1Database, id: string, patch: PersonPatch): Promise<PersonRow | null> {
  if (!(await updateRow(db, 'people', PERSON_FIELDS, id, patch))) return null;
  return getPerson(db, id);
}

/** Calendars that pointed at the person keep existing, with no person (`ON DELETE SET NULL`). */
export const deletePerson = (db: D1Database, id: string): Promise<boolean> => deleteRow(db, 'people', id);

// ---- calendars ----

// Includes the sync-status columns, so the sync job can record its result through updateCalendar.
const CALENDAR_FIELDS = [
  'kind', 'source', 'label', 'personId', 'role', 'writable', 'displayMode', 'lastOkAt', 'failingSince', 'lastError',
] as const;

export type CalendarInput = Pick<CalendarRow, 'id' | 'kind' | 'source' | 'label'> &
  Partial<Pick<CalendarRow, 'personId' | 'role' | 'writable' | 'displayMode'>>;
export type CalendarPatch = Partial<Omit<CalendarRow, 'id'>>;

export const listCalendars = (db: D1Database): Promise<CalendarRow[]> =>
  selectAll<CalendarRow>(db, 'SELECT * FROM calendars ORDER BY label, id');

export const getCalendar = (db: D1Database, id: string): Promise<CalendarRow | null> =>
  selectOne<CalendarRow>(db, 'SELECT * FROM calendars WHERE id = ?', id);

export async function createCalendar(db: D1Database, input: CalendarInput): Promise<CalendarRow> {
  await insertRow(db, 'calendars', ['id', ...CALENDAR_FIELDS], input);
  return (await getCalendar(db, input.id))!;
}

/** The updated calendar, or null if there is no such id. */
export async function updateCalendar(db: D1Database, id: string, patch: CalendarPatch): Promise<CalendarRow | null> {
  if (!(await updateRow(db, 'calendars', CALENDAR_FIELDS, id, patch))) return null;
  return getCalendar(db, id);
}

/** Also deletes the calendar's cached events (`ON DELETE CASCADE`). */
export const deleteCalendar = (db: D1Database, id: string): Promise<boolean> => deleteRow(db, 'calendars', id);

/**
 * `writableCalendar` found no writable Google calendar with the role, or several. `reason` says
 * which. The message names no calendar, so it is safe to log.
 */
export class NoWritableCalendarError extends Error {
  readonly role: CalendarRow['role'];
  readonly reason: 'none' | 'multiple';

  constructor(role: CalendarRow['role'], reason: 'none' | 'multiple') {
    super(
      reason === 'none'
        ? `No writable ${role} calendar is configured`
        : `More than one writable ${role} calendar is configured`,
    );
    this.name = 'NoWritableCalendarError';
    this.role = role;
    this.reason = reason;
  }
}

/** `familyCalendar` found no writable `events` calendar, or several: `writableCalendar`'s error for that role. */
export class NoFamilyCalendarError extends NoWritableCalendarError {
  constructor(reason: 'none' | 'multiple') {
    super('events', reason);
    this.name = 'NoFamilyCalendarError';
  }
}

/**
 * The calendar the app writes to for a role: the single row with `writable = 1`, `kind = 'google'`
 * (an ICS feed cannot be written to) and that `role`. Throws NoWritableCalendarError when there is
 * none or more than one.
 */
export async function writableCalendar(db: D1Database, role: CalendarRow['role']): Promise<CalendarRow> {
  // LIMIT 2 is enough to tell "one" from "several".
  const found = await selectAll<CalendarRow>(
    db, "SELECT * FROM calendars WHERE writable = 1 AND kind = 'google' AND role = ? LIMIT 2", role,
  );
  if (found.length === 1) return found[0]!;
  const reason = found.length === 0 ? 'none' : 'multiple';
  throw role === 'events' ? new NoFamilyCalendarError(reason) : new NoWritableCalendarError(role, reason);
}

/** Whether a calendar other than `exceptId` is a writable Google calendar with `role`: what `writableCalendar` looks for. */
export async function hasOtherWritableCalendar(db: D1Database, role: CalendarRow['role'], exceptId: string): Promise<boolean> {
  const found = await db
    .prepare("SELECT 1 FROM calendars WHERE writable = 1 AND kind = 'google' AND role = ? AND id != ? LIMIT 1")
    .bind(role, exceptId)
    .first();
  return found !== null;
}

/** The Family calendar, where the fridge's adds go: the writable `events` calendar. */
export const familyCalendar = (db: D1Database): Promise<CalendarRow> => writableCalendar(db, 'events');

// ---- notes ----

export type NoteInput = Pick<NoteRow, 'id' | 'text' | 'author' | 'createdAt'> & Partial<Pick<NoteRow, 'expiresAt'>>;

/** Every note, dismissed, done and expired ones included, newest first. */
export const listNotes = (db: D1Database): Promise<NoteRow[]> =>
  selectAll<NoteRow>(db, 'SELECT * FROM notes ORDER BY created_at DESC, id');

/** The most notes either page ever reads, so a flood of texts cannot make a poll heavy. */
export const MAX_VISIBLE_NOTES = 100;

/**
 * Notes showing at `nowMs` (see `isNoteVisible`): new ones, then done ones, each newest first, at
 * most `MAX_VISIBLE_NOTES`. The fridge's state and the phone page's list both read this.
 */
export async function listVisibleNotes(db: D1Database, nowMs: number): Promise<NoteRow[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM notes WHERE ${VISIBLE_SQL}
       ORDER BY (done_at IS NOT NULL), created_at DESC, id LIMIT ${MAX_VISIBLE_NOTES}`,
    )
    .bind(...visibleBinds(nowMs))
    .all<Record<string, unknown>>();
  return results.map((raw) => fromDb<NoteRow>(raw));
}

export const getNote = (db: D1Database, id: string): Promise<NoteRow | null> =>
  selectOne<NoteRow>(db, 'SELECT * FROM notes WHERE id = ?', id);

/**
 * Adds one to the notes revision, which the fridge reads every few seconds to learn that the notes
 * changed. Run it in the same `db.batch` as the write it announces.
 */
export const notesRevBump = (db: D1Database): D1PreparedStatement =>
  db.prepare("INSERT INTO revisions (name, rev) VALUES ('notes', 1) ON CONFLICT(name) DO UPDATE SET rev = rev + 1");

/** The same, but only when the statement before it in the batch changed a row. */
const notesRevBumpIfChanged = (db: D1Database): D1PreparedStatement =>
  db.prepare(
    "INSERT INTO revisions (name, rev) SELECT 'notes', 1 WHERE changes() > 0 ON CONFLICT(name) DO UPDATE SET rev = rev + 1",
  );

/** The notes revision: 0 until the first note change. One row read. */
export async function getNotesRev(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT rev FROM revisions WHERE name = 'notes'").first<{ rev: number }>();
  return row?.rev ?? 0;
}

export async function createNote(db: D1Database, input: NoteInput): Promise<NoteRow> {
  await db.batch([
    insertStmt(db, 'notes', ['id', 'text', 'author', 'createdAt', 'expiresAt'], input),
    notesRevBump(db),
  ]);
  return (await getNote(db, input.id))!;
}

/** What a done or undone call did: changed the note, found it already so, or found it not showing. */
export type NoteToggle = 'changed' | 'unchanged' | 'not-visible';

/** After a guarded update that changed nothing: is the note showing (so already in that state)? */
async function toggleMissed(db: D1Database, id: string, nowMs: number): Promise<NoteToggle> {
  const note = await getNote(db, id);
  return note && isNoteVisible(note, nowMs) ? 'unchanged' : 'not-visible';
}

/**
 * Marks a showing note done. The first call keeps its time; a later call only fills in `by` if the
 * first had none (the fridge signs no one in). A note that is not showing is left alone.
 */
export async function markNoteDone(
  db: D1Database,
  id: string,
  opts: { nowMs: number; by: string | null },
): Promise<NoteToggle> {
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE notes SET done_at = COALESCE(done_at, ?), done_by = COALESCE(done_by, ?)
         WHERE id = ? AND ${VISIBLE_SQL} AND (done_at IS NULL OR (done_by IS NULL AND ? IS NOT NULL))`,
      )
      .bind(new Date(opts.nowMs).toISOString(), opts.by, id, ...visibleBinds(opts.nowMs), opts.by),
    notesRevBumpIfChanged(db),
  ]);
  return update.meta.changes > 0 ? 'changed' : toggleMissed(db, id, opts.nowMs);
}

/**
 * Takes a showing done note back to new. If its expiry has passed it gets 24 hours from now, so the
 * note does not vanish the moment it is undone.
 */
export async function markNoteUndone(db: D1Database, id: string, nowMs: number): Promise<NoteToggle> {
  const now = new Date(nowMs).toISOString();
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE notes SET done_at = NULL, done_by = NULL,
           expires_at = CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN ? ELSE expires_at END
         WHERE id = ? AND ${VISIBLE_SQL} AND done_at IS NOT NULL`,
      )
      .bind(now, new Date(nowMs + DONE_VISIBLE_MS).toISOString(), id, ...visibleBinds(nowMs)),
    notesRevBumpIfChanged(db),
  ]);
  return update.meta.changes > 0 ? 'changed' : toggleMissed(db, id, nowMs);
}

export async function deleteNote(db: D1Database, id: string): Promise<boolean> {
  const [del] = await db.batch([db.prepare('DELETE FROM notes WHERE id = ?').bind(id), notesRevBumpIfChanged(db)]);
  return del.meta.changes > 0;
}
