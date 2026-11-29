// The people the phone page edits (behind Access): the names, initials and colors that mark whose
// event is whose on the fridge.
import { Hono } from 'hono';
import { createPerson, deletePerson, listPeople, updatePerson, type PersonInput, type PersonPatch } from '../db/repos';
import type { AppEnv } from '../env';
import { missingField, NOT_AN_OBJECT, readObject, trimmedText, type JsonObject } from './input';

const MAX_NAME_LENGTH = 40;
const MAX_INITIAL_LENGTH = 2;
/** `#rrggbb` only: no short form, and no alpha digits (the frame's WebView does not take 8-digit hex). */
const COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The people fields `body` carries, checked, or the message for the first bad one. A field left out
 * is left out of the result; anything else in the body (an `id`, say) is ignored.
 */
function parsePerson(body: JsonObject): PersonPatch | string {
  const patch: PersonPatch = {};
  if (body.name !== undefined) {
    const name = trimmedText(body.name, 1, MAX_NAME_LENGTH);
    if (name === null) return `name must be 1 to ${MAX_NAME_LENGTH} characters`;
    patch.name = name;
  }
  if (body.initial !== undefined) {
    const initial = trimmedText(body.initial, 1, MAX_INITIAL_LENGTH);
    if (initial === null) return 'initial must be 1 or 2 characters';
    patch.initial = initial;
  }
  if (body.color !== undefined) {
    if (typeof body.color !== 'string' || !COLOR.test(body.color)) return 'color must be a 6-digit hex color such as #e8590c';
    patch.color = body.color;
  }
  if (body.sort !== undefined) {
    if (typeof body.sort !== 'number' || !Number.isSafeInteger(body.sort)) return 'sort must be a whole number';
    patch.sort = body.sort;
  }
  return patch;
}

export const appPeopleRoutes = new Hono<AppEnv>();

/** `{ people }` in display order: `sort`, then name. */
appPeopleRoutes.get('/', async (c) => c.json({ people: await listPeople(c.env.DB) }));

/** `{ name, initial, color, sort? }` in; 201 `{ person }` out, with a server-made id. */
appPeopleRoutes.post('/', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const error = missingField(body, ['name', 'initial', 'color']);
  if (error) return c.json({ error }, 400);
  const fields = parsePerson(body);
  if (typeof fields === 'string') return c.json({ error: fields }, 400);

  // name, initial and color are all present, or missingField would have answered.
  const person = await createPerson(c.env.DB, { id: crypto.randomUUID(), ...fields } as PersonInput);
  return c.json({ person }, 201);
});

/** Any of the fields, each checked, and none applied if one is bad. 200 `{ person }`; 404 for an unknown id. */
appPeopleRoutes.put('/:id', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const patch = parsePerson(body);
  if (typeof patch === 'string') return c.json({ error: patch }, 400);

  const person = await updatePerson(c.env.DB, c.req.param('id'), patch);
  if (!person) return c.json({ error: 'unknown person' }, 404);
  return c.json({ person });
});

/** 204. The person's calendars stay, with no person. 404 for an unknown id. */
appPeopleRoutes.delete('/:id', async (c) => {
  if (!(await deletePerson(c.env.DB, c.req.param('id')))) return c.json({ error: 'unknown person' }, 404);
  return c.body(null, 204);
});
