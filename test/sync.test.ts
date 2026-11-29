import { describe, expect, it, vi } from 'vitest';
import { createCalendar, createPerson, getCalendar, type CalendarInput } from '../src/db/repos';
import { eventFromDb, fromDb, type EventRow, type SyncRunRow } from '../src/db/rows';
import { setSetting } from '../src/db/settings';
import { MAX_LIST_PAGES, type GEvent } from '../src/google/calendar';
import { syncAll, type SyncDeps } from '../src/sync/sync';
import { makeD1 } from './helpers/d1';

const T0 = Date.parse('2026-10-22T18:00:00.000Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const ALEX = { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex' } as const;
const SAM = { id: 'cal-sam', kind: 'google', source: 'sam@example.com', label: 'Sam' } as const;

const gEvent = (id: string, over: Partial<GEvent> = {}): GEvent => ({
  id,
  status: 'confirmed',
  summary: `Event ${id}`,
  start: { dateTime: '2026-10-23T09:00:00-07:00' },
  end: { dateTime: '2026-10-23T10:00:00-07:00' },
  ...over,
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const list = (...items: GEvent[]) => () => json({ items });
const failWith = (status: number) => () => json({ error: { code: status, message: 'nope', errors: [{ reason: 'x' }] } }, status);

type Route = (url: URL, init: RequestInit) => Response | Promise<Response>;

/** A fake Google Calendar: routes each events.list call by the calendar's source (its Google id). */
function googleStub(routes: Record<string, Route>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const source = decodeURIComponent(url.pathname.split('/')[4]!);
    const route = routes[source];
    if (!route) throw new Error(`unexpected fetch for ${source}`);
    return route(url, init ?? {});
  });
}

async function setup(...calendars: CalendarInput[]) {
  const db = makeD1();
  await createPerson(db, { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946' });
  await createPerson(db, { id: 'p-sam', name: 'Sam', initial: 'S', color: '#457b9d' });
  for (const calendar of calendars) await createCalendar(db, calendar);
  return db;
}

const depsFor = (db: D1Database, fetchImpl: typeof fetch, over: Partial<SyncDeps> = {}): SyncDeps => ({
  db, token: async () => 'tok-test', fetchImpl, now: () => T0, ...over,
});

async function eventsOf(db: D1Database, calendarId?: string): Promise<EventRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM events ${calendarId ? 'WHERE calendar_id = ?' : ''} ORDER BY calendar_id, event_id`)
    .bind(...(calendarId ? [calendarId] : []))
    .all<Record<string, unknown>>();
  return results.map(eventFromDb);
}

const idsOf = async (db: D1Database, calendarId: string = ALEX.id): Promise<string[]> =>
  (await eventsOf(db, calendarId)).map((e) => e.eventId);

async function syncRuns(db: D1Database): Promise<SyncRunRow[]> {
  const { results } = await db.prepare('SELECT * FROM sync_runs ORDER BY id').all<Record<string, unknown>>();
  return results.map((r) => fromDb<SyncRunRow>(r));
}

/** Inserts an event row directly, as an earlier sync (or the fridge) would have left it. */
async function seed(db: D1Database, calendarId: string, id: string, fields: Partial<EventRow> = {}): Promise<void> {
  const row: EventRow = {
    calendarId, eventId: id, start: '2026-10-23T16:00:00.000Z', end: '2026-10-23T17:00:00.000Z', allDay: 0,
    title: `Old ${id}`, location: null, busy: 0, people: [], pending: 0, updatedAt: iso(T0 - HOUR), ...fields,
  };
  await db
    .prepare('INSERT INTO events (calendar_id, event_id, start, end, all_day, title, location, busy, people, pending, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .bind(row.calendarId, row.eventId, row.start, row.end, row.allDay, row.title, row.location, row.busy,
      JSON.stringify(row.people), row.pending, row.updatedAt)
    .run();
}

describe('syncAll: success', () => {
  it('upserts returned events', async () => {
    const db = await setup({ ...ALEX, personId: 'p-alex' });
    const google = googleStub({
      [ALEX.source]: list(
        gEvent('a', { location: '12 Main St' }),
        gEvent('b', { start: { date: '2026-10-25' }, end: { date: '2026-10-26' } }),
        gEvent('c', { visibility: 'private' }),
      ),
    });

    const result = await syncAll(depsFor(db, google));

    expect(result).toEqual({ ok: 1, failed: [] });
    const rows = await eventsOf(db);
    expect(rows.map((r) => r.eventId)).toEqual(['a', 'b', 'c']);
    expect(rows[0]).toEqual({
      calendarId: 'cal-alex', eventId: 'a', start: '2026-10-23T16:00:00.000Z', end: '2026-10-23T17:00:00.000Z',
      allDay: 0, title: 'Event a', location: '12 Main St', busy: 0, people: ['p-alex'], pending: 0,
      updatedAt: iso(T0),
    });
    expect(rows[1]).toMatchObject({ allDay: 1, start: '2026-10-25', end: '2026-10-26' });
    expect(rows[2]).toMatchObject({ busy: 1, title: null, location: null });
    const cal = (await getCalendar(db, ALEX.id))!;
    expect(cal).toMatchObject({ lastOkAt: iso(T0), failingSince: null, lastError: null });
  });

  it('asks Google for now - 1 day to now + 60 days, with a token and a timeout signal', async () => {
    const db = await setup(ALEX);
    const google = googleStub({ [ALEX.source]: list() });

    await syncAll(depsFor(db, google));

    const [input, init] = google.mock.calls[0]!;
    const url = new URL(String(input));
    expect(url.searchParams.get('timeMin')).toBe('2026-10-21T18:00:00.000Z');
    expect(url.searchParams.get('timeMax')).toBe('2026-12-21T18:00:00.000Z');
    expect(url.searchParams.get('singleEvents')).toBe('true');
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer tok-test');
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(init!.signal!.aborted).toBe(false);
  });

  it('drops an event the owner declined, even one stored earlier, and shows an unanswered invitation as Busy', async () => {
    const db = await setup(ALEX);
    let invitation: GEvent['attendees'] = [{ self: true, responseStatus: 'accepted' }];
    const google = googleStub({
      [ALEX.source]: () => json({ items: [gEvent('invite', { location: '1 Elm St', attendees: invitation }), gEvent('plain')] }),
    });
    await syncAll(depsFor(db, google));
    expect((await eventsOf(db)).map((e) => [e.eventId, e.title])).toEqual([['invite', 'Event invite'], ['plain', 'Event plain']]);

    invitation = [{ responseStatus: 'accepted' }, { self: true, responseStatus: 'needsAction' }];
    await syncAll(depsFor(db, google));
    expect((await eventsOf(db, ALEX.id))[0]).toMatchObject({ eventId: 'invite', busy: 1, title: null, location: null });

    invitation = [{ self: true, responseStatus: 'declined' }];
    await syncAll(depsFor(db, google));
    expect(await idsOf(db)).toEqual(['plain']);
  });

  it('removes events no longer returned', async () => {
    const db = await setup(ALEX);
    let returned = [gEvent('a'), gEvent('b')];
    const google = googleStub({ [ALEX.source]: () => json({ items: returned }) });
    await syncAll(depsFor(db, google));
    expect(await idsOf(db)).toEqual(['a', 'b']);

    returned = [gEvent('a')];
    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual(['a']);
  });

  it('removes an event Google now reports as cancelled', async () => {
    const db = await setup(ALEX);
    await seed(db, ALEX.id, 'a');
    const google = googleStub({ [ALEX.source]: list(gEvent('a', { status: 'cancelled' })) });

    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual([]);
  });

  it('updates a changed event and only touches updated_at when something changed', async () => {
    const db = await setup(ALEX);
    let title = 'Dentist';
    const google = googleStub({ [ALEX.source]: () => json({ items: [gEvent('a', { summary: title })] }) });
    let now = T0;

    await syncAll(depsFor(db, google, { now: () => now }));
    now = T0 + HOUR;
    await syncAll(depsFor(db, google, { now: () => now }));
    expect((await eventsOf(db))[0]).toMatchObject({ title: 'Dentist', updatedAt: iso(T0) }); // nothing changed

    title = 'Dentist (moved)';
    now = T0 + 2 * HOUR;
    await syncAll(depsFor(db, google, { now: () => now }));
    expect((await eventsOf(db))[0]).toMatchObject({ title: 'Dentist (moved)', updatedAt: iso(T0 + 2 * HOUR) });
  });

  it('confirms an event the fridge added (pending 1 becomes 0)', async () => {
    const db = await setup(ALEX);
    await seed(db, ALEX.id, 'a', { pending: 1, title: 'Soccer' });
    const google = googleStub({ [ALEX.source]: list(gEvent('a', { summary: 'Soccer' })) });

    await syncAll(depsFor(db, google));

    expect((await eventsOf(db))[0]).toMatchObject({ eventId: 'a', title: 'Soccer', pending: 0 });
  });

  it('keeps an event the fridge adds while the list call is in flight', async () => {
    const db = await setup(ALEX);
    const google = googleStub({
      [ALEX.source]: async () => {
        await seed(db, ALEX.id, 'fridge-new', { pending: 1 }); // Google answered before it had this event
        return json({ items: [gEvent('a')] });
      },
    });

    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual(['a', 'fridge-new']);
  });

  it('leaves other calendars alone, including ones that reuse an event id', async () => {
    const db = await setup(ALEX, SAM);
    await seed(db, ALEX.id, 'a');
    await seed(db, SAM.id, 'a');
    const google = googleStub({ [ALEX.source]: list(), [SAM.source]: list(gEvent('a', { summary: 'Sam new' })) });

    await syncAll(depsFor(db, google));

    expect(await idsOf(db, ALEX.id)).toEqual([]);
    expect((await eventsOf(db, SAM.id))[0]).toMatchObject({ eventId: 'a', title: 'Sam new' });
  });

  it('skips hidden calendars and syncs the rest one at a time', async () => {
    const db = await setup(
      { ...ALEX, label: 'A' },
      { ...SAM, label: 'B', displayMode: 'hidden' },
      { id: 'cal-zed', kind: 'google', source: 'zed@example.com', label: 'D' },
    );
    await seed(db, SAM.id, 'cached');
    let inFlight = 0;
    let maxInFlight = 0;
    const slow = (events: GEvent[]): Route => async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return json({ items: events });
    };
    const google = googleStub({ [ALEX.source]: slow([gEvent('a')]), 'zed@example.com': slow([gEvent('z')]) });

    const result = await syncAll(depsFor(db, google));

    expect(result).toEqual({ ok: 2, failed: [] });
    expect(google).toHaveBeenCalledTimes(2); // not the hidden calendar
    expect(maxInFlight).toBe(1);
    expect(await idsOf(db, SAM.id)).toEqual(['cached']);
    expect(await getCalendar(db, SAM.id)).toMatchObject({ lastOkAt: null });
  });

  it('syncs nothing, and still records a run, when there are no calendars', async () => {
    const db = await setup();
    const google = googleStub({});

    expect(await syncAll(depsFor(db, google))).toEqual({ ok: 0, failed: [] });
    expect(await syncRuns(db)).toHaveLength(1);
  });
});

describe('syncAll: deleting inside the window', () => {
  // now = 2026-10-22T18:00Z, so Google's window is 2026-10-21T18:00Z (exclusive end) to 2026-12-21T18:00Z.
  const CASES: Array<[id: string, fields: Partial<EventRow>, removed: boolean]> = [
    ['timed-inside', { start: '2026-10-23T16:00:00.000Z', end: '2026-10-23T17:00:00.000Z' }, true],
    ['allday-inside', { allDay: 1, start: '2026-10-25', end: '2026-10-26' }, true],
    ['allday-multi-inside', { allDay: 1, start: '2026-10-30', end: '2026-11-02' }, true],
    ['allday-today', { allDay: 1, start: '2026-10-22', end: '2026-10-23' }, true],
    ['allday-near-upper-edge', { allDay: 1, start: '2026-12-20', end: '2026-12-21' }, true],
    ['timed-overlaps-lower-edge', { start: '2026-10-20T10:00:00.000Z', end: '2026-10-21T19:00:00.000Z' }, true],
    ['timed-ended-before', { start: '2026-10-21T16:00:00.000Z', end: '2026-10-21T17:59:00.000Z' }, false],
    ['timed-starts-at-upper-edge', { start: '2026-12-21T18:00:00.000Z', end: '2026-12-21T19:00:00.000Z' }, false],
    ['timed-far-future', { start: '2027-03-01T16:00:00.000Z', end: '2027-03-01T17:00:00.000Z' }, false],
    ['allday-long-ago', { allDay: 1, start: '2026-10-10', end: '2026-10-11' }, false],
    ['allday-far-future', { allDay: 1, start: '2026-12-30', end: '2026-12-31' }, false],
    // Whole days in a zone sync does not know: at the edge they are kept rather than guessed at.
    ['allday-yesterday', { allDay: 1, start: '2026-10-21', end: '2026-10-22' }, false],
    ['allday-on-upper-edge-date', { allDay: 1, start: '2026-12-21', end: '2026-12-22' }, false],
  ];

  it.each(CASES)('%s', async (id, fields, removed) => {
    const db = await setup(ALEX);
    await seed(db, ALEX.id, id, fields);
    const google = googleStub({ [ALEX.source]: list() }); // Google no longer has any of them

    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual(removed ? [] : [id]);
  });

  it("removes today's all-day event in the evening, after the UTC date has rolled over", async () => {
    // 18:00 PDT on 2026-10-22. Google's timeMin is 2026-10-22T01:00Z, and the one-day event for
    // 10-22 ends at 10-22T10:00Z at the earliest (UTC+14), so Google would return it in any zone.
    const now = Date.parse('2026-10-23T01:00:00Z');
    const db = await setup(ALEX);
    await seed(db, ALEX.id, 'today', { allDay: 1, start: '2026-10-22', end: '2026-10-23' });
    await seed(db, ALEX.id, 'yesterday', { allDay: 1, start: '2026-10-21', end: '2026-10-22' });
    const google = googleStub({ [ALEX.source]: list() });

    await syncAll(depsFor(db, google, { now: () => now }));

    // 'yesterday' ended at 10-22T07:00Z in Los Angeles but at 10-21T10:00Z at UTC+14: zone-dependent, so kept.
    expect(await idsOf(db)).toEqual(['yesterday']);
  });

  it('the lower edge for all-day events is exact at every hour of the day', async () => {
    // A one-day event on date D ends at D+1 00:00 local, which is at the earliest (D+1)T00:00Z - 14 h
    // (UTC+14). Google returns it in every zone only if that is after timeMin. Removing exactly
    // those is safe (never drops an event Google still has) and complete (never keeps a surely-gone one).
    const dates = ['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24'];
    const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);

    for (let hour = 0; hour < 24; hour++) {
      const now = Date.parse(`2026-10-22T${String(hour).padStart(2, '0')}:30:00Z`);
      const timeMin = now - 86_400_000;
      const db = await setup(ALEX);
      for (const d of dates) await seed(db, ALEX.id, d, { allDay: 1, start: d, end: nextDay(d) });

      await syncAll(depsFor(db, googleStub({ [ALEX.source]: list() }), { now: () => now }));

      const surelyGone = dates.filter((d) => Date.parse(nextDay(d)) - 14 * HOUR > timeMin);
      expect(await idsOf(db), `now = ${iso(now)}`).toEqual(dates.filter((d) => !surelyGone.includes(d)));
    }
  });

  it('keeps an all-day event that is still returned', async () => {
    const db = await setup(ALEX);
    await seed(db, ALEX.id, 'allday', { allDay: 1, start: '2026-10-25', end: '2026-10-26' });
    const google = googleStub({
      [ALEX.source]: list(gEvent('allday', { start: { date: '2026-10-25' }, end: { date: '2026-10-26' } })),
    });

    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual(['allday']);
  });
});

describe('syncAll: errors', () => {
  async function cachedThenFail(reply: Route, over: Partial<SyncDeps> = {}) {
    const db = await setup(ALEX);
    await syncAll(depsFor(db, googleStub({ [ALEX.source]: list(gEvent('a'), gEvent('b')) })));
    const failing = typeof over.fetchImpl === 'function' ? over.fetchImpl : googleStub({ [ALEX.source]: reply });
    const result = await syncAll(depsFor(db, failing, { now: () => T0 + HOUR, ...over }));
    return { db, result };
  }

  it('403 keeps cached events and sets failing_since', async () => {
    const { db, result } = await cachedThenFail(failWith(403));

    expect(result).toEqual({ ok: 0, failed: [{ calendarId: 'cal-alex', status: 403 }] });
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect(await getCalendar(db, ALEX.id)).toMatchObject({
      failingSince: iso(T0 + HOUR), lastError: '403', lastOkAt: iso(T0),
    });
  });

  it.each([401, 404, 410, 429, 500, 503])('keeps cached events on %i', async (status) => {
    const { db, result } = await cachedThenFail(failWith(status));

    expect(result.failed).toEqual([{ calendarId: 'cal-alex', status }]);
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect((await getCalendar(db, ALEX.id))!.lastError).toBe(String(status));
  });

  it('failing_since is not reset by a second failure', async () => {
    const db = await setup(ALEX);
    await syncAll(depsFor(db, googleStub({ [ALEX.source]: list(gEvent('a')) })));

    await syncAll(depsFor(db, googleStub({ [ALEX.source]: failWith(403) }), { now: () => T0 + HOUR }));
    await syncAll(depsFor(db, googleStub({ [ALEX.source]: failWith(500) }), { now: () => T0 + 2 * HOUR }));

    expect(await getCalendar(db, ALEX.id)).toMatchObject({
      failingSince: iso(T0 + HOUR), // the first failure, not the second
      lastError: '500',             // but the latest status
    });
    expect(await idsOf(db)).toEqual(['a']);
  });

  it('success clears failing_since', async () => {
    const db = await setup(ALEX);
    await syncAll(depsFor(db, googleStub({ [ALEX.source]: failWith(403) })));
    expect((await getCalendar(db, ALEX.id))!.failingSince).toBe(iso(T0));

    await syncAll(depsFor(db, googleStub({ [ALEX.source]: list(gEvent('a')) }), { now: () => T0 + HOUR }));

    expect(await getCalendar(db, ALEX.id)).toMatchObject({
      failingSince: null, lastError: null, lastOkAt: iso(T0 + HOUR),
    });
  });

  it('a non-Google error (network failure) keeps events and sets failing_since', async () => {
    const { db, result } = await cachedThenFail(() => {
      throw new TypeError('fetch failed');
    });

    expect(result).toEqual({ ok: 0, failed: [{ calendarId: 'cal-alex', status: null }] });
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect(await getCalendar(db, ALEX.id)).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: 'network' });
  });

  it.each([
    ['an unparseable body', () => new Response('<html>Bad gateway</html>', { status: 200 })],
    ['a JSON null body', () => json(null)],
  ])('%s keeps events and sets failing_since', async (_name, reply) => {
    const { db, result } = await cachedThenFail(reply);

    expect(result.failed).toEqual([{ calendarId: 'cal-alex', status: null }]);
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect(await getCalendar(db, ALEX.id)).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: 'error' });
  });

  it('a token failure keeps events, marks the calendar failing and stores no message', async () => {
    const token = async () => {
      throw new Error('Google token request failed: HTTP 400 invalid_grant for svc@example.com');
    };
    const { db, result } = await cachedThenFail(list(), { token, fetchImpl: undefined });

    expect(result.failed).toEqual([{ calendarId: 'cal-alex', status: null }]);
    expect(await idsOf(db)).toEqual(['a', 'b']);
    const cal = (await getCalendar(db, ALEX.id))!;
    expect(cal).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: 'token' });
    expect((await syncRuns(db)).at(-1)!.error).toBe('token');
  });

  it('a request that hangs times out, keeping events and marking the calendar failing', async () => {
    const hangs = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
        }),
    );

    const { db, result } = await cachedThenFail(list(), { fetchImpl: hangs, fetchTimeoutMs: 20 });

    expect(hangs).toHaveBeenCalledTimes(1);
    expect(result.failed).toEqual([{ calendarId: 'cal-alex', status: null }]);
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect((await getCalendar(db, ALEX.id))!.lastError).toBe('timeout');
  });

  it('a list that never ends fails with page-limit and keeps events', async () => {
    let pages = 0;
    const endless = googleStub({
      [ALEX.source]: () => {
        if (++pages > 50) throw new Error('listEvents kept paging');
        return json({ items: [gEvent('x')], nextPageToken: 'more' });
      },
    });

    const { db, result } = await cachedThenFail(list(), { fetchImpl: endless });

    expect(endless).toHaveBeenCalledTimes(MAX_LIST_PAGES);
    expect(result.failed).toEqual([{ calendarId: 'cal-alex', status: null }]);
    expect(await idsOf(db)).toEqual(['a', 'b']);
    expect((await getCalendar(db, ALEX.id))!.lastError).toBe('page-limit');
  });

  it('a failure on a later page writes nothing from the earlier pages', async () => {
    const db = await setup(ALEX);
    await seed(db, ALEX.id, 'old');
    let calls = 0;
    const google = googleStub({
      [ALEX.source]: () => (++calls === 1 ? json({ items: [gEvent('new')], nextPageToken: 'p2' }) : failWith(500)()),
    });

    await syncAll(depsFor(db, google));

    expect(await idsOf(db)).toEqual(['old']);
  });

  it('one failing calendar does not stop the others', async () => {
    const db = await setup({ ...ALEX, label: 'A' }, { ...SAM, label: 'B' });
    const google = googleStub({ [ALEX.source]: failWith(403), [SAM.source]: list(gEvent('s')) });

    const result = await syncAll(depsFor(db, google));

    expect(result).toEqual({ ok: 1, failed: [{ calendarId: 'cal-alex', status: 403 }] });
    expect(await idsOf(db, SAM.id)).toEqual(['s']);
    expect(await getCalendar(db, SAM.id)).toMatchObject({ lastOkAt: iso(T0), failingSince: null });
  });

  it('never stores a calendar id, address or event title in last_error or sync_runs.error', async () => {
    const db = await setup(ALEX);
    const google = googleStub({
      [ALEX.source]: () => json({ error: { message: 'No access to alex@example.com: Event Dentist', errors: [{ reason: 'forbidden' }] } }, 403),
    });

    await syncAll(depsFor(db, google));

    const stored = [(await getCalendar(db, ALEX.id))!.lastError, (await syncRuns(db))[0]!.error];
    expect(stored).toEqual(['403', '403']);
  });
});

describe('syncAll: sync_runs', () => {
  it('writes a sync_runs row', async () => {
    const db = await setup({ ...ALEX, label: 'A' }, { ...SAM, label: 'B' });
    const google = googleStub({ [ALEX.source]: list(gEvent('a')), [SAM.source]: list() });

    await syncAll(depsFor(db, google));

    expect(await syncRuns(db)).toEqual([
      { id: 1, startedAt: iso(T0), finishedAt: iso(T0), ok: 2, failedCalendars: 0, error: null },
    ]);
  });

  it('records the failed count and the failure codes, once per run', async () => {
    const db = await setup({ ...ALEX, label: 'A' }, { ...SAM, label: 'B' });
    const google = googleStub({ [ALEX.source]: failWith(403), [SAM.source]: failWith(403) });

    await syncAll(depsFor(db, google));
    await syncAll(depsFor(db, googleStub({ [ALEX.source]: failWith(500), [SAM.source]: list() }), { now: () => T0 + HOUR }));

    expect(await syncRuns(db)).toMatchObject([
      { ok: 0, failedCalendars: 2, error: '403' },
      { ok: 1, failedCalendars: 1, error: '500', startedAt: iso(T0 + HOUR) },
    ]);
  });
});

describe('syncAll: ICS calendars', () => {
  const SCHOOL = {
    id: 'cal-school', kind: 'ics', source: 'https://school.example.com/feeds/abc123-private.ics', label: 'School',
  } as const;
  // T0 is 2026-10-22T18:00Z, so the window is 2026-10-21T18:00Z to 2026-12-21T18:00Z.
  const FEED = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN',
    'BEGIN:VEVENT', 'UID:picture-day', 'DTSTAMP:20261001T000000Z', 'DTSTART:20261023T163000Z', 'DTEND:20261023T173000Z',
    'SUMMARY:Picture day', 'LOCATION:Gym', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:no-school', 'DTSTAMP:20261001T000000Z', 'DTSTART;VALUE=DATE:20261030', 'SUMMARY:No school', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:conference', 'DTSTAMP:20261001T000000Z', 'DTSTART:20261026T210000Z', 'DTEND:20261026T213000Z',
    'CLASS:PRIVATE', 'SUMMARY:Parent conference', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const feed = (reply: () => Response) =>
    vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      if (String(input) !== SCHOOL.source) throw new Error(`unexpected fetch for ${String(input)}`);
      return reply();
    });
  const ok = () => new Response(FEED, { status: 200, headers: { 'content-type': 'text/calendar' } });

  it("stores the feed's events, with privacy masking and the calendar's person", async () => {
    const db = await setup({ ...SCHOOL, personId: 'p-sam' });
    const stub = feed(ok);

    const result = await syncAll(depsFor(db, stub));

    expect(result).toEqual({ ok: 1, failed: [] });
    expect(stub).toHaveBeenCalledTimes(1);
    expect(await eventsOf(db)).toEqual([
      {
        calendarId: 'cal-school', eventId: 'conference:2026-10-26T21:00:00.000Z', start: '2026-10-26T21:00:00.000Z',
        end: '2026-10-26T21:30:00.000Z', allDay: 0, title: null, location: null, busy: 1, people: ['p-sam'],
        pending: 0, updatedAt: iso(T0),
      },
      {
        calendarId: 'cal-school', eventId: 'no-school:2026-10-30', start: '2026-10-30', end: '2026-10-31', allDay: 1,
        title: 'No school', location: null, busy: 0, people: ['p-sam'], pending: 0, updatedAt: iso(T0),
      },
      {
        calendarId: 'cal-school', eventId: 'picture-day:2026-10-23T16:30:00.000Z', start: '2026-10-23T16:30:00.000Z',
        end: '2026-10-23T17:30:00.000Z', allDay: 0, title: 'Picture day', location: 'Gym', busy: 0,
        people: ['p-sam'], pending: 0, updatedAt: iso(T0),
      },
    ]);
    expect(await getCalendar(db, SCHOOL.id)).toMatchObject({ lastOkAt: iso(T0), failingSince: null, lastError: null });
  });

  it("reads the feed's floating times in the household time zone from the settings", async () => {
    const floating = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN',
      'BEGIN:VEVENT', 'UID:recital', 'DTSTAMP:20261001T000000Z', 'DTSTART:20261024T180000', 'DTEND:20261024T190000',
      'SUMMARY:Recital', 'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const serve = () => new Response(floating, { status: 200 });
    const stored = async (db: D1Database) => (await eventsOf(db, SCHOOL.id)).map((e) => [e.start, e.end]);

    // No timezone setting: the default, Los Angeles (PDT, UTC-7).
    const db = await setup(SCHOOL);
    await syncAll(depsFor(db, feed(serve)));
    expect(await stored(db)).toEqual([['2026-10-25T01:00:00.000Z', '2026-10-25T02:00:00.000Z']]);

    await setSetting(db, 'timezone', 'America/New_York');
    await syncAll(depsFor(db, feed(serve), { now: () => T0 + HOUR }));
    expect(await stored(db)).toEqual([['2026-10-24T22:00:00.000Z', '2026-10-24T23:00:00.000Z']]);
  });

  it('syncs an ICS calendar alongside a Google one, one at a time', async () => {
    const db = await setup(ALEX, SCHOOL);
    const google = googleStub({ [ALEX.source]: list(gEvent('a')) });
    const both = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === SCHOOL.source ? ok() : google(input, init));

    const result = await syncAll(depsFor(db, both));

    expect(result).toEqual({ ok: 2, failed: [] });
    expect(await idsOf(db, ALEX.id)).toEqual(['a']);
    expect(await idsOf(db, SCHOOL.id)).toHaveLength(3);
  });

  it('removes an event the feed no longer lists', async () => {
    const db = await setup(SCHOOL);
    await syncAll(depsFor(db, feed(ok)));
    const withoutPictureDay = FEED.replace(/BEGIN:VEVENT\r\nUID:picture-day[\s\S]*?END:VEVENT\r\n/, '');
    expect(withoutPictureDay).not.toContain('picture-day');

    await syncAll(depsFor(db, feed(() => new Response(withoutPictureDay)), { now: () => T0 + HOUR }));

    expect(await idsOf(db, SCHOOL.id)).toEqual(['conference:2026-10-26T21:00:00.000Z', 'no-school:2026-10-30']);
  });

  async function cachedThenFail(reply: () => Response) {
    const db = await setup(SCHOOL);
    await syncAll(depsFor(db, feed(ok)));
    const result = await syncAll(depsFor(db, feed(reply), { now: () => T0 + HOUR }));
    return { db, result };
  }

  it.each([403, 404, 500, 503])('HTTP %i keeps cached events, sets failing_since and stores no URL', async (status) => {
    const { db, result } = await cachedThenFail(() => new Response('nope', { status }));

    expect(result).toEqual({ ok: 0, failed: [{ calendarId: 'cal-school', status }] });
    expect(await idsOf(db, SCHOOL.id)).toHaveLength(3);
    const cal = (await getCalendar(db, SCHOOL.id))!;
    expect(cal).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: String(status), lastOkAt: iso(T0) });
    expect([cal.lastError, (await syncRuns(db)).at(-1)!.error]).toEqual([String(status), String(status)]); // just the status
  });

  it.each([
    ['an empty reply', ''],
    ['a web page', '<html><body>Please sign in</body></html>'],
  ])('%s keeps cached events and sets failing_since', async (_name, body) => {
    const { db, result } = await cachedThenFail(() => new Response(body, { status: 200 }));

    expect(result).toEqual({ ok: 0, failed: [{ calendarId: 'cal-school', status: null }] });
    expect(await idsOf(db, SCHOOL.id)).toHaveLength(3);
    expect(await getCalendar(db, SCHOOL.id)).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: 'error' });
  });

  it.each([
    ['a feed over 5 MB', 'too-large', () => new Response('x', { headers: { 'content-length': String(6 * 1024 * 1024) } })],
    ['a feed with a rule that emits too many occurrences', 'too-many-occurrences', () =>
      new Response(FEED.replace('END:VCALENDAR', ['BEGIN:VEVENT', 'UID:spin', 'DTSTAMP:20261001T000000Z', 'DTSTART:20261023T000100Z', 'RRULE:FREQ=SECONDLY', 'SUMMARY:Spin', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')))],
  ])('%s fails that calendar cleanly: cached events kept, failing_since set, code stored, and the others still sync', async (_name, code, reply) => {
    const db = await setup(ALEX, SCHOOL);
    const google = googleStub({ [ALEX.source]: list(gEvent('a')) });
    const serve = (replyWith: () => Response) =>
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input) === SCHOOL.source ? replyWith() : google(input, init)));
    await syncAll(depsFor(db, serve(ok)));

    const result = await syncAll(depsFor(db, serve(reply), { now: () => T0 + HOUR }));

    expect(result).toEqual({ ok: 1, failed: [{ calendarId: 'cal-school', status: null }] });
    expect(await idsOf(db, SCHOOL.id)).toHaveLength(3);
    expect(await idsOf(db, ALEX.id)).toEqual(['a']);
    expect(await getCalendar(db, SCHOOL.id)).toMatchObject({ failingSince: iso(T0 + HOUR), lastError: code });
    expect(await getCalendar(db, ALEX.id)).toMatchObject({ failingSince: null, lastError: null, lastOkAt: iso(T0 + HOUR) });
    expect((await syncRuns(db)).at(-1)).toMatchObject({ ok: 1, failedCalendars: 1, error: code });
  });

  it('a feed saved with a plain-http address (before the https rule) fails with scheme, and makes no request', async () => {
    const db = await setup({ ...SCHOOL, source: 'http://school.example.com/feed.ics' });
    const stub = vi.fn();

    const result = await syncAll(depsFor(db, stub as unknown as typeof fetch));

    expect(result).toEqual({ ok: 0, failed: [{ calendarId: 'cal-school', status: null }] });
    expect(stub).not.toHaveBeenCalled();
    expect(await getCalendar(db, SCHOOL.id)).toMatchObject({ lastError: 'scheme' });
  });

  it('an unreachable feed keeps cached events and marks the calendar failing', async () => {
    const { db, result } = await cachedThenFail(() => {
      throw new TypeError('fetch failed');
    });

    expect(result.failed).toEqual([{ calendarId: 'cal-school', status: null }]);
    expect(await idsOf(db, SCHOOL.id)).toHaveLength(3);
    expect((await getCalendar(db, SCHOOL.id))!.lastError).toBe('network');
  });

  it('a failing ICS feed does not stop the other calendars', async () => {
    const db = await setup(SCHOOL, ALEX);
    const google = googleStub({ [ALEX.source]: list(gEvent('a')) });
    const mixed = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === SCHOOL.source ? new Response('', { status: 500 }) : google(input, init));

    const result = await syncAll(depsFor(db, mixed));

    expect(result).toEqual({ ok: 1, failed: [{ calendarId: 'cal-school', status: 500 }] });
    expect(await idsOf(db, ALEX.id)).toEqual(['a']);
  });
});
