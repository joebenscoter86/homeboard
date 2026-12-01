// The fridge notes in the order the views show them, and with the taps the Worker has not confirmed
// yet laid over them.
import type { Note } from '@shared/types';

const createdMs = (note: Note): number => Date.parse(note.createdAt) || 0;

/**
 * New notes first, then done ones, each newest first: the newest is the one most likely to have just
 * been texted, and a note still to do matters more than one checked off. Stable, so notes stuck up
 * at the same time keep the server's order.
 */
export function forFridge(notes: Note[]): Note[] {
  return [...notes].sort((x, y) =>
    Number(x.doneAt !== null) - Number(y.doneAt !== null) || createdMs(y) - createdMs(x));
}

/**
 * The notes with each pending tap applied: `true` marks a note done (keeping the time it was done,
 * if it was already), `false` marks it not done. Notes without a tap are returned as they are.
 */
export function withOverrides(notes: Note[], overrides: ReadonlyMap<string, boolean>, nowIso: string): Note[] {
  if (overrides.size === 0) return notes;
  return notes.map((note) => {
    const done = overrides.get(note.id);
    if (done === undefined) return note;
    return done ? { ...note, doneAt: note.doneAt ?? nowIso } : { ...note, doneAt: null, doneBy: null };
  });
}
