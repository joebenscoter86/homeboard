import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalendar, createPerson } from '../src/db/repos';
import { fromDb, type CalendarRow, type NoteRow } from '../src/db/rows';
import { getSettings, setSetting } from '../src/db/settings';
import { ingestEmail } from '../src/email/ingest';
import type { DisplayState } from '../src/shared/types';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';
import { makeR2 } from './helpers/r2';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2026-10-22 14:10 in Los Angeles (PDT).
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const iso = (ms: number): string => new Date(ms).toISOString();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let access: TestAccess;
beforeAll(async () => {
  access = await makeAccess();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

/** A response body read as JSON. Tests name the fields they look at, so this is typed loosely. */
const json = async (res: Response): Promise<any> => res.json();

/** A fresh database, a paired frame, and the app wired to them. */
async function setup() {
  const db = makeD1();
  const env = accessEnv(db, { PHOTOS: makeR2().bucket, APP_VERSION: '9.9.9-test' });
  const app = createApp({ accessKey: access.getKey });
  const frame = await addDevice(db);

  /** A request from the phone, behind Access. A string `body` is sent as it is, so a test can send bad JSON. */
  const send = async (method: string, path: string, body?: unknown, email?: string): Promise<Response> =>
    app.request(
      path,
      {
        method,
        headers: { ...(await access.headers(email)), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    );
  const get = (path: string) => send('GET', path);
  const post = (path: string, body?: unknown, email?: string) => send('POST', path, body, email);
  const put = (path: string, body?: unknown) => send('PUT', path, body);
  const del = (path: string) => send('DELETE', path);
  /** A request from the frame, behind its device cookie. */
  const asFrame = (method: string, path: string, cookie: string | null = frame.cookie) =>
    app.request(path, { method, headers: { Origin: PAGE_ORIGIN, ...(cookie ? { cookie } : {}) } }, env);
  const state = async (): Promise<DisplayState> => json(await asFrame('GET', '/api/display/state'));

  return { db, env, app, frame, get, post, put, del, send, asFrame, state };
}

// ---- people ----

describe('/api/app/people', () => {
  it('people CRUD', async () => {
    const { db, get, post, put, del } = await setup();

    expect(await json(await get('/api/app/people'))).toEqual({ people: [] });

    const alexRes = await post('/api/app/people', { name: 'Alex', initial: 'A', color: '#e8590c' });
    expect(alexRes.status).toBe(201);
    const alex = (await json(alexRes)).person;
    expect(alex).toEqual({ id: expect.stringMatching(UUID), name: 'Alex', initial: 'A', color: '#e8590c', sort: 0 });
    const sam = (await json(await post('/api/app/people', { name: ' Sam ', initial: 'SJ', color: '#1971C2', sort: -1 }))).person;
    expect(sam).toEqual({ id: expect.stringMatching(UUID), name: 'Sam', initial: 'SJ', color: '#1971C2', sort: -1 });
    expect(sam.id).not.toBe(alex.id);

    // In display order: sort, then name.
    expect((await json(await get('/api/app/people'))).people).toEqual([sam, alex]);

    // A partial update changes only the fields sent.
    const renamed = await put(`/api/app/people/${alex.id}`, { name: 'Alexa', sort: 5 });
    expect(renamed.status).toBe(200);
    expect((await json(renamed)).person).toEqual({ ...alex, name: 'Alexa', sort: 5 });
    expect((await json(await put(`/api/app/people/${alex.id}`, {}))).person).toEqual({ ...alex, name: 'Alexa', sort: 5 });
    expect((await json(await put(`/api/app/people/${alex.id}`, { initial: 'L', color: '#2f9e44' }))).person).toEqual({
      ...alex, name: 'Alexa', sort: 5, initial: 'L', color: '#2f9e44',
    });

    const gone = await del(`/api/app/people/${alex.id}`);
    expect(gone.status).toBe(204);
    expect(await gone.text()).toBe('');
    expect((await json(await get('/api/app/people'))).people).toEqual([sam]);
    expect((await del(`/api/app/people/${alex.id}`)).status).toBe(404);
    expect((await put(`/api/app/people/${alex.id}`, { name: 'Back' })).status).toBe(404);
    expect((await put('/api/app/people/nobody', { name: 'Back' })).status).toBe(404);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM people').first<{ n: number }>())!.n).toBe(1);
  });

  it('bad color rejected', async () => {
    const { db, post, put } = await setup();
    const person = { name: 'Alex', initial: 'A', color: '#e8590c' };
    const saved = (await json(await post('/api/app/people', person))).person;

    const bad = ['#fff', '#FFF', 'e8590c', 'red', '#e8590', '#e8590c0', '#e8590cff', '#e8590g', '#e8 590c', ' #e8590c', '', null, 12, ['#e8590c']];
    for (const color of bad) {
      const created = await post('/api/app/people', { ...person, color });
      expect(created.status, JSON.stringify(color)).toBe(400);
      expect(await json(created)).toEqual({ error: 'color must be a 6-digit hex color such as #e8590c' });
      expect((await put(`/api/app/people/${saved.id}`, { color })).status, JSON.stringify(color)).toBe(400);
    }

    // Nothing was added, and the person is as it was.
    expect((await db.prepare('SELECT color FROM people').all<{ color: string }>()).results).toEqual([{ color: '#e8590c' }]);
  });

  it('refuses bad names, initials, sorts and bodies, and a PUT applies none of its fields', async () => {
    const { db, get, post, put } = await setup();
    const person = { name: 'Alex', initial: 'A', color: '#e8590c' };
    const saved = (await json(await post('/api/app/people', person))).person;

    const bad: [string, Record<string, unknown>][] = [
      ['name must be 1 to 40 characters', { name: '' }],
      ['name must be 1 to 40 characters', { name: '   ' }],
      ['name must be 1 to 40 characters', { name: 'x'.repeat(41) }],
      ['name must be 1 to 40 characters', { name: 7 }],
      ['name must be 1 to 40 characters', { name: null }],
      ['initial must be 1 or 2 characters', { initial: '' }],
      ['initial must be 1 or 2 characters', { initial: 'ABC' }],
      ['initial must be 1 or 2 characters', { initial: 1 }],
      ['sort must be a whole number', { sort: 1.5 }],
      ['sort must be a whole number', { sort: '1' }],
      ['sort must be a whole number', { sort: null }],
    ];
    for (const [error, change] of bad) {
      const created = await post('/api/app/people', { ...person, ...change });
      expect(created.status, JSON.stringify(change)).toBe(400);
      expect(await json(created)).toEqual({ error });
      // The good fields sent with the bad one are not applied.
      const updated = await put(`/api/app/people/${saved.id}`, { color: '#2f9e44', ...change });
      expect(updated.status, JSON.stringify(change)).toBe(400);
      expect(await json(updated)).toEqual({ error });
    }
    expect((await json(await get('/api/app/people'))).people).toEqual([saved]);

    // The limits themselves are fine, and a name counts characters, not UTF-16 units.
    expect((await post('/api/app/people', { ...person, name: 'x'.repeat(40), initial: 'AB' })).status).toBe(201);
    expect((await post('/api/app/people', { ...person, name: '🐟'.repeat(40), initial: '🐟' })).status).toBe(201);
    expect((await post('/api/app/people', { ...person, name: '🐟'.repeat(41) })).status).toBe(400);

    // Required on create.
    for (const field of ['name', 'initial', 'color']) {
      const { [field]: _left, ...rest } = person as Record<string, string>;
      const res = await post('/api/app/people', rest);
      expect(res.status, field).toBe(400);
      expect(await json(res)).toEqual({ error: `${field} is required` });
    }

    // A body that is not a JSON object is a 400 that does not repeat it.
    for (const body of ['{"name":', 'not json', '[]', '"Alex"', 'null', '7']) {
      for (const res of [await post('/api/app/people', body), await put(`/api/app/people/${saved.id}`, body)]) {
        expect(res.status, body).toBe(400);
        expect(await json(res)).toEqual({ error: 'the body must be a JSON object, sent as application/json' });
      }
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM people').first<{ n: number }>())!.n).toBe(3);
  });

  it('ignores fields it does not know, so a client cannot choose the id', async () => {
    const { post, put } = await setup();

    const created = (await json(await post('/api/app/people', { id: 'mine', name: 'Alex', initial: 'A', color: '#e8590c', admin: true }))).person;
    expect(created.id).toMatch(UUID);
    expect(created).not.toHaveProperty('admin');
    const updated = (await json(await put(`/api/app/people/${created.id}`, { id: 'other', name: 'Alexa' }))).person;
    expect(updated).toEqual({ ...created, name: 'Alexa' });
  });

  it('deleting a person leaves their calendars, with no person', async () => {
    const { db, get, del } = await setup();
    await createPerson(db, { id: 'p1', name: 'Alex', initial: 'A', color: '#e8590c' });
    await createCalendar(db, { id: 'c1', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: 'p1' });

    expect((await del('/api/app/people/p1')).status).toBe(204);

    expect((await json(await get('/api/app/calendars'))).calendars[0]).toMatchObject({ id: 'c1', personId: null });
  });
});

// ---- calendars ----

/** The body of a valid Google calendar, with `over` laid on it. */
const calendar = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'google', source: 'family@example.com', label: 'Family', personId: null, role: 'events', writable: false, displayMode: 'full',
  ...over,
});

describe('/api/app/calendars', () => {
  it('lists, creates, updates and deletes calendars, with writable as a boolean', async () => {
    const { db, get, post, put, del } = await setup();
    await createPerson(db, { id: 'p1', name: 'Alex', initial: 'A', color: '#e8590c' });

    expect(await json(await get('/api/app/calendars'))).toEqual({ calendars: [] });

    const familyRes = await post('/api/app/calendars', calendar({ writable: true }));
    expect(familyRes.status).toBe(201);
    const family = (await json(familyRes)).calendar;
    expect(family).toEqual({
      id: expect.stringMatching(UUID), kind: 'google', source: 'family@example.com', label: 'Family', personId: null,
      role: 'events', writable: true, displayMode: 'full', lastOkAt: null, failingSince: null, lastError: null,
    });
    const team = (
      await json(
        await post('/api/app/calendars', calendar({ kind: 'ics', source: ' https://example.com/team.ics ', label: ' Team ', personId: 'p1', displayMode: 'busy' })),
      )
    ).calendar;
    expect(team).toMatchObject({ kind: 'ics', source: 'https://example.com/team.ics', label: 'Team', personId: 'p1', writable: false, displayMode: 'busy' });

    // By label, as the repo lists them.
    expect((await json(await get('/api/app/calendars'))).calendars).toEqual([family, team]);

    // Only what is sent changes, and the row is what the API says it is.
    const updated = await put(`/api/app/calendars/${team.id}`, { label: 'Work', displayMode: 'hidden', personId: null });
    expect(updated.status).toBe(200);
    expect((await json(updated)).calendar).toEqual({ ...team, label: 'Work', displayMode: 'hidden', personId: null });
    expect(fromDb<CalendarRow>((await db.prepare('SELECT * FROM calendars WHERE id = ?').bind(team.id).first<Record<string, unknown>>())!)).toMatchObject({
      label: 'Work', source: 'https://example.com/team.ics', writable: 0, displayMode: 'hidden',
    });
    expect((await json(await put(`/api/app/calendars/${team.id}`, {}))).calendar).toMatchObject({ label: 'Work' });

    const gone = await del(`/api/app/calendars/${team.id}`);
    expect(gone.status).toBe(204);
    expect(await gone.text()).toBe('');
    expect((await json(await get('/api/app/calendars'))).calendars).toEqual([family]);
    expect((await del(`/api/app/calendars/${team.id}`)).status).toBe(404);
    expect((await put(`/api/app/calendars/${team.id}`, { label: 'Back' })).status).toBe(404);
    expect((await put('/api/app/calendars/nothing', { label: 'Back' })).status).toBe(404);
  });

  it('a client cannot set the id or the sync status', async () => {
    const { db, post, put } = await setup();
    const ignored = { id: 'mine', lastOkAt: iso(T0), failingSince: iso(T0), lastError: 'boom' };

    const created = (await json(await post('/api/app/calendars', calendar(ignored)))).calendar;
    expect(created).toMatchObject({ lastOkAt: null, failingSince: null, lastError: null });
    expect(created.id).toMatch(UUID);

    // The sync's own result is untouched by a later edit.
    await db.prepare('UPDATE calendars SET last_ok_at = ?, failing_since = ?, last_error = ? WHERE id = ?').bind('2026-10-22T20:00:00.000Z', '2026-10-22T20:30:00.000Z', 'HTTP 503', created.id).run();
    const updated = (await json(await put(`/api/app/calendars/${created.id}`, { ...ignored, label: 'Renamed' }))).calendar;
    expect(updated).toMatchObject({ id: created.id, label: 'Renamed', lastOkAt: '2026-10-22T20:00:00.000Z', failingSince: '2026-10-22T20:30:00.000Z', lastError: 'HTTP 503' });
  });

  it('refuses a calendar with a bad field, and a PUT applies none of its fields', async () => {
    const { db, get, post, put } = await setup();
    const saved = (await json(await post('/api/app/calendars', calendar()))).calendar;

    const bad: [string, Record<string, unknown>][] = [
      ['kind must be google or ics', { kind: 'caldav' }],
      ['kind must be google or ics', { kind: null }],
      ['source must be 1 to 500 characters', { source: '' }],
      ['source must be 1 to 500 characters', { source: '   ' }],
      ['source must be 1 to 500 characters', { source: 'x'.repeat(501) }],
      ['source must be 1 to 500 characters', { source: 5 }],
      ['label must be 1 to 40 characters', { label: '' }],
      ['label must be 1 to 40 characters', { label: 'x'.repeat(41) }],
      ['personId must be null or a person', { personId: 'nobody' }],
      ['personId must be null or a person', { personId: 7 }],
      ['role must be events or filming', { role: 'other' }],
      ['writable must be true or false', { writable: 1 }],
      ['writable must be true or false', { writable: 'true' }],
      ['displayMode must be full, busy or hidden', { displayMode: 'secret' }],
    ];
    for (const [error, change] of bad) {
      const created = await post('/api/app/calendars', calendar(change));
      expect(created.status, JSON.stringify(change)).toBe(400);
      expect(await json(created)).toEqual({ error });
      const updated = await put(`/api/app/calendars/${saved.id}`, { label: 'Changed', ...change });
      expect(updated.status, JSON.stringify(change)).toBe(400);
      expect(await json(updated)).toEqual({ error });
    }
    expect((await json(await get('/api/app/calendars'))).calendars).toEqual([saved]);

    // The limits themselves are fine.
    expect((await post('/api/app/calendars', calendar({ source: 'x'.repeat(500), label: 'x'.repeat(40) }))).status).toBe(201);

    // Required on create; the rest take the schema's defaults.
    for (const field of ['kind', 'source', 'label']) {
      const { [field]: _left, ...rest } = calendar();
      const res = await post('/api/app/calendars', rest);
      expect(res.status, field).toBe(400);
      expect(await json(res)).toEqual({ error: `${field} is required` });
    }
    const minimal = await post('/api/app/calendars', { kind: 'ics', source: 'https://example.com/a.ics', label: 'Minimal' });
    expect((await json(minimal)).calendar).toMatchObject({ personId: null, role: 'events', writable: false, displayMode: 'full' });

    for (const body of ['{"kind":', 'not json', '[]', 'null']) {
      for (const res of [await post('/api/app/calendars', body), await put(`/api/app/calendars/${saved.id}`, body)]) {
        expect(res.status, body).toBe(400);
        expect(await json(res)).toEqual({ error: 'the body must be a JSON object, sent as application/json' });
      }
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM calendars').first<{ n: number }>())!.n).toBe(3);
  });

  it('accepts a person that exists', async () => {
    const { db, post, put } = await setup();
    await createPerson(db, { id: 'p1', name: 'Alex', initial: 'A', color: '#e8590c' });

    const created = (await json(await post('/api/app/calendars', calendar({ personId: 'p1' })))).calendar;
    expect(created.personId).toBe('p1');
    expect((await put(`/api/app/calendars/${created.id}`, { personId: 'p2' })).status).toBe(400);
  });

  it('writable on an ICS feed is a 400, on create and on update', async () => {
    const { db, post, put } = await setup();
    const ics = { kind: 'ics', source: 'https://example.com/team.ics' };

    const created = await post('/api/app/calendars', calendar({ ...ics, writable: true }));
    expect(created.status).toBe(400);
    expect(await json(created)).toEqual({ error: 'an ICS feed cannot be writable' });

    const google = (await json(await post('/api/app/calendars', calendar({ writable: true })))).calendar;
    const feed = (await json(await post('/api/app/calendars', calendar(ics)))).calendar;
    expect((await put(`/api/app/calendars/${feed.id}`, { writable: true })).status).toBe(400);
    // Turning a writable Google calendar into a feed needs writable off in the same request.
    expect((await put(`/api/app/calendars/${google.id}`, { kind: 'ics' })).status).toBe(400);
    expect((await put(`/api/app/calendars/${google.id}`, { kind: 'ics', writable: false, source: ics.source })).status).toBe(200);

    expect((await db.prepare('SELECT writable FROM calendars WHERE id = ?').bind(feed.id).first<{ writable: number }>())!.writable).toBe(0);
  });

  describe('ICS feed addresses must be https', () => {
    const ics = (source: unknown) => calendar({ kind: 'ics', source, label: 'Feed' });
    const REFUSED = 'an ICS feed address must start with https:// (or webcal://, which is read as https://)';

    it('saves an https address as typed (trimmed)', async () => {
      const { post } = await setup();
      const res = await post('/api/app/calendars', ics('  HTTPS://Example.com/Team.ics?token=Abc  '));
      expect(res.status).toBe(201);
      expect((await json(res)).calendar.source).toBe('HTTPS://Example.com/Team.ics?token=Abc');
    });

    it.each([
      ['webcal://example.com/team.ics', 'https://example.com/team.ics'],
      ['WEBCAL://example.com/team.ics?x=1', 'https://example.com/team.ics?x=1'],
      ['webcals://example.com/team.ics', 'https://example.com/team.ics'],
    ])('saves %s as %s', async (typed, saved) => {
      const { db, post } = await setup();
      const res = await post('/api/app/calendars', ics(typed));
      expect(res.status).toBe(201);
      expect((await json(res)).calendar.source).toBe(saved);
      expect((await db.prepare('SELECT source FROM calendars').first<{ source: string }>())!.source).toBe(saved);
    });

    it.each([
      'http://example.com/team.ics', 'ftp://example.com/team.ics', 'file:///etc/passwd', 'javascript:alert(1)',
      'data:text/calendar,BEGIN:VCALENDAR', 'example.com/team.ics', 'https://', 'https:example.com/team.ics', 'webcal:example.com', '//example.com/x.ics',
      'team@example.com',
    ])('refuses %s on create, saving nothing', async (source) => {
      const { db, post } = await setup();
      const res = await post('/api/app/calendars', ics(source));
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: REFUSED });
      expect((await db.prepare('SELECT COUNT(*) AS n FROM calendars').first<{ n: number }>())!.n).toBe(0);
    });

    it('does not apply to a Google calendar id', async () => {
      const { post } = await setup();
      expect((await post('/api/app/calendars', calendar({ source: 'family@example.com' }))).status).toBe(201);
    });

    it('applies to an update of a feed address, and to turning a Google calendar into a feed', async () => {
      const { db, post, put } = await setup();
      const feed = (await json(await post('/api/app/calendars', ics('https://example.com/a.ics')))).calendar;
      const google = (await json(await post('/api/app/calendars', calendar({ source: 'family@example.com' })))).calendar;
      const stored = (id: string) => db.prepare('SELECT kind, source FROM calendars WHERE id = ?').bind(id).first();

      const refused = await put(`/api/app/calendars/${feed.id}`, { source: 'http://example.com/a.ics' });
      expect(refused.status).toBe(400);
      expect(await json(refused)).toEqual({ error: REFUSED });
      expect(await stored(feed.id)).toEqual({ kind: 'ics', source: 'https://example.com/a.ics' });

      expect((await put(`/api/app/calendars/${feed.id}`, { source: 'webcal://example.com/b.ics' })).status).toBe(200);
      expect(await stored(feed.id)).toEqual({ kind: 'ics', source: 'https://example.com/b.ics' });

      // Its calendar id is not a feed address, so the kind cannot change without one.
      expect((await put(`/api/app/calendars/${google.id}`, { kind: 'ics' })).status).toBe(400);
      expect(await stored(google.id)).toEqual({ kind: 'google', source: 'family@example.com' });
      expect((await put(`/api/app/calendars/${google.id}`, { kind: 'ics', source: 'webcal://example.com/c.ics' })).status).toBe(200);
      expect(await stored(google.id)).toEqual({ kind: 'ics', source: 'https://example.com/c.ics' });
    });

    it('leaves a feed alone when an update does not touch its address, even one saved before this rule', async () => {
      const { db, put } = await setup();
      await createCalendar(db, { id: 'old', kind: 'ics', source: 'http://example.com/old.ics', label: 'Old' });
      const res = await put('/api/app/calendars/old', { label: 'Renamed' });
      expect(res.status).toBe(200);
      expect((await db.prepare("SELECT source FROM calendars WHERE id = 'old'").first<{ source: string }>())!.source).toBe('http://example.com/old.ics');
    });
  });

  it('second writable events calendar is 409', async () => {
    const { db, get, post, put } = await setup();

    const family = (await json(await post('/api/app/calendars', calendar({ writable: true })))).calendar;

    const second = await post('/api/app/calendars', calendar({ source: 'other@example.com', label: 'Other', writable: true }));
    expect(second.status).toBe(409);
    expect(await json(second)).toEqual({ error: 'another events calendar is already writable' });
    expect((await json(await get('/api/app/calendars'))).calendars).toEqual([family]);

    // Not writable is fine, and so is turning it on only after the first one lets go.
    const other = (await json(await post('/api/app/calendars', calendar({ source: 'other@example.com', label: 'Other' })))).calendar;
    const turnOn = await put(`/api/app/calendars/${other.id}`, { writable: true });
    expect(turnOn.status).toBe(409);
    expect((await db.prepare('SELECT writable FROM calendars WHERE id = ?').bind(other.id).first<{ writable: number }>())!.writable).toBe(0);
    expect((await put(`/api/app/calendars/${family.id}`, { writable: false })).status).toBe(200);
    expect((await put(`/api/app/calendars/${other.id}`, { writable: true })).status).toBe(200);
  });

  it('a writable calendar can be edited without conflicting with itself', async () => {
    const { post, put } = await setup();
    const family = (await json(await post('/api/app/calendars', calendar({ writable: true })))).calendar;

    const renamed = await put(`/api/app/calendars/${family.id}`, { label: 'Our family', writable: true, role: 'events' });

    expect(renamed.status).toBe(200);
    expect((await json(renamed)).calendar).toMatchObject({ label: 'Our family', writable: true });
  });

  it('allows one writable calendar per role, and a role change that would make two is a 409', async () => {
    const { post, put } = await setup();
    const family = (await json(await post('/api/app/calendars', calendar({ writable: true })))).calendar;
    const filmingBody = calendar({ source: 'filming@example.com', label: 'Filming', role: 'filming', writable: true });

    const filming = await post('/api/app/calendars', filmingBody);
    expect(filming.status).toBe(201);
    const second = await post('/api/app/calendars', { ...filmingBody, source: 'filming2@example.com', label: 'Filming 2' });
    expect(second.status).toBe(409);
    expect(await json(second)).toEqual({ error: 'another filming calendar is already writable' });

    // Moving the writable Family calendar to the filming role would make two there.
    expect((await put(`/api/app/calendars/${family.id}`, { role: 'filming' })).status).toBe(409);
    // Other changes to a read-only calendar never conflict.
    const readOnly = (await json(await post('/api/app/calendars', calendar({ source: 'kid@example.com', label: 'Kid' })))).calendar;
    expect((await put(`/api/app/calendars/${readOnly.id}`, { role: 'filming', displayMode: 'busy' })).status).toBe(200);
  });

  it('does not count a writable ICS row left from before, which the sync never writes to', async () => {
    const { db, post } = await setup();
    await createCalendar(db, { id: 'legacy', kind: 'ics', source: 'https://example.com/a.ics', label: 'Old', writable: 1 });

    expect((await post('/api/app/calendars', calendar({ writable: true }))).status).toBe(201);
  });
});

// ---- settings ----

describe('/api/app/settings', () => {
  it('settings validation passes through', async () => {
    const { db, get, put } = await setup();

    const before = await json(await get('/api/app/settings'));
    expect(before).toEqual(await getSettings(db));
    expect(before.timezone).toBe('America/Los_Angeles');

    // The value of one key, as `{ value }`, is checked by setSetting and stored.
    const idle = { homeAfterMs: 90_000, photoAfterMs: 240_000 };
    const saved = await put('/api/app/settings/idle', { value: idle });
    expect(saved.status).toBe(200);
    expect(await json(saved)).toEqual({ value: idle });
    expect((await json(await get('/api/app/settings'))).idle).toEqual(idle);
    expect((await put('/api/app/settings/timezone', { value: 'America/New_York' })).status).toBe(200);
    expect((await put('/api/app/settings/location', { value: { lat: 47.6, lon: -122.3 } })).status).toBe(200);
    expect((await getSettings(db)).location).toEqual({ lat: 47.6, lon: -122.3 });
    // Saved to 2 decimals, and the answer says what was saved.
    const precise = await put('/api/app/settings/location', { value: { lat: 47.60621, lon: -122.33207 } });
    expect(await json(precise)).toEqual({ value: { lat: 47.61, lon: -122.33 } });
    expect((await getSettings(db)).location).toEqual({ lat: 47.61, lon: -122.33 });

    // A value setSetting refuses is a 400 with its message, and nothing is stored.
    const wrongZone = await put('/api/app/settings/timezone', { value: 'Mars/Olympus' });
    expect(wrongZone.status).toBe(400);
    expect(await json(wrongZone)).toEqual({ error: 'timezone must be an IANA time zone name' });
    const partial = await put('/api/app/settings/idle', { value: { homeAfterMs: 1 } });
    expect(partial.status).toBe(400);
    expect(await json(partial)).toEqual({ error: 'idle.photoAfterMs is required' });
    expect((await put('/api/app/settings/brightness', { value: { dayFrom: '25:00' } })).status).toBe(400);
    const settings = await getSettings(db);
    expect(settings.timezone).toBe('America/New_York');
    expect(settings.idle).toEqual(idle);
  });

  it('refuses filmingUntil, which only POST /api/app/filming sets, so Filming always ends within 4 hours', async () => {
    const { db, put } = await setup();
    const until = iso(T0 + HOUR);
    await db.prepare("INSERT INTO settings (key, value) VALUES ('filmingUntil', ?)").bind(JSON.stringify(until)).run();

    // A far-future value would keep Filming on for good (and, read back as its start, hide every note).
    for (const value of ['2099-01-01T00:00:00.000Z', iso(T0 + 2 * HOUR), null, 'tomorrow']) {
      const res = await put('/api/app/settings/filmingUntil', { value });
      expect(res.status, JSON.stringify(value)).toBe(400);
      expect(await json(res)).toEqual({ error: 'filmingUntil is set by POST /api/app/filming' });
    }
    expect((await getSettings(db)).filmingUntil).toBe(until);
  });

  it('refuses an unknown key without repeating it, and a body without a value', async () => {
    const { db, put } = await setup();

    for (const key of ['nope', 'toString', '__proto__', 'x'.repeat(300)]) {
      const res = await put(`/api/app/settings/${key}`, { value: 1 });
      expect(res.status, key).toBe(400);
      expect(await json(res)).toEqual({ error: 'unknown setting' });
    }

    for (const body of [{}, { val: 1 }, [], 'null', 'not json', '{"value":']) {
      const res = await put('/api/app/settings/timezone', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(typeof (await json(res)).error).toBe('string');
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM settings').first<{ n: number }>())!.n).toBe(0);
  });

  it('trims and lowercases the photo senders, and drops blank ones', async () => {
    const { db, get, put } = await setup();

    const res = await put('/api/app/settings/photoSenders', { value: ['  Mom@Example.COM ', 'dad@example.com', '   ', ''] });

    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ value: ['mom@example.com', 'dad@example.com'] });
    expect((await getSettings(db)).photoSenders).toEqual(['mom@example.com', 'dad@example.com']);
    expect((await json(await get('/api/app/settings'))).photoSenders).toEqual(['mom@example.com', 'dad@example.com']);
    expect((await json(await put('/api/app/settings/photoSenders', { value: [] }))).value).toEqual([]);

    // What cannot be tidied is refused as it is.
    for (const value of ['mom@example.com', [1], null, [['a']]]) {
      expect((await put('/api/app/settings/photoSenders', { value })).status, JSON.stringify(value)).toBe(400);
    }
  });

  it('normalizes the texting senders and number before saving them', async () => {
    const { db, put } = await setup();

    const res = await put('/api/app/settings/smsSenders', { value: [{ phone: '(555) 010-0001', name: ' Alex ' }] });

    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ value: [{ phone: '+15550100001', name: 'Alex' }] });
    expect((await getSettings(db)).smsSenders).toEqual([{ phone: '+15550100001', name: 'Alex' }]);
    expect((await json(await put('/api/app/settings/smsNumber', { value: '555-010-0099' }))).value).toBe('+15550100099');
    expect((await getSettings(db)).smsNumber).toBe('+15550100099');
    expect((await json(await put('/api/app/settings/smsNumber', { value: null }))).value).toBeNull();

    // What cannot be tidied is refused.
    expect((await put('/api/app/settings/smsNumber', { value: '12345' })).status).toBe(400);
    expect((await put('/api/app/settings/smsSenders', { value: [{ phone: 'abc', name: 'Alex' }] })).status).toBe(400);
  });

  it('refuses a typed photo address, so only the generator sets one, and turns email-in off with null', async () => {
    const { db, get, put } = await setup();
    expect((await json(await get('/api/app/settings'))).photoAddress).toBeNull();

    // A guessable address and one in the generated shape alike: the generic update takes neither.
    for (const value of ['photos@example.com', `fridge-${'a'.repeat(26)}@example.com`, '', 5, 'Fridge <fridge@example.com>']) {
      const res = await put('/api/app/settings/photoAddress', { value });
      expect(res.status, JSON.stringify(value)).toBe(400);
      expect(await json(res)).toEqual({ error: 'photoAddress is made by POST /api/app/settings/photo-address' });
    }
    expect((await getSettings(db)).photoAddress).toBeNull();

    await setSetting(db, 'photoAddress', `fridge-${'b'.repeat(26)}@example.com`);
    const off = await put('/api/app/settings/photoAddress', { value: null });
    expect(off.status).toBe(200);
    expect(await json(off)).toEqual({ value: null });
    expect((await getSettings(db)).photoAddress).toBeNull();
  });
});

describe('POST /api/app/settings/photo-address', () => {
  const GENERATED = /^fridge-[a-z2-7]{26}@/;

  /** Delivers an empty message from `from` to `to` and says whether the Worker refused it, and why (the log's detail). */
  async function delivered(db: D1Database, to: string, from = 'alex@example.com') {
    const reasons: string[] = [];
    await ingestEmail(
      { from, to, raw: new ReadableStream({ start: (c) => c.close() }), rawSize: 10, setReject: (reason) => reasons.push(reason) },
      { db, photos: makeR2().bucket, now: T0 },
    );
    const last = await db.prepare('SELECT detail FROM photo_ingest_log ORDER BY id DESC LIMIT 1').first<{ detail: string }>();
    return { refused: reasons.length > 0, detail: last?.detail ?? null };
  }

  it('turns email-in on with a generated address at the domain given, and saves it', async () => {
    const { db, get, post } = await setup();

    const res = await post('/api/app/settings/photo-address', { domain: ' Example.COM ' });

    expect(res.status).toBe(200);
    const { photoAddress } = await json(res);
    expect(photoAddress).toMatch(/^fridge-[a-z2-7]{26}@example\.com$/);
    expect((await getSettings(db)).photoAddress).toBe(photoAddress);
    expect((await json(await get('/api/app/settings'))).photoAddress).toBe(photoAddress);
  });

  it('a new address replaces the old one, at the same domain, and mail to the old one is refused', async () => {
    const { db, post } = await setup();
    await setSetting(db, 'photoSenders', ['alex@example.com']);
    const first = (await json(await post('/api/app/settings/photo-address', { domain: 'example.com' }))).photoAddress;

    const res = await post('/api/app/settings/photo-address', {});

    expect(res.status).toBe(200);
    const second = (await json(res)).photoAddress;
    expect(second).toMatch(GENERATED);
    expect(second).not.toBe(first);
    expect(second.endsWith('@example.com')).toBe(true);
    expect((await getSettings(db)).photoAddress).toBe(second);
    expect(await delivered(db, first)).toEqual({ refused: true, detail: 'wrong recipient' });
    // The new address passes the recipient and sender checks: this empty message is refused only later,
    // for having no header From.
    expect(await delivered(db, second)).toEqual({ refused: true, detail: 'sender mismatch' });
  });

  it('a blank or null domain also means the current one, and a domain given moves the address', async () => {
    const { db, post } = await setup();
    await post('/api/app/settings/photo-address', { domain: 'example.com' });

    expect((await json(await post('/api/app/settings/photo-address', { domain: '  ' }))).photoAddress).toMatch(/@example\.com$/);
    expect((await json(await post('/api/app/settings/photo-address', { domain: null }))).photoAddress).toMatch(/@example\.com$/);
    const moved = (await json(await post('/api/app/settings/photo-address', { domain: 'mail.example.org' }))).photoAddress;
    expect(moved).toMatch(/^fridge-[a-z2-7]{26}@mail\.example\.org$/);
    expect((await getSettings(db)).photoAddress).toBe(moved);
  });

  it('replaces a weak address stored before the rule, which keeps working until then', async () => {
    const { db, get, post } = await setup();
    await setSetting(db, 'photoAddress', 'photos@example.com');
    await setSetting(db, 'photoSenders', ['alex@example.com']);
    expect((await getSettings(db)).photoAddress).toBe('photos@example.com');
    expect((await json(await get('/api/app/settings'))).photoAddress).toBe('photos@example.com');
    expect(await delivered(db, 'photos@example.com')).toEqual({ refused: true, detail: 'sender mismatch' }); // past the address

    const { photoAddress } = await json(await post('/api/app/settings/photo-address', {}));

    expect(photoAddress).toMatch(/^fridge-[a-z2-7]{26}@example\.com$/);
    expect(await delivered(db, 'photos@example.com')).toEqual({ refused: true, detail: 'wrong recipient' });
  });

  it.each([
    ['an address', { domain: 'photos@example.com' }],
    ['one label', { domain: 'localhost' }],
    ['a URL', { domain: 'https://example.com' }],
    ['a number', { domain: 7 }],
    ['a newline', { domain: 'example.com\nbcc.example' }],
  ])('refuses %s for the domain, and stores nothing', async (_what, body) => {
    const { db, post } = await setup();

    const res = await post('/api/app/settings/photo-address', body);

    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: 'domain must be a domain name, such as example.com' });
    expect((await getSettings(db)).photoAddress).toBeNull();
  });

  it('needs a domain when no address is set yet, or when the current one has none it can use', async () => {
    const { db, post } = await setup();

    for (const body of [{}, { domain: '' }]) {
      const res = await post('/api/app/settings/photo-address', body);
      expect(res.status).toBe(400);
      expect((await json(res)).error).toMatch(/^domain is required/);
    }
    await setSetting(db, 'photoAddress', 'photos@localhost');
    expect((await post('/api/app/settings/photo-address', {})).status).toBe(400);
    expect((await getSettings(db)).photoAddress).toBe('photos@localhost');
  });

  it('takes only a JSON object', async () => {
    const { db, post } = await setup();
    for (const body of ['[]', '"example.com"', 'not json']) {
      expect((await post('/api/app/settings/photo-address', body)).status, body).toBe(400);
    }
    expect((await post('/api/app/settings/photo-address')).status).toBe(400);
    expect((await getSettings(db)).photoAddress).toBeNull();
  });
});

// ---- notes ----

describe('/api/app/notes', () => {
  it('note author is the email local part', async () => {
    const { db, app, env, post } = await setup();

    const created = await post('/api/app/notes', { text: 'Dinner is in the oven' }, 'alex.b+fridge@example.com');

    expect(created.status).toBe(201);
    const { note } = await json(created);
    expect(note).toEqual({
      id: expect.stringMatching(UUID), text: 'Dinner is in the oven', author: 'alex.b+fridge', createdAt: iso(T0),
      expiresAt: iso(T0 + 24 * HOUR), dismissedAt: null, doneAt: null, doneBy: null,
    });
    const row = await db.prepare('SELECT author FROM notes WHERE id = ?').bind(note.id).first<{ author: string }>();
    expect(row!.author).toBe('alex.b+fridge');
    const again = await post('/api/app/notes', { text: 'Again' }, 'sam@example.com');
    expect(JSON.stringify(await json(again))).not.toContain('@');

    // Under the local bypass the identity is `dev`, which has no domain to cut off.
    const dev = await app.request('http://localhost/api/app/notes', {
      method: 'POST', headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN }, body: JSON.stringify({ text: 'From my laptop' }),
    }, { ...env, DEV_BYPASS_ACCESS: '1' });
    expect(dev.status).toBe(201);
    expect((await json(dev)).note.author).toBe('dev');
  });

  it('takes the text trimmed, 1 to 140 characters, and a lifetime of 1 to 168 whole hours', async () => {
    const { db, post } = await setup();

    const trimmed = (await json(await post('/api/app/notes', { text: '  Back at 5  ', expiresInH: 3 }))).note;
    expect(trimmed).toMatchObject({ text: 'Back at 5', createdAt: iso(T0), expiresAt: iso(T0 + 3 * HOUR) });
    expect((await json(await post('/api/app/notes', { text: 'a', expiresInH: 1 }))).note.expiresAt).toBe(iso(T0 + HOUR));
    expect((await json(await post('/api/app/notes', { text: 'b', expiresInH: 168 }))).note.expiresAt).toBe(iso(T0 + 168 * HOUR));
    expect((await post('/api/app/notes', { text: 'x'.repeat(140) })).status).toBe(201);
    expect((await post('/api/app/notes', { text: '🐟'.repeat(140) })).status).toBe(201);

    for (const body of [{}, { text: '' }, { text: '   ' }, { text: 'x'.repeat(141) }, { text: '🐟'.repeat(141) }, { text: 5 }, { text: null }]) {
      const res = await post('/api/app/notes', body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(await json(res)).toEqual({ error: 'text must be 1 to 140 characters' });
    }
    for (const expiresInH of [0, -1, 169, 1.5, '24', null, true, [], NaN]) {
      const res = await post('/api/app/notes', { text: 'Hello', expiresInH });
      expect(res.status, JSON.stringify(expiresInH)).toBe(400);
      expect(await json(res)).toEqual({ error: 'expiresInH must be a whole number of hours from 1 to 168' });
    }
    for (const body of ['{"text":', 'not json', '[]', 'null', '"hi"']) {
      const res = await post('/api/app/notes', body);
      expect(res.status, body).toBe(400);
      expect(await json(res)).toEqual({ error: 'the body must be a JSON object, sent as application/json' });
    }
    expect((await db.prepare('SELECT COUNT(*) AS n FROM notes').first<{ n: number }>())!.n).toBe(5);
  });

  it('lists the open notes, newest first, and deletes any', async () => {
    const { db, get, post, del, asFrame } = await setup();
    const make = async (text: string, expiresInH?: number) => (await json(await post('/api/app/notes', { text, expiresInH }))).note as NoteRow;

    const dismissed = await make('dismissed');
    vi.setSystemTime(T0 + MINUTE);
    const short = await make('short', 1);
    vi.setSystemTime(T0 + 2 * MINUTE);
    const older = await make('older');
    vi.setSystemTime(T0 + 3 * MINUTE);
    const newer = await make('newer');
    expect((await asFrame('POST', `/api/display/notes/${dismissed.id}/dismiss`)).status).toBe(204);

    expect((await json(await get('/api/app/notes'))).notes).toEqual([newer, older, short, { ...dismissed, doneAt: iso(T0 + 3 * MINUTE) }]); // a done note stays 24 h, last

    // `short` runs out at T0 + 61 min.
    vi.setSystemTime(T0 + 61 * MINUTE);
    expect((await json(await get('/api/app/notes'))).notes).toEqual([newer, older, { ...dismissed, doneAt: iso(T0 + 3 * MINUTE) }]);
    vi.setSystemTime(T0 + 25 * HOUR);
    expect((await json(await get('/api/app/notes'))).notes).toEqual([]);

    // Deleting removes a note whether or not it is still shown.
    for (const note of [dismissed, short, older]) {
      const gone = await del(`/api/app/notes/${note.id}`);
      expect(gone.status).toBe(204);
      expect(await gone.text()).toBe('');
      expect((await del(`/api/app/notes/${note.id}`)).status).toBe(404);
    }
    expect((await del('/api/app/notes/nothing')).status).toBe(404);
    expect((await db.prepare('SELECT id FROM notes').all<{ id: string }>()).results).toEqual([{ id: newer.id }]);
  });

  it('lists a new note before a done one, with who and when', async () => {
    const { get, post } = await setup();
    const doneNote = (await json(await post('/api/app/notes', { text: 'Done one' }))).note as NoteRow;
    vi.setSystemTime(T0 + MINUTE);
    const fresh = (await json(await post('/api/app/notes', { text: 'Fresh' }))).note as NoteRow;
    vi.setSystemTime(T0 + 2 * MINUTE);
    expect((await post(`/api/app/notes/${doneNote.id}/done`, undefined, 'alex@example.com')).status).toBe(204);
    expect((await json(await get('/api/app/notes'))).notes).toEqual([fresh, { ...doneNote, doneAt: iso(T0 + 2 * MINUTE), doneBy: 'alex' }]);
  });

  it('done from the phone stores the Access email local part, and undone clears it', async () => {
    const { db, post } = await setup();
    const { note } = await json(await post('/api/app/notes', { text: 'Milk' }));
    const read = () => db.prepare('SELECT done_at, done_by FROM notes WHERE id = ?').bind(note.id).first<{ done_at: string | null; done_by: string | null }>();

    vi.setSystemTime(T0 + MINUTE);
    const done = await post(`/api/app/notes/${note.id}/done`, undefined, 'alex.b+fridge@example.com');
    expect(done.status).toBe(204);
    expect(await done.text()).toBe('');
    expect(await read()).toEqual({ done_at: iso(T0 + MINUTE), done_by: 'alex.b+fridge' });

    expect((await post(`/api/app/notes/${note.id}/undone`)).status).toBe(204);
    expect(await read()).toEqual({ done_at: null, done_by: null });
  });

  it('done and undone answer 404 for an unknown note', async () => {
    const { post } = await setup();
    for (const action of ['done', 'undone']) {
      const res = await post(`/api/app/notes/nothing/${action}`);
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: 'unknown note' });
    }
  });

  it('done and undone need Access', async () => {
    const { app, env, post } = await setup();
    const { note } = await json(await post('/api/app/notes', { text: 'Milk' }));
    for (const action of ['done', 'undone']) {
      const res = await app.request(`/api/app/notes/${note.id}/${action}`, { method: 'POST', headers: { Origin: PAGE_ORIGIN } }, env);
      expect(res.status).toBe(401);
    }
  });

  it('dismissing is idempotent and keeps the first time', async () => {
    const { db, post, asFrame } = await setup();
    const { note } = await json(await post('/api/app/notes', { text: 'Milk', expiresInH: 48 }));
    const dismissedAt = async () => (await db.prepare('SELECT done_at FROM notes WHERE id = ?').bind(note.id).first<{ done_at: string | null }>())!.done_at;
    expect(await dismissedAt()).toBeNull();

    vi.setSystemTime(T0 + 5 * MINUTE);
    const first = await asFrame('POST', `/api/display/notes/${note.id}/dismiss`);
    expect(first.status).toBe(204);
    expect(await first.text()).toBe('');
    expect(await dismissedAt()).toBe(iso(T0 + 5 * MINUTE));

    vi.setSystemTime(T0 + 9 * MINUTE);
    expect((await asFrame('POST', `/api/display/notes/${note.id}/dismiss`)).status).toBe(204);
    expect(await dismissedAt()).toBe(iso(T0 + 5 * MINUTE));
  });

  it('dismissing an unknown note is a 404, and needs the frame', async () => {
    const { post, send, asFrame } = await setup();
    const { note } = await json(await post('/api/app/notes', { text: 'Milk' }));

    const unknown = await asFrame('POST', '/api/display/notes/nothing/dismiss');
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({ error: 'unknown note' });
    expect((await asFrame('POST', `/api/display/notes/${note.id}/dismiss`, null)).status).toBe(401);
    expect((await asFrame('POST', `/api/display/notes/${note.id}/dismiss`, 'hb_device=wrong')).status).toBe(401);
    // The phone's Access login is not a frame: the phone deletes a note instead.
    expect((await send('POST', `/api/display/notes/${note.id}/dismiss`)).status).toBe(401);
  });

  it('dismissed notes stay in the display state as done', async () => {
    const { post, asFrame, state } = await setup();
    const { note } = await json(await post('/api/app/notes', { text: 'Dinner is in the oven' }, 'alex@example.com'));
    await post('/api/app/notes', { text: 'Stays up' });

    expect((await state()).notes.map((n) => n.text).sort()).toEqual(['Dinner is in the oven', 'Stays up']);
    expect((await state()).notes.find((n) => n.id === note.id)).toEqual({ id: note.id, text: 'Dinner is in the oven', author: 'alex', createdAt: iso(T0), doneAt: null, doneBy: null });

    expect((await asFrame('POST', `/api/display/notes/${note.id}/dismiss`)).status).toBe(204);

    // The fridge's dismiss now marks the note done: it stays up, struck through, for 24 hours.
    expect((await state()).notes.map((n) => n.text).sort()).toEqual(['Dinner is in the oven', 'Stays up']);
  });

  it('expired notes leave the display state', async () => {
    const { db, post, state } = await setup();
    await post('/api/app/notes', { text: 'For an hour', expiresInH: 1 });
    await post('/api/app/notes', { text: 'For a day' });

    expect((await state()).notes.map((n) => n.text).sort()).toEqual(['For a day', 'For an hour']);
    vi.setSystemTime(T0 + HOUR - 1);
    expect((await state()).notes.map((n) => n.text).sort()).toEqual(['For a day', 'For an hour']);
    vi.setSystemTime(T0 + HOUR);
    expect((await state()).notes.map((n) => n.text)).toEqual(['For a day']);
    vi.setSystemTime(T0 + 24 * HOUR);
    expect((await state()).notes).toEqual([]);

    // Expired is not deleted: the row stays until someone deletes it, or the health cron a week on.
    expect((await db.prepare('SELECT COUNT(*) AS n FROM notes').first<{ n: number }>())!.n).toBe(2);
  });
});
