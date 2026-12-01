// Which notes the fridge and the phone page show. One rule, in two forms that must agree: the
// function for rows already read, and the SQL for the queries and guarded updates.
import type { NoteRow } from '../db/rows';

/** How long a done note stays up, struck through, before it leaves. */
export const DONE_VISIBLE_MS = 24 * 3_600_000;

/**
 * Whether a note shows at `nowMs`: never when dismissed (a legacy state); a new note until it
 * expires; a done note for 24 hours after it was done, whatever its expiry says.
 */
export function isNoteVisible(note: Pick<NoteRow, 'dismissedAt' | 'doneAt' | 'expiresAt'>, nowMs: number): boolean {
  if (note.dismissedAt !== null) return false;
  if (note.doneAt !== null) return Date.parse(note.doneAt) > nowMs - DONE_VISIBLE_MS;
  return note.expiresAt === null || Date.parse(note.expiresAt) > nowMs;
}

/** The same rule as a `WHERE` fragment. Bind `visibleBinds(nowMs)`: now, then now less 24 hours. */
export const VISIBLE_SQL =
  '(dismissed_at IS NULL AND ((done_at IS NULL AND (expires_at IS NULL OR expires_at > ?)) OR (done_at IS NOT NULL AND done_at > ?)))';

export const visibleBinds = (nowMs: number): [string, string] => [
  new Date(nowMs).toISOString(),
  new Date(nowMs - DONE_VISIBLE_MS).toISOString(),
];
