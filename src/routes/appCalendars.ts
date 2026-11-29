// The calendar mapping the phone page edits (behind Access): which Google calendars and ICS feeds the
// sync reads, whose they are, and how much of each the fridge shows.
//
// A client sets only the seven fields in `parseCalendar`. The id is made here, and the sync's own
// columns (`lastOkAt`, `failingSince`, `lastError`) are never taken from a request. Two rules hold
// across calendars: only a Google calendar can be writable (an ICS feed cannot be written to), and at
// most one writable calendar has each role (`events`: the Family calendar the fridge adds to;
// `filming`: the one it adds to in Filming mode).
import { Hono } from 'hono';
import {
  createCalendar, deleteCalendar, getCalendar, getPerson, hasOtherWritableCalendar, listCalendars, updateCalendar,
} from '../db/repos';
import type { CalendarRow } from '../db/rows';
import type { AppEnv } from '../env';
import { icsSourceUrl } from '../sync/ics';
import { missingField, NOT_AN_OBJECT, readObject, trimmedText, type JsonObject } from './input';

const MAX_SOURCE_LENGTH = 500;
const MAX_LABEL_LENGTH = 40;

const KINDS: readonly CalendarRow['kind'][] = ['google', 'ics'];
const ROLES: readonly CalendarRow['role'][] = ['events', 'filming'];
const DISPLAY_MODES: readonly CalendarRow['displayMode'][] = ['full', 'busy', 'hidden'];

const UNKNOWN_PERSON = 'personId must be null or a person';

/** The columns a client may set. */
type CalendarFields = Pick<CalendarRow, 'kind' | 'source' | 'label' | 'personId' | 'role' | 'writable' | 'displayMode'>;

/** What a new calendar takes for a field the request leaves out, as the schema defaults do. */
const NEW_CALENDAR: Pick<CalendarFields, 'personId' | 'role' | 'writable' | 'displayMode'> = {
  personId: null, role: 'events', writable: 0, displayMode: 'full',
};

/** A calendar as the phone page sees it: the flag is a boolean at this edge. `source` is here because this is behind Access. */
type CalendarItem = Omit<CalendarRow, 'writable'> & { writable: boolean };

const calendarItem = ({ writable, ...rest }: CalendarRow): CalendarItem => ({ ...rest, writable: writable !== 0 });

const oneOf = <T extends string>(options: readonly T[], value: unknown): value is T => options.includes(value as T);

/**
 * The calendar fields `body` carries, checked, or the message for the first bad one. A field left
 * out is left out of the result; anything else in the body is ignored. Whether a `personId` names a
 * person is for `refusal` to say.
 */
function parseCalendar(body: JsonObject): Partial<CalendarFields> | string {
  const fields: Partial<CalendarFields> = {};
  if (body.kind !== undefined) {
    if (!oneOf(KINDS, body.kind)) return 'kind must be google or ics';
    fields.kind = body.kind;
  }
  if (body.source !== undefined) {
    const source = trimmedText(body.source, 1, MAX_SOURCE_LENGTH);
    if (source === null) return `source must be 1 to ${MAX_SOURCE_LENGTH} characters`;
    fields.source = source;
  }
  if (body.label !== undefined) {
    const label = trimmedText(body.label, 1, MAX_LABEL_LENGTH);
    if (label === null) return `label must be 1 to ${MAX_LABEL_LENGTH} characters`;
    fields.label = label;
  }
  if (body.personId !== undefined) {
    if (body.personId !== null && typeof body.personId !== 'string') return UNKNOWN_PERSON;
    fields.personId = body.personId;
  }
  if (body.role !== undefined) {
    if (!oneOf(ROLES, body.role)) return 'role must be events or filming';
    fields.role = body.role;
  }
  if (body.writable !== undefined) {
    if (typeof body.writable !== 'boolean') return 'writable must be true or false';
    fields.writable = body.writable ? 1 : 0;
  }
  if (body.displayMode !== undefined) {
    if (!oneOf(DISPLAY_MODES, body.displayMode)) return 'displayMode must be full, busy or hidden';
    fields.displayMode = body.displayMode;
  }
  return fields;
}

type Refusal = { status: 400 | 409; error: string };

const ICS_SOURCE_REFUSED = 'an ICS feed address must start with https:// (or webcal://, which is read as https://)';

/**
 * What the request changes once an ICS feed's address is made https: a feed's `source` is
 * `webcal://` turned into `https://`, and anything that is not https is refused. Checked when the
 * request makes the calendar an ICS feed or sets the address of one; a Google calendar's `source`
 * (a calendar id) is left as it is. `after` is the whole calendar as it would be saved.
 */
function withHttpsSource(after: CalendarFields, fields: Partial<CalendarFields>): Partial<CalendarFields> | string {
  if (after.kind !== 'ics' || (fields.kind === undefined && fields.source === undefined)) return fields;
  const https = icsSourceUrl(after.source);
  if (https === null) return ICS_SOURCE_REFUSED;
  return { ...fields, source: https };
}

/**
 * Why `calendar` (the whole row as it would be saved, with `id` as its id) cannot be: a 400 for an
 * unknown person or a writable ICS feed, a 409 when another calendar with its role is already
 * writable. `changed` is the part of it the request sets, so a person already on the row is not looked up again.
 */
async function refusal(
  db: D1Database, id: string, calendar: CalendarFields, changed: Partial<CalendarFields>,
): Promise<Refusal | null> {
  if (typeof changed.personId === 'string' && !(await getPerson(db, changed.personId))) {
    return { status: 400, error: UNKNOWN_PERSON };
  }
  if (calendar.writable === 0) return null;
  if (calendar.kind === 'ics') return { status: 400, error: 'an ICS feed cannot be writable' };
  if (await hasOtherWritableCalendar(db, calendar.role, id)) {
    return { status: 409, error: `another ${calendar.role} calendar is already writable` };
  }
  return null;
}

export const appCalendarsRoutes = new Hono<AppEnv>();

/** `{ calendars }` by label, with each one's sync status (`lastOkAt`, `failingSince`, `lastError`). */
appCalendarsRoutes.get('/', async (c) => c.json({ calendars: (await listCalendars(c.env.DB)).map(calendarItem) }));

/**
 * `{ kind, source, label }` and optionally `personId`, `role`, `writable`, `displayMode`; 201
 * `{ calendar }` out, with a server-made id. An ICS feed's `source` must be an https address
 * (`webcal://` is saved as `https://`). 400 for a bad field, 409 for a second writable
 * calendar of the same role.
 */
appCalendarsRoutes.post('/', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const error = missingField(body, ['kind', 'source', 'label']);
  if (error) return c.json({ error }, 400);
  const fields = parseCalendar(body);
  if (typeof fields === 'string') return c.json({ error: fields }, 400);

  // kind, source and label are all present, or missingField would have answered.
  const checked = withHttpsSource({ ...NEW_CALENDAR, ...fields } as CalendarFields, fields);
  if (typeof checked === 'string') return c.json({ error: checked }, 400);
  const calendar = { ...NEW_CALENDAR, ...checked } as CalendarFields;
  const id = crypto.randomUUID();
  const refused = await refusal(c.env.DB, id, calendar, checked);
  if (refused) return c.json({ error: refused.error }, refused.status);

  return c.json({ calendar: calendarItem(await createCalendar(c.env.DB, { id, ...calendar })) }, 201);
});

/**
 * Any of the seven fields, each checked, and none applied if one is bad. The rules (no writable ICS
 * feed, one writable calendar per role) are applied to the calendar as it would be after the change,
 * so an edit that leaves a writable calendar alone never conflicts with itself, and turning a
 * writable Google calendar into a feed needs `writable: false` in the same request.
 * 200 `{ calendar }`; 404 for an unknown id.
 */
appCalendarsRoutes.put('/:id', async (c) => {
  const body = await readObject(c);
  if (!body) return c.json({ error: NOT_AN_OBJECT }, 400);
  const fields = parseCalendar(body);
  if (typeof fields === 'string') return c.json({ error: fields }, 400);

  const id = c.req.param('id');
  const existing = await getCalendar(c.env.DB, id);
  if (!existing) return c.json({ error: 'unknown calendar' }, 404);
  const checked = withHttpsSource({ ...existing, ...fields }, fields);
  if (typeof checked === 'string') return c.json({ error: checked }, 400);
  const after: CalendarFields = { ...existing, ...checked };
  const refused = await refusal(c.env.DB, id, after, checked);
  if (refused) return c.json({ error: refused.error }, refused.status);

  const updated = await updateCalendar(c.env.DB, id, checked);
  if (!updated) return c.json({ error: 'unknown calendar' }, 404);
  return c.json({ calendar: calendarItem(updated) });
});

/** 204, and the calendar's cached events go with it. 404 for an unknown id. */
appCalendarsRoutes.delete('/:id', async (c) => {
  if (!(await deleteCalendar(c.env.DB, c.req.param('id')))) return c.json({ error: 'unknown calendar' }, 404);
  return c.body(null, 204);
});
