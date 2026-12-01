// Fridge notes (PRD F11). The phone page (behind Access) posts, lists and deletes them; the phone
// page and the frame (behind deviceAuth) both mark them done and undone. Only the phone deletes.
// Which notes the fridge shows, Filming mode's cut included, is buildDisplayState's job.
import { Hono, type Context } from 'hono';
import { createNote, deleteNote, listVisibleNotes, markNoteDone, markNoteUndone, type NoteToggle } from '../db/repos';
import type { AppEnv } from '../env';
import { NOT_AN_OBJECT, readObject, trimmedText } from './input';

const MAX_TEXT_LENGTH = 140;
const DEFAULT_LIFETIME_H = 24;
const MAX_LIFETIME_H = 168;
const HOUR_MS = 3_600_000;

/** 204 for a done or undone that worked or changed nothing; 404 when the note is not on the fridge. */
const answer = (c: Context<AppEnv>, result: NoteToggle) =>
  result === 'not-visible' ? c.json({ error: 'unknown note' }, 404) : c.body(null, 204);

/** Who the fridge names as the writer: the part of the Access email before the `@`, never the whole address. */
const authorOf = (identity: string): string => identity.split('@')[0]!;

// ---- the phone page: mounted at /api/app/notes, behind Access ----

export const appNotesRoutes = new Hono<AppEnv>();

/** `{ notes }` still on the fridge, newest first: open ones, then done ones, which stay for 24 hours. */
appNotesRoutes.get('/', async (c) => {
  return c.json({ notes: await listVisibleNotes(c.env.DB, Date.now()) });
});

/**
 * `{ text, expiresInH? }` in: the text trimmed to 1 to 140 characters, and a lifetime of 1 to 168
 * whole hours (24 if left out). 201 `{ note }` out, written by the Access email's local part.
 */
appNotesRoutes.post('/', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const text = trimmedText(body.text, 1, MAX_TEXT_LENGTH);
  if (text === null) return c.json({ error: `text must be 1 to ${MAX_TEXT_LENGTH} characters` }, 400);
  const hours = body.expiresInH === undefined ? DEFAULT_LIFETIME_H : body.expiresInH;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > MAX_LIFETIME_H) {
    return c.json({ error: `expiresInH must be a whole number of hours from 1 to ${MAX_LIFETIME_H}` }, 400);
  }

  const now = Date.now();
  const note = await createNote(c.env.DB, {
    id: crypto.randomUUID(),
    text,
    author: authorOf(c.var.identity),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + hours * HOUR_MS).toISOString(),
  });
  return c.json({ note }, 201);
});

/** 204, whether the note is still showing or not. 404 for an unknown id. */
appNotesRoutes.delete('/:id', async (c) => {
  if (!(await deleteNote(c.env.DB, c.req.param('id')))) return c.json({ error: 'unknown note' }, 404);
  return c.body(null, 204);
});

/** 204, and again keeps the first time; `doneBy` is the Access email's local part. 404 if it is not showing. */
appNotesRoutes.post('/:id/done', async (c) =>
  answer(c, await markNoteDone(c.env.DB, c.req.param('id'), { nowMs: Date.now(), by: authorOf(c.var.identity) })));

/** 204 and the note is open again, even a done one past its expiry. 404 if it is not showing. */
appNotesRoutes.post('/:id/undone', async (c) => answer(c, await markNoteUndone(c.env.DB, c.req.param('id'), Date.now())));

// ---- the frame: mounted at /api/display, behind deviceAuth ----

export const displayNotesRoutes = new Hono<AppEnv>();

/** The fridge marks a note done, with no name: 204, and again keeps the first time. 404 if it is not showing. */
const fridgeDone = async (c: Context<AppEnv>) =>
  answer(c, await markNoteDone(c.env.DB, c.req.param('id') ?? '', { nowMs: Date.now(), by: null }));
displayNotesRoutes.post('/notes/:id/done', fridgeDone);
/** The old name for `/done`, for a frame page that has not reloaded yet. */
displayNotesRoutes.post('/notes/:id/dismiss', fridgeDone);

/** 204 and the note is open again. 404 if it is not showing. */
displayNotesRoutes.post('/notes/:id/undone', async (c) => answer(c, await markNoteUndone(c.env.DB, c.req.param('id'), Date.now())));
