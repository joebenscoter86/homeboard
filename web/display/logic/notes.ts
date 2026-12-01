// The fridge notes in the order the views show them, and with the taps the Worker has not confirmed
// yet laid over them.
import type { Note } from '@shared/types';

const createdMs = (note: Note): number => Date.parse(note.createdAt) || 0;

const NONE: ReadonlyMap<string, boolean> = new Map();

/**
 * New notes first, then done ones, each newest first: the newest is the one most likely to have just
 * been texted, and a note still to do matters more than one checked off. Stable, so notes stuck up
 * at the same time keep the server's order. A note in `sortAs` is placed as if its done-ness were
 * the one given there (Home keeps a note it has just ticked where it was).
 */
export function forFridge(notes: Note[], sortAs: ReadonlyMap<string, boolean> = NONE): Note[] {
  const done = (note: Note): number => Number(sortAs.get(note.id) ?? note.doneAt !== null);
  return [...notes].sort((x, y) => done(x) - done(y) || createdMs(y) - createdMs(x));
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
