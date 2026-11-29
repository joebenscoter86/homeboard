import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalendar, createPerson } from '../src/db/repos';
import { setSetting } from '../src/db/settings';
import { googleEventId } from '../src/display/fridgeAdd';
import { FetchFailure } from '../src/google/fetch';
import { createApp } from '../src/worker';
import { accessEnv, PAGE_ORIGIN } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';

const LA = 'America/Los_Angeles';
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7). Daylight time ends on 2026-11-01.
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms: number): string => new Date(ms).toISOString();

const FAMILY = { id: 'cal-family', kind: 'google', source: 'family@example.com', label: 'Family', writable: 1 } as const;
const PERSONAL = { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex' } as const;
const FILMING = {
  id: 'cal-demo', kind: 'google', source: 'demo@example.com', label: 'Filming', role: 'filming', writable: 1,
} as const;

const KEY = 'key-1';
const GOOGLE_FAILURE = 'Could not add the event to Google Calendar';

type Json = Record<string, any>;

/** A request body the frame could send; `over` replaces fields, and `undefined` leaves one out. */
const body = (over: Json = {}): Json => ({
  idempotencyKey: KEY, title: 'Soccer practice', date: '2026-10-24', allDay: false, startTime: '16:00',
  durationMin: 60, people: ['p-alex'], ...over,
});

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

const googleError = (status: number, message: string): Response =>
  json({ error: { code: status, message, errors: [{ reason: 'backendError' }] } }, status);

interface Insert {
  calendarId: string;
  method: string | undefined;
  authorization: string | undefined;
  event: Json;
}

type Respond = (insert: Insert) => Response | Promise<Response>;

/**
 * Stands in for Google's insert. It records each call, remembers what it created and, like Google,
 * answers 409 to an id that already exists on that calendar. `respond` can replace its answers.
 */
function fakeGoogle(respond?: Respond) {
  const inserts: Insert[] = [];
  const created = new Set<string>();
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const match = /\/calendars\/([^/]+)\/events$/.exec(new URL(String(input)).pathname);
    const insert: Insert = {
      calendarId: decodeURIComponent(match?.[1] ?? ''),
      method: init?.method,
      authorization: (init?.headers as Record<string, string> | undefined)?.authorization,
      event: JSON.parse(String(init?.body)) as Json,
    };
    inserts.push(insert);
    if (respond) return respond(insert);
    const id = `${insert.calendarId}/${insert.event.id}`;
    if (created.has(id)) return googleError(409, 'The requested identifier already exists.');
    created.add(id);
    return json({ ...insert.event, status: 'confirmed' });
  });
  return { inserts, created, fetchImpl: fetchImpl as unknown as typeof fetch };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface SetupOptions {
  respond?: Respond;
  googleToken?: (env: unknown) => Promise<string>;
  /** Replaces the database the worker sees; the helpers keep using the original. */
  wrapDb?: (db: D1Database) => D1Database;
}

/** A fresh database with a paired frame, two people, the Family calendar and a read-only personal one. */
async function setup(opts: SetupOptions = {}) {
  const db = makeD1();
  const env = accessEnv(opts.wrapDb ? opts.wrapDb(db) : db);
  const google = fakeGoogle(opts.respond);
  const googleToken = vi.fn(opts.googleToken ?? (async () => 'tok-test'));
  const app = createApp({ googleToken, fetchImpl: google.fetchImpl });
  const frame = await addDevice(db);
  await createPerson(db, { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946' });
  await createPerson(db, { id: 'p-sam', name: 'Sam', initial: 'S', color: '#457b9d', sort: 1 });
  await createCalendar(db, FAMILY);
  await createCalendar(db, PERSONAL);

  const post = async (payload: unknown, cookie: string | null = frame.cookie): Promise<Response> =>
    app.request(
      '/api/display/events',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN, ...(cookie ? { cookie } : {}) },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      },
      env,
    );
  return { db, env, app, frame, google, googleToken, post };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function rows(db: D1Database, sql: string, ...params: unknown[]): Promise<Json[]> {
  return (await db.prepare(sql).bind(...params).all<Json>()).results;
}
const storedEvents = (db: D1Database) => rows(db, 'SELECT * FROM events ORDER BY calendar_id, event_id');
const fridgeAdds = (db: D1Database) => rows(db, 'SELECT * FROM fridge_adds');

const seedClaim = (db: D1Database, key: string, eventId: string, createdAt: string) =>
  db.prepare('INSERT INTO fridge_adds (idempotency_key, event_id, created_at) VALUES (?, ?, ?)').bind(key, eventId, createdAt).run();

describe('POST /api/display/events', () => {
  it('creates a timed event at the right UTC instant', async () => {
    const { db, post, google, googleToken, frame } = await setup();

    // 01:30 on the day clocks go back happens twice; the first one (PDT) is the one meant.
    const res = await post(body({ date: '2026-11-01', startTime: '01:30', people: ['p-alex', 'p-sam'] }));

    const eventId = await googleEventId(KEY);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ eventId });

    expect(google.inserts).toHaveLength(1);
    const [insert] = google.inserts;
    expect(insert).toMatchObject({ calendarId: 'family@example.com', method: 'POST', authorization: 'Bearer tok-test' });
    expect(googleToken).toHaveBeenCalledTimes(1);
    expect(insert!.event).toEqual({
      id: eventId,
      summary: 'Soccer practice',
      start: { dateTime: '2026-11-01T01:30:00', timeZone: LA },
      end: { dateTime: '2026-11-01T09:30:00.000Z', timeZone: LA },
      extendedProperties: { private: { homeboardPeople: 'p-alex,p-sam', homeboardSource: 'fridge' } },
    });

    expect(await storedEvents(db)).toEqual([{
      calendar_id: 'cal-family', event_id: eventId,
      start: '2026-11-01T08:30:00.000Z', end: '2026-11-01T09:30:00.000Z', all_day: 0,
      title: 'Soccer practice', location: null, busy: 0, people: '["p-alex","p-sam"]', pending: 1,
      updated_at: iso(T0),
    }]);
    expect(await fridgeAdds(db)).toEqual([{ idempotency_key: KEY, event_id: eventId, created_at: iso(T0), device_id: frame.id }]);
  });

  it('all-day uses date and exclusive end', async () => {
    const { db, post, google } = await setup();

    const res = await post(body({ date: '2026-10-31', allDay: true, startTime: undefined, durationMin: undefined }));

    expect(res.status).toBe(201);
    const { eventId } = (await res.json()) as Json;
    expect(google.inserts[0]!.event).toEqual({
      id: eventId,
      summary: 'Soccer practice',
      start: { date: '2026-10-31' },
      end: { date: '2026-11-01' },
      extendedProperties: { private: { homeboardPeople: 'p-alex', homeboardSource: 'fridge' } },
    });
    expect(await storedEvents(db)).toMatchObject([
      { event_id: eventId, start: '2026-10-31', end: '2026-11-01', all_day: 1, pending: 1 },
    ]);
  });

  it.each([
    ['the end of a month', T0, '2026-10-31', '2026-11-01'],
    ['the end of a year', T0, '2026-12-31', '2027-01-01'],
    ['28 February in a leap year', Date.UTC(2027, 9, 22, 21, 10), '2028-02-28', '2028-02-29'],
  ])('all-day end after %s is the next day', async (_name, now, date, end) => {
    vi.setSystemTime(now); // the third date is more than a year past T0
    const { db, post } = await setup();

    expect((await post(body({ date, allDay: true }))).status).toBe(201);
    expect(await storedEvents(db)).toMatchObject([{ start: date, end }]);
  });

  it('ignores startTime and durationMin on an all-day event', async () => {
    const { post } = await setup();

    const res = await post(body({ allDay: true, startTime: '', durationMin: 45 }));

    expect(res.status).toBe(201);
  });

  it('same idempotency key inserts once', async () => {
    const { db, post, google } = await setup();

    // One after the other: the repeat is answered from fridge_adds, with no call to Google.
    const first = await post(body());
    const repeat = await post(body());
    expect(first.status).toBe(201);
    expect(repeat.status).toBe(200);
    const { eventId } = (await first.json()) as Json;
    expect(await repeat.json()).toEqual({ eventId });
    expect(google.inserts).toHaveLength(1);
    expect(await storedEvents(db)).toHaveLength(1);
    expect(await fridgeAdds(db)).toHaveLength(1);

    // Two at once: one wins the key and calls Google; the other is told it is in progress.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const concurrent = await setup({
      respond: async (insert) => {
        await gate;
        return json({ ...insert.event, status: 'confirmed' });
      },
    });
    const answered: Response[] = [];
    const sent = [concurrent.post(body()), concurrent.post(body())].map((p) => p.then((res) => (answered.push(res), res)));
    await vi.waitFor(() => expect(answered).toHaveLength(1)); // the loser answers while the winner waits at Google
    expect(answered[0]!.status).toBe(409);
    expect(await answered[0]!.json()).toEqual({ error: 'in progress' });
    expect(concurrent.google.inserts).toHaveLength(1);

    release();
    const results = await Promise.all(sent);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(concurrent.google.inserts).toHaveLength(1);
    expect(await storedEvents(concurrent.db)).toHaveLength(1);

    // A retry once the winner has finished gets the event id, still with no second insert.
    const later = await concurrent.post(body());
    expect(later.status).toBe(200);
    expect(await later.json()).toEqual({ eventId: await googleEventId(KEY) });
    expect(concurrent.google.inserts).toHaveLength(1);
  });

  it('a repeated key returns the first event even if the body differs', async () => {
    const { db, post, google } = await setup();
    const first = await post(body());

    const repeat = await post(body({ title: 'Something else', date: '2026-10-30' }));

    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual(await first.json());
    expect(google.inserts).toHaveLength(1);
    expect(await storedEvents(db)).toMatchObject([{ title: 'Soccer practice' }]);
  });

  it('different keys make different events', async () => {
    const { db, post, google } = await setup();

    expect((await post(body({ idempotencyKey: 'a' }))).status).toBe(201);
    expect((await post(body({ idempotencyKey: 'b' }))).status).toBe(201);

    expect(google.inserts).toHaveLength(2);
    expect(new Set(google.inserts.map((i) => i.event.id)).size).toBe(2);
    expect(await storedEvents(db)).toHaveLength(2);
  });

  it('an unfinished claim answers 409 in progress and calls nothing', async () => {
    const { db, post, google } = await setup();
    await seedClaim(db, KEY, '', iso(T0 - 5_000));

    const res = await post(body());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'in progress' });
    expect(google.inserts).toHaveLength(0);
    expect(await fridgeAdds(db)).toHaveLength(1);
  });

  it('takes over a claim left behind by a request that died', async () => {
    const { db, post, google, frame } = await setup();
    await seedClaim(db, KEY, '', iso(T0 - 2 * MINUTE));

    const res = await post(body());

    expect(res.status).toBe(201);
    expect(google.inserts).toHaveLength(1);
    expect(await fridgeAdds(db)).toEqual([
      { idempotency_key: KEY, event_id: await googleEventId(KEY), created_at: iso(T0), device_id: frame.id },
    ]);
  });

  it('Google answering 409 means an earlier attempt made the event, so it is a success', async () => {
    // The claim is gone but Google has the event: a request that died after Google answered.
    const { db, post, google } = await setup();
    google.created.add(`family@example.com/${await googleEventId(KEY)}`);

    const res = await post(body());

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ eventId: await googleEventId(KEY) });
    expect(google.inserts).toHaveLength(1);
    expect(await storedEvents(db)).toMatchObject([{ event_id: await googleEventId(KEY), pending: 1 }]);
    expect(await fridgeAdds(db)).toMatchObject([{ idempotency_key: KEY, event_id: await googleEventId(KEY) }]);
  });

  it('leaves a row sync already confirmed as it is', async () => {
    const { db, post } = await setup();
    const eventId = await googleEventId(KEY);
    await db
      .prepare(
        `INSERT INTO events (calendar_id, event_id, start, end, all_day, title, busy, people, pending, updated_at)
         VALUES ('cal-family', ?, '2026-10-24T23:00:00.000Z', '2026-10-25T00:00:00.000Z', 0, 'From Google', 0, '["p-alex"]', 0, ?)`,
      )
      .bind(eventId, iso(T0 - MINUTE))
      .run();

    expect((await post(body())).status).toBe(201);

    expect(await storedEvents(db)).toMatchObject([{ title: 'From Google', pending: 0, updated_at: iso(T0 - MINUTE) }]);
  });

  it('a request that dies after Google answered can be retried to success', async () => {
    // The database refuses the final write, so the worker answers 500 after the event exists in Google.
    let failBatch = true;
    const { db, post, google } = await setup({
      wrapDb: (real) => ({
        ...real,
        prepare: real.prepare.bind(real),
        batch: async (...args: Parameters<D1Database['batch']>) => {
          if (failBatch) throw new Error('D1 is down');
          return real.batch(...args);
        },
      }) as D1Database,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const failed = await post(body());
    expect(failed.status).toBe(500);
    expect(await fridgeAdds(db)).toEqual([]); // the claim is released, so a retry can go ahead
    expect(await storedEvents(db)).toEqual([]);

    failBatch = false;
    const retry = await post(body());

    expect(retry.status).toBe(201);
    expect(await retry.json()).toEqual({ eventId: await googleEventId(KEY) });
    expect(google.inserts).toHaveLength(2); // the same id twice; Google answered the second with 409
    expect(new Set(google.inserts.map((i) => i.event.id)).size).toBe(1);
    expect(google.created.size).toBe(1);
    expect(await storedEvents(db)).toHaveLength(1);
  });

  describe('when Google fails', () => {
    const logged = () => vi.spyOn(console, 'error').mockImplementation(() => {});

    it('answers 502 with the status only, frees the key, and a retry succeeds', async () => {
      let down = true;
      const { db, post, google } = await setup({
        respond: (insert) =>
          down
            ? googleError(503, 'backend trouble for Soccer practice on family@example.com')
            : json({ ...insert.event, status: 'confirmed' }),
      });
      const log = logged();

      const res = await post(body());

      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: GOOGLE_FAILURE, status: 503 });
      expect(await fridgeAdds(db)).toEqual([]);
      expect(await storedEvents(db)).toEqual([]);
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/Soccer|family@|tok-test|cal-family/);

      down = false;
      const retry = await post(body());

      expect(retry.status).toBe(201);
      expect(google.inserts).toHaveLength(2);
      expect(await storedEvents(db)).toHaveLength(1);
    });

    it('answers 502 without a status when Google cannot be reached', async () => {
      const { db, post } = await setup({
        respond: () => {
          throw new FetchFailure('timeout');
        },
      });
      logged();

      const res = await post(body());

      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: GOOGLE_FAILURE, status: null });
      expect(await fridgeAdds(db)).toEqual([]);
    });

    it('answers 502 when there is no access token, and never leaks the reason', async () => {
      const { db, post, google } = await setup({
        googleToken: async () => {
          throw new Error('-----BEGIN PRIVATE KEY----- hunter2');
        },
      });
      const log = logged();

      const res = await post(body());

      expect(res.status).toBe(502);
      expect(await res.text()).not.toMatch(/PRIVATE KEY|hunter2/);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/PRIVATE KEY|hunter2/);
      expect(google.inserts).toHaveLength(0);
      expect(await fridgeAdds(db)).toEqual([]);
    });
  });

  describe('times', () => {
    // [name, date, startTime, durationMin, UTC start, UTC end]
    it.each([
      ['crosses midnight', '2026-10-24', '23:30', 90, '2026-10-25T06:30:00.000Z', '2026-10-25T08:00:00.000Z'],
      ['spans clocks going back', '2026-11-01', '00:30', 90, '2026-11-01T07:30:00.000Z', '2026-11-01T09:00:00.000Z'],
      ['spans clocks going forward', '2027-03-14', '01:30', 60, '2027-03-14T09:30:00.000Z', '2027-03-14T10:30:00.000Z'],
      ['at midnight', '2026-10-24', '00:00', 30, '2026-10-24T07:00:00.000Z', '2026-10-24T07:30:00.000Z'],
    ])('an event that %s has the right start and end', async (_name, date, startTime, durationMin, start, end) => {
      const { db, post, google } = await setup();

      const res = await post(body({ date, startTime, durationMin }));

      expect(res.status).toBe(201);
      expect(await storedEvents(db)).toMatchObject([{ start, end }]);
      // Google gets the start as a local wall time, and the end as an instant: a local end time
      // that falls in the repeated hour would be ambiguous.
      expect(google.inserts[0]!.event.start).toEqual({ dateTime: `${date}T${startTime}:00`, timeZone: LA });
      expect(google.inserts[0]!.event.end).toEqual({ dateTime: end, timeZone: LA });
      expect(Date.parse(end) - Date.parse(start)).toBe(durationMin * MINUTE);
    });

    it('uses the time zone in the settings', async () => {
      const { db, post, google } = await setup();
      await setSetting(db, 'timezone', 'Europe/Berlin');

      expect((await post(body({ date: '2026-10-24', startTime: '16:00' }))).status).toBe(201);

      expect(google.inserts[0]!.event.start).toEqual({ dateTime: '2026-10-24T16:00:00', timeZone: 'Europe/Berlin' });
      expect(await storedEvents(db)).toMatchObject([{ start: '2026-10-24T14:00:00.000Z' }]);
    });

    it('defaults the duration to 60 minutes', async () => {
      const { db, post } = await setup();

      expect((await post(body({ durationMin: undefined }))).status).toBe(201);

      expect(await storedEvents(db)).toMatchObject([{ start: '2026-10-24T23:00:00.000Z', end: '2026-10-25T00:00:00.000Z' }]);
    });

    it.each([30, 60, 90, 120])('accepts %i minutes', async (durationMin) => {
      const { db, post } = await setup();

      expect((await post(body({ durationMin }))).status).toBe(201);

      const [row] = await storedEvents(db);
      expect(Date.parse(row!.end) - Date.parse(row!.start)).toBe(durationMin * MINUTE);
    });
  });

  describe('Filming mode', () => {
    it('adds to the writable filming calendar and never to the Family one', async () => {
      const { db, post, google } = await setup();
      await createCalendar(db, FILMING);
      await setSetting(db, 'filmingUntil', iso(T0 + 3 * HOUR));

      const res = await post(body());

      expect(res.status).toBe(201);
      expect(google.inserts.map((i) => i.calendarId)).toEqual(['demo@example.com']);
      expect(await storedEvents(db)).toMatchObject([{ calendar_id: 'cal-demo', pending: 1 }]);
    });

    it('answers 409 when there is no writable filming calendar, and does not fall back to the Family one', async () => {
      const { db, post, google } = await setup();
      await setSetting(db, 'filmingUntil', iso(T0 + 3 * HOUR));

      const none = await post(body());
      expect(none.status).toBe(409);
      expect(await none.json()).toEqual({ error: 'The filming calendar is not writable' });

      await createCalendar(db, { ...FILMING, writable: 0 });
      const readOnly = await post(body({ idempotencyKey: 'key-2' }));
      expect(readOnly.status).toBe(409);
      expect(await readOnly.json()).toEqual({ error: 'The filming calendar is not writable' });

      expect(google.inserts).toHaveLength(0);
      expect(await storedEvents(db)).toEqual([]);
      expect(await fridgeAdds(db)).toEqual([]);
    });

    it('answers 500 when two filming calendars are writable', async () => {
      const { db, post, google } = await setup();
      await createCalendar(db, FILMING);
      await createCalendar(db, { ...FILMING, id: 'cal-demo-2', source: 'demo2@example.com' });
      await setSetting(db, 'filmingUntil', iso(T0 + 3 * HOUR));

      const res = await post(body());

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'More than one writable filming calendar is configured' });
      expect(google.inserts).toHaveLength(0);
    });

    it('goes back to the Family calendar when the four hours are over', async () => {
      const { db, post, google } = await setup();
      await createCalendar(db, FILMING);
      await setSetting(db, 'filmingUntil', iso(T0 - 1));

      expect((await post(body())).status).toBe(201);

      expect(google.inserts.map((i) => i.calendarId)).toEqual(['family@example.com']);
    });
  });

  describe('validation', () => {
    const KEY_ERROR = 'idempotencyKey must be 1 to 100 characters';
    const DATE_ERROR = 'date must be a day as YYYY-MM-DD';
    const TIME_ERROR = 'startTime must be a time of day as HH:MM';
    const DURATION_ERROR = 'durationMin must be 30, 60, 90 or 120';
    const PEOPLE_ERROR = 'people must list at least one person';

    it('rejects empty and 121-char titles', async () => {
      const { db, post, google } = await setup();

      for (const title of ['', '   ', '\n\t']) {
        const res = await post(body({ title }));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'title is required' });
      }
      const long = await post(body({ title: 'x'.repeat(121) }));
      expect(long.status).toBe(400);
      expect(await long.json()).toEqual({ error: 'title must be at most 120 characters' });

      expect(google.inserts).toHaveLength(0);
      expect(await fridgeAdds(db)).toEqual([]);
    });

    it('takes 1 to 120 characters, counted after trimming', async () => {
      const { db, post } = await setup();

      expect((await post(body({ idempotencyKey: 'a', title: 'x' }))).status).toBe(201);
      expect((await post(body({ idempotencyKey: 'b', title: 'x'.repeat(120) }))).status).toBe(201);
      expect((await post(body({ idempotencyKey: 'c', title: `  ${'y'.repeat(120)}  ` }))).status).toBe(201);
      // 120 emoji are 240 UTF-16 units but 120 characters.
      expect((await post(body({ idempotencyKey: 'd', title: '🎈'.repeat(120) }))).status).toBe(201);
      expect((await post(body({ idempotencyKey: 'e', title: '🎈'.repeat(121) }))).status).toBe(400);

      const titles = (await storedEvents(db)).map((row) => row.title);
      expect(titles).toContain('y'.repeat(120)); // stored trimmed
    });

    it('rejects unknown people', async () => {
      const { db, post, google } = await setup();

      for (const people of [['p-nobody'], ['p-alex', 'p-nobody']]) {
        const res = await post(body({ people }));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'people must all be known people' });
      }
      expect(google.inserts).toHaveLength(0);
      expect(await fridgeAdds(db)).toEqual([]);
    });

    it.each([
      ['no key', { idempotencyKey: undefined }, KEY_ERROR],
      ['an empty key', { idempotencyKey: '' }, KEY_ERROR],
      ['a 101-character key', { idempotencyKey: 'k'.repeat(101) }, KEY_ERROR],
      ['a key that is not text', { idempotencyKey: 7 }, KEY_ERROR],
      ['a title that is not text', { title: 42 }, 'title must be text'],
      ['no title', { title: undefined }, 'title must be text'],
      ['no date', { date: undefined }, DATE_ERROR],
      ['a date without leading zeros', { date: '2026-10-4' }, DATE_ERROR],
      ['a date with a time', { date: '2026-10-24T16:00' }, DATE_ERROR],
      ['a date in words', { date: 'tomorrow' }, DATE_ERROR],
      ['a date that is a number', { date: 20261024 }, DATE_ERROR],
      ['a month 13', { date: '2026-13-01' }, DATE_ERROR],
      ['a day that does not exist', { date: '2026-02-30' }, DATE_ERROR],
      ['a 29 February in a common year', { date: '2027-02-29' }, DATE_ERROR],
      ['a date before today', { date: '2026-10-21' }, 'date must be today or later'],
      ['a date over a year out', { date: '2027-10-23' }, 'date must be within 365 days from today'],
      ['no allDay', { allDay: undefined }, 'allDay must be true or false'],
      ['allDay as text', { allDay: 'false' }, 'allDay must be true or false'],
      ['no start time', { startTime: undefined }, TIME_ERROR],
      ['a null start time', { startTime: null }, TIME_ERROR],
      ['an empty start time', { startTime: '' }, TIME_ERROR],
      ['hour 24', { startTime: '24:00' }, TIME_ERROR],
      ['minute 60', { startTime: '16:60' }, TIME_ERROR],
      ['an hour without a leading zero', { startTime: '7:30' }, TIME_ERROR],
      ['a start time with seconds', { startTime: '16:00:00' }, TIME_ERROR],
      ['a start time that is a number', { startTime: 1600 }, TIME_ERROR],
      ['45 minutes', { durationMin: 45 }, DURATION_ERROR],
      ['150 minutes', { durationMin: 150 }, DURATION_ERROR],
      ['0 minutes', { durationMin: 0 }, DURATION_ERROR],
      ['a duration as text', { durationMin: '60' }, DURATION_ERROR],
      ['a null duration', { durationMin: null }, DURATION_ERROR],
      ['no people', { people: undefined }, PEOPLE_ERROR],
      ['an empty people list', { people: [] }, PEOPLE_ERROR],
      ['people as text', { people: 'p-alex' }, PEOPLE_ERROR],
      ['a person that is not text', { people: [7] }, PEOPLE_ERROR],
      ['a person listed twice', { people: ['p-alex', 'p-alex'] }, 'people must not repeat a person'],
    ])('rejects %s', async (_name, over, error) => {
      const { db, post, google } = await setup();

      const res = await post(body(over));

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error });
      expect(google.inserts).toHaveLength(0);
      expect(await fridgeAdds(db)).toEqual([]);
    });

    it('takes a 100-character key', async () => {
      const { post } = await setup();

      expect((await post(body({ idempotencyKey: 'k'.repeat(100) }))).status).toBe(201);
    });

    it.each([['text', 'not json'], ['an array', '[]'], ['null', 'null'], ['a number', '7'], ['nothing', '']])(
      'rejects a body that is %s',
      async (_name, raw) => {
        const { post, google } = await setup();

        const res = await post(raw);

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'The body must be a JSON object' });
        expect(google.inserts).toHaveLength(0);
      },
    );

    it('does not repeat what the frame sent in the error', async () => {
      const { post } = await setup();

      const res = await post(body({ people: ['p-secret-id'], title: 'Hospital visit' }));

      expect(await res.text()).not.toMatch(/p-secret-id|Hospital/);
    });

    it('takes today through today + 365 days in the settings zone, not UTC', async () => {
      // 20:00 on 2026-10-22 in Los Angeles is already 2026-10-23 in UTC.
      vi.setSystemTime(Date.UTC(2026, 9, 23, 3, 0));
      const { post } = await setup();

      expect((await post(body({ idempotencyKey: 'a', date: '2026-10-22' }))).status).toBe(201);
      expect((await post(body({ idempotencyKey: 'b', date: '2026-10-21' }))).status).toBe(400);
      expect((await post(body({ idempotencyKey: 'c', date: '2027-10-22' }))).status).toBe(201);
      expect((await post(body({ idempotencyKey: 'd', date: '2027-10-23' }))).status).toBe(400);
    });
  });

  describe('which calendar it writes to', () => {
    it('500 with a clear error when no family calendar', async () => {
      const { db, post, google } = await setup();
      await db.prepare('DELETE FROM calendars WHERE id = ?').bind('cal-family').run();

      const res = await post(body());

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'No writable Family calendar is configured' });
      expect(google.inserts).toHaveLength(0);
      expect(await fridgeAdds(db)).toEqual([]); // the key is free for the retry once it is fixed
    });

    it('500 when two calendars could be the Family one', async () => {
      const { db, post, google } = await setup();
      await createCalendar(db, { ...FAMILY, id: 'cal-family-2', source: 'family2@example.com' });

      const res = await post(body());

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'More than one writable Family calendar is configured' });
      expect(google.inserts).toHaveLength(0);
    });

    it('never writes to a read-only calendar', async () => {
      const { db, post, google } = await setup();
      // The Family calendar becomes read-only; a writable ICS feed and a writable filming
      // calendar (Filming mode is off) are there too, and none of them may be used.
      await db.prepare('UPDATE calendars SET writable = 0 WHERE id = ?').bind('cal-family').run();
      await createCalendar(db, { ...FAMILY, id: 'cal-feed', kind: 'ics', source: 'https://example.com/feed.ics' });
      await createCalendar(db, FILMING);

      const res = await post(body());

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'No writable Family calendar is configured' });
      expect(google.inserts).toHaveLength(0);
      expect(await storedEvents(db)).toEqual([]);
    });

    it('writes to the Family calendar and no other when others exist', async () => {
      const { db, post, google } = await setup();
      await createCalendar(db, FILMING);

      expect((await post(body())).status).toBe(201);

      expect(google.inserts.map((i) => i.calendarId)).toEqual(['family@example.com']);
      expect(await storedEvents(db)).toMatchObject([{ calendar_id: 'cal-family' }]);
    });

    it('does not put a calendar id or the title in any error', async () => {
      const { db, post } = await setup();
      await db.prepare('DELETE FROM calendars WHERE id = ?').bind('cal-family').run();

      const res = await post(body({ title: 'Hospital visit' }));

      expect(await res.text()).not.toMatch(/family@|cal-|example\.com|Hospital/);
    });
  });

  describe('who may call it', () => {
    it('401s a request with no device cookie', async () => {
      const { post, google, googleToken } = await setup();

      const res = await post(body(), null);

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unpaired' });
      expect(google.inserts).toHaveLength(0);
      expect(googleToken).not.toHaveBeenCalled();
    });

    it('401s a revoked frame', async () => {
      const ctx: Ctx = await setup();
      await ctx.db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').bind(iso(T0), ctx.frame.id).run();

      const res = await ctx.post(body());

      expect(res.status).toBe(401);
      expect(ctx.google.inserts).toHaveLength(0);
    });
  });
});

describe('googleEventId', () => {
  it('is hb plus base32hex of the SHA-256 of the key, 42 characters', async () => {
    const digest = createHash('sha256').update('abc').digest('hex');
    // BigInt#toString(32) uses 0-9a-v, the base32hex alphabet. 200 bits are 40 characters.
    const expected = `hb${BigInt(`0x${digest.slice(0, 50)}`).toString(32).padStart(40, '0')}`;

    expect(await googleEventId('abc')).toBe(expected);
  });

  it('is deterministic, distinct per key, and within what Google accepts', async () => {
    const ids = await Promise.all(['key-1', 'key-2', 'key-1', 'ü', 'k'.repeat(100)].map(googleEventId));

    expect(ids[0]).toBe(ids[2]);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toMatch(/^[a-v0-9]{5,1024}$/);
  });
});
