// The reads behind the display state are polled every 30 s and D1 bills the rows a query scans, so
// what matters here is how much of each table a poll touches. The plan tests pin that SQLite
// answers from an index; the behaviour tests pin that the narrower read still returns everything
// the state could show.
import { describe, expect, it } from 'vitest';
import { createCalendar } from '../src/db/repos';
import type { CalendarRow, EventRow, PhotoRow } from '../src/db/rows';
import { DEFAULT_SETTINGS } from '../src/db/settings';
import {
  EVENTS_IN_RANGE_SQL, listEventsInRange, listPhotoCandidates, MAX_CANDIDATES, PHOTO_CANDIDATES_SQL,
} from '../src/display/queries';
import { buildDisplayState, storedEventBounds } from '../src/display/state';
import { makeD1 } from './helpers/d1';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7). Daylight time ends on 2026-11-01.
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const iso = (ms: number): string => new Date(ms).toISOString();
const dateOf = (ms: number): string => iso(ms).slice(0, 10);

/** What SQLite says it will do for `sql`, one line per step. */
async function plan(db: D1Database, sql: string, ...params: unknown[]): Promise<string[]> {
  const { results } = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all<{ detail: string }>();
  return results.map((row) => row.detail);
}

describe('the photo candidates read', () => {
  it.each([
    ['outside Filming', 0],
    ['in Filming', 1],
  ])('walks the playlist index in order, with no table scan and no sort (%s)', async (_mode, filming) => {
    const steps = await plan(makeD1(), PHOTO_CANDIDATES_SQL, filming, MAX_CANDIDATES);

    expect(steps.some((step) => /^SEARCH photos USING (COVERING )?INDEX photos_playlist /.test(step))).toBe(true);
    expect(steps.filter((step) => /\bSCAN\b|TEMP B-TREE/.test(step))).toEqual([]);
  });

  const addPhotos = async (db: D1Database, count: number, over: (i: number) => Partial<PhotoRow> = () => ({})) => {
    await db.batch(
      Array.from({ length: count }, (_, i) => {
        const p = { source: 'upload', hidden: 0, addedAt: iso(T0 - i * 60_000), ...over(i) };
        return db
          .prepare('INSERT INTO photos (id, r2_key, source, width, height, bytes, added_at, hidden) VALUES (?, ?, ?, 1280, 800, 1, ?, ?)')
          .bind(`p${String(i).padStart(4, '0')}`, `photos/p${i}.jpg`, p.source, p.addedAt, p.hidden);
      }),
    );
  };

  it('is the newest 400 photos that are not hidden, newest first', async () => {
    expect(MAX_CANDIDATES).toBe(400);
    const db = makeD1();
    // p0000 is the newest. Every 10th photo, among them the newest, is hidden.
    await addPhotos(db, 450, (i) => ({ hidden: i % 10 === 0 ? 1 : 0 }));

    const rows = await listPhotoCandidates(db, false);

    expect(rows).toHaveLength(MAX_CANDIDATES);
    expect(rows[0]!.id).toBe('p0001');
    expect(rows.every((row) => row.hidden === 0)).toBe(true);
    const times = rows.map((row) => row.addedAt);
    expect(times).toEqual([...times].sort().reverse());
    // 450 photos, 45 hidden: 405 shown, of which the newest 400 are read.
    expect(rows.at(-1)!.id).toBe('p0444');
  });

  it('breaks a tie in time by id, and hands back whole rows in camelCase', async () => {
    const db = makeD1();
    for (const id of ['b', 'a', 'c']) {
      await db
        .prepare('INSERT INTO photos (id, r2_key, source, sender, width, height, bytes, added_at) VALUES (?, ?, ?, ?, 800, 600, 7, ?)')
        .bind(id, `photos/${id}.jpg`, 'email', 'sam@example.com', iso(T0))
        .run();
    }

    const rows = await listPhotoCandidates(db, false);

    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(rows[0]).toEqual({
      id: 'a', r2Key: 'photos/a.jpg', source: 'email', sender: 'sam@example.com', width: 800, height: 600, bytes: 7, addedAt: iso(T0), hidden: 0,
    });
  });

  it('in Filming mode is the demo photos only, however many newer ones are not', async () => {
    const db = makeD1();
    await addPhotos(db, 450, (i) => ({ source: i >= 440 ? 'demo' : 'upload' })); // the 10 oldest are demo

    const rows = await listPhotoCandidates(db, true);

    expect(rows.map((row) => row.id)).toEqual(Array.from({ length: 10 }, (_, i) => `p${String(440 + i).padStart(4, '0')}`));
  });
});

// ---- events ----

const ZONES = ['America/Los_Angeles', 'Pacific/Honolulu', 'Etc/GMT+12', 'Pacific/Kiritimati', 'Pacific/Auckland', 'Asia/Kolkata', 'UTC'];

const calendar: CalendarRow = {
  id: 'cal-1', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: null, role: 'events', writable: 0,
  displayMode: 'full', lastOkAt: iso(T0), failingSince: null, lastError: null,
};

const row = (eventId: string, start: string, end: string, allDay: boolean): EventRow => ({
  calendarId: 'cal-1', eventId, start, end, allDay: allDay ? 1 : 0, title: eventId, location: null, busy: 0, people: [], pending: 0, updatedAt: iso(T0),
});

async function addEvents(db: D1Database, events: EventRow[]): Promise<void> {
  await db.batch(
    events.map((e) =>
      db
        .prepare('INSERT INTO events (calendar_id, event_id, start, end, all_day, title, location, busy, people, pending, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(e.calendarId, e.eventId, e.start, e.end, e.allDay, e.title, e.location, e.busy, JSON.stringify(e.people), e.pending, e.updatedAt),
    ),
  );
}

/** Timed events every hour from 60 days before to 45 days after `T0`, of an hour and of a day and a bit; all-day ones over the same span. */
function spread(): EventRow[] {
  const events: EventRow[] = [];
  for (let h = -60 * 24; h <= 45 * 24; h++) {
    const start = T0 + h * HOUR;
    events.push(row(`short ${h}`, iso(start), iso(start + HOUR), false));
    if (h % 5 === 0) events.push(row(`long ${h}`, iso(start), iso(start + 26 * HOUR), false));
    if (h % 24 === 0) {
      const day = dateOf(start);
      events.push(row(`day ${h}`, day, dateOf(start + DAY), true));
      events.push(row(`week ${h}`, day, dateOf(start + 7 * DAY), true));
    }
  }
  return events;
}

describe('the events read', () => {
  it('searches the end index from today, rather than scanning the table or walking the start index from the first event ever', async () => {
    const steps = await plan(makeD1(), EVENTS_IN_RANGE_SQL, '2026-10-21', '2026-11-23');

    expect(steps.some((step) => /^SEARCH events USING (COVERING )?INDEX events_end /.test(step))).toBe(true);
    expect(steps.filter((step) => /\bSCAN\b|events_start/.test(step))).toEqual([]);
  });

  it('has bounds of a day before today and two days after the last day, in the settings zone', () => {
    // 2026-10-22 in Los Angeles; the window ends with 2026-11-21.
    expect(storedEventBounds(T0, 'America/Los_Angeles')).toEqual({ endsFrom: '2026-10-21', startsBefore: '2026-11-23' });
    // Already the 23rd in Auckland.
    expect(storedEventBounds(T0, 'Pacific/Auckland')).toEqual({ endsFrom: '2026-10-22', startsBefore: '2026-11-24' });
  });

  it('an event that ended before today is not returned', async () => {
    const db = makeD1();
    await createCalendar(db, { id: 'cal-1', kind: 'google', source: 'alex@example.com', label: 'Alex' });
    await addEvents(db, [
      row('timed, ended 3 days ago', iso(T0 - 3 * DAY - HOUR), iso(T0 - 3 * DAY), false),
      row('timed, ended last month', iso(T0 - 30 * DAY - HOUR), iso(T0 - 30 * DAY), false),
      row('all-day, ended 3 days ago', dateOf(T0 - 5 * DAY), dateOf(T0 - 3 * DAY), true),
      row('all-day, ended last month', dateOf(T0 - 31 * DAY), dateOf(T0 - 30 * DAY), true),
      row('timed, today', iso(T0 + HOUR), iso(T0 + 2 * HOUR), false),
      row('timed, in 3 weeks', iso(T0 + 21 * DAY), iso(T0 + 21 * DAY + HOUR), false),
      row('all-day, today', dateOf(T0), dateOf(T0 + DAY), true),
      row('all-day, in 3 weeks', dateOf(T0 + 21 * DAY), dateOf(T0 + 22 * DAY), true),
      row('timed, began months ago and still running', iso(T0 - 90 * DAY), iso(T0 + 90 * DAY), false),
      row('all-day, began months ago and still running', dateOf(T0 - 90 * DAY), dateOf(T0 + 90 * DAY), true),
      row('timed, starts after the window', iso(T0 + 40 * DAY), iso(T0 + 40 * DAY + HOUR), false),
      row('all-day, starts after the window', dateOf(T0 + 40 * DAY), dateOf(T0 + 41 * DAY), true),
    ]);

    const events = await listEventsInRange(db, storedEventBounds(T0, 'America/Los_Angeles'));

    expect(events.map((e) => e.title).sort()).toEqual([
      'all-day, began months ago and still running', 'all-day, in 3 weeks', 'all-day, today',
      'timed, began months ago and still running', 'timed, in 3 weeks', 'timed, today',
    ]);
  });

  it('hands back whole events, with the people parsed', async () => {
    const db = makeD1();
    await createCalendar(db, { id: 'cal-1', kind: 'google', source: 'alex@example.com', label: 'Alex' });
    const event = { ...row('e1', iso(T0 + HOUR), iso(T0 + 2 * HOUR), false), location: 'Somewhere', busy: 1, people: ['p-alex', 'p-sam'], pending: 1 };
    await addEvents(db, [event]);

    expect(await listEventsInRange(db, storedEventBounds(T0, 'America/Los_Angeles'))).toEqual([event]);
  });

  // The read is allowed to return more than the state shows (the state does the exact test) but
  // never less. The state itself is the judge: whatever it shows from every stored event, it must
  // show the same from what the read returns, in every zone from UTC-12 to UTC+14, with events
  // starting and ending at every hour round both edges of the window.
  describe.each(ZONES)('in %s', (tz) => {
    it('misses nothing the display state would show, and still leaves most of the table out', async () => {
      const db = makeD1();
      await createCalendar(db, { id: 'cal-1', kind: 'google', source: 'alex@example.com', label: 'Alex' });
      const all = spread();
      await addEvents(db, all);
      const state = (events: EventRow[]) =>
        buildDisplayState({
          now: T0, settings: { ...structuredClone(DEFAULT_SETTINGS), timezone: tz }, people: [], events, calendars: [calendar],
          weather: null, notes: [], photos: [], version: 'test',
        }).events;

      const read = await listEventsInRange(db, storedEventBounds(T0, tz));

      const shown = state(all);
      expect(shown.length).toBeGreaterThan(500); // the check has something to check
      expect(state(read)).toEqual(shown);
      expect(read.length).toBeLessThan(all.length * 0.5);
      expect(read.length).toBeLessThan(shown.length + 150); // not far beyond the window: a day or two of extras
    });
  });
});
