// Fridge notes (PRD F11). The phone page (behind Access) posts, lists and deletes them; the frame
// (behind deviceAuth) dismisses them. Which notes the fridge shows, Filming mode's cut included, is
// buildDisplayState's job.
import { Hono } from 'hono';
import { createNote, deleteNote, dismissNote, getNote } from '../db/repos';
import { fromDb, type NoteRow } from '../db/rows';
import type { AppEnv } from '../env';
import { NOT_AN_OBJECT, readObject, trimmedText } from './input';

const MAX_TEXT_LENGTH = 140;
const DEFAULT_LIFETIME_H = 24;
const MAX_LIFETIME_H = 168;
const HOUR_MS = 3_600_000;

/** Who the fridge names as the writer: the part of the Access email before the `@`, never the whole address. */
const authorOf = (identity: string): string => identity.split('@')[0]!;

// ---- the phone page: mounted at /api/app/notes, behind Access ----

export const appNotesRoutes = new Hono<AppEnv>();

/** `{ notes }` still on the fridge (not dismissed, not expired), newest first. */
appNotesRoutes.get('/', async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT * FROM notes WHERE dismissed_at IS NULL AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC, id')
    .bind(new Date().toISOString())
    .all<Record<string, unknown>>();
  return c.json({ notes: results.map((raw) => fromDb<NoteRow>(raw)) });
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

// ---- the frame: mounted at /api/display, behind deviceAuth ----

export const displayNotesRoutes = new Hono<AppEnv>();

/** The fridge's "dismiss": 204. Dismissing a note again keeps the first time. 404 for an unknown id. */
displayNotesRoutes.post('/notes/:id/dismiss', async (c) => {
  const id = c.req.param('id');
  const note = await getNote(c.env.DB, id);
  if (!note) return c.json({ error: 'unknown note' }, 404);
  if (note.dismissedAt === null) await dismissNote(c.env.DB, id, new Date().toISOString());
  return c.body(null, 204);
});
