import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCalendar, createNote, createPerson } from '../src/db/repos';
import type { CalendarRow, EventRow, NoteRow, PhotoRow } from '../src/db/rows';
import { DEFAULT_SETTINGS, getSettings, setSetting, type Settings } from '../src/db/settings';
import { buildDisplayState, FILMING_MS } from '../src/display/state';
import type { DisplayState, Person } from '../src/shared/types';
import { WINDOW_DAYS } from '../src/shared/window';
import { getWeather } from '../src/weather/openMeteo';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';

const LA = 'America/Los_Angeles';
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7). Daylight time ends on 2026-11-01.
const T0 = Date.UTC(2026, 9, 22, 21, 10);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms: number): string => new Date(ms).toISOString();

const ALEX: Person = { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946', sort: 0 };
const SAM: Person = { id: 'p-sam', name: 'Sam', initial: 'S', color: '#457b9d', sort: 1 };

// ---- fixtures for buildDisplayState ----

type Input = Parameters<typeof buildDisplayState>[0];

const settings = (over: Partial<Settings> = {}): Settings => ({ ...structuredClone(DEFAULT_SETTINGS), timezone: LA, ...over });

const calendar = (over: Partial<CalendarRow> = {}): CalendarRow => ({
  id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: 'p-alex',
  role: 'events', writable: 0, displayMode: 'full', lastOkAt: iso(T0 - MINUTE), failingSince: null, lastError: null,
  ...over,
});

const filmingCalendar = (over: Partial<CalendarRow> = {}): CalendarRow =>
  calendar({ id: 'cal-demo', source: 'demo@example.com', label: 'Filming', personId: null, role: 'filming', ...over });

/** A timed event whose title is its id, so tests can say which events came through. */
const event = (eventId: string, start: string, end: string, over: Partial<EventRow> = {}): EventRow => ({
  calendarId: 'cal-alex', eventId, start, end, allDay: 0, title: eventId, location: 'Somewhere', busy: 0,
  people: [], pending: 0, updatedAt: iso(T0),
  ...over,
});

const allDay = (eventId: string, start: string, end: string, over: Partial<EventRow> = {}): EventRow =>
  event(eventId, start, end, { allDay: 1, ...over });

const note = (id: string, over: Partial<NoteRow> = {}): NoteRow => ({
  id, text: `note ${id}`, author: 'Alex', createdAt: iso(T0 - HOUR), expiresAt: null, dismissedAt: null, doneAt: null, doneBy: null, ...over,
});

const photo = (id: string, source: PhotoRow['source'], over: object = {}) => ({
  id, url: `/api/display/photos/${id}`, caption: `caption ${id}`, width: 1280, height: 800, source, ...over,
});

const input = (over: Partial<Input> = {}): Input => ({
  now: T0, settings: settings(), people: [ALEX, SAM], events: [], calendars: [calendar()],
  weather: null, notes: [], photos: [], version: '1.2.3',
  ...over,
});

const build = (over: Partial<Input> = {}): DisplayState => buildDisplayState(input(over));
const titles = (state: DisplayState): (string | null)[] => state.events.map((e) => e.title);
const filmingFor = (ms: number): Partial<Settings> => ({ filmingUntil: iso(ms), filmingNames: ['Alex'] });

describe('buildDisplayState', () => {
  it('stamps the server time and version, and carries the weather and config', () => {
    const weather = {
      tempF: 58, code: 3, label: 'Cloudy', icon: 'cloudy', highF: 63, lowF: 51, precipNote: null, fetchedAt: iso(T0),
    } as const;
    const s = settings({ idle: { homeAfterMs: 1, photoAfterMs: 2 } });

    const state = build({ settings: s, weather });

    expect(state.serverTime).toBe(iso(T0));
    expect(state.version).toBe('1.2.3');
    expect(state.weather).toEqual(weather);
    expect(state.config).toEqual({ timezone: LA, idle: { homeAfterMs: 1, photoAfterMs: 2 }, brightness: s.brightness, filming: false });
    expect(state.people).toEqual([ALEX, SAM]);
  });

  describe('events', () => {
    it('includes today through +30d only', () => {
      const events = [
        // Timed. Today is 2026-10-22 in Los Angeles; the window starts at 07:00Z.
        event('yesterday', '2026-10-21T17:00:00.000Z', '2026-10-21T18:00:00.000Z'),
        event('ends-at-midnight', '2026-10-22T06:00:00.000Z', '2026-10-22T07:00:00.000Z'),
        event('running-from-yesterday', '2026-10-22T05:00:00.000Z', '2026-10-22T10:00:00.000Z'),
        event('earlier-today', '2026-10-22T15:00:00.000Z', '2026-10-22T16:00:00.000Z'),
        // The last day is 2026-11-21. Clocks went back on 11-01, so its midnight ending is 08:00Z, not 07:00Z.
        event('day-30', '2026-11-21T18:00:00.000Z', '2026-11-21T19:00:00.000Z'),
        event('day-30-late', '2026-11-22T07:30:00.000Z', '2026-11-22T07:45:00.000Z'),
        event('starts-at-end', '2026-11-22T08:00:00.000Z', '2026-11-22T09:00:00.000Z'),
        event('day-31', '2026-11-22T18:00:00.000Z', '2026-11-22T19:00:00.000Z'),
        // All-day: dates, with the end exclusive.
        allDay('all-day-ended-yesterday', '2026-10-21', '2026-10-22'),
        allDay('all-day-through-today', '2026-10-21', '2026-10-23'),
        allDay('all-day-30', '2026-11-21', '2026-11-22'),
        allDay('all-day-31', '2026-11-22', '2026-11-23'),
        allDay('all-day-spans-the-end', '2026-11-21', '2026-11-25'),
      ];

      const state = build({ events });

      expect(titles(state).sort()).toEqual([
        'all-day-30', 'all-day-spans-the-end', 'all-day-through-today', 'day-30', 'day-30-late',
        'earlier-today', 'running-from-yesterday',
      ]);
    });

    it('ends on the day WINDOW_DAYS after today, the day the Month view stops knowing', () => {
      const plusDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
      const today = '2026-10-22';
      const events = [
        allDay('last-day', plusDays(today, WINDOW_DAYS), plusDays(today, WINDOW_DAYS + 1)),
        allDay('day-after', plusDays(today, WINDOW_DAYS + 1), plusDays(today, WINDOW_DAYS + 2)),
      ];

      expect(titles(build({ events }))).toEqual(['last-day']);
    });

    it('reads today in the settings time zone', () => {
      // 03:00 on 2026-10-22 in Los Angeles is 23:00 the same day in Auckland. At T0 it is already the 23rd there,
      // so this is yesterday's event in Auckland and today's in Los Angeles.
      const events = [event('late-night', '2026-10-22T10:00:00.000Z', '2026-10-22T10:30:00.000Z')];

      expect(titles(build({ events }))).toEqual(['late-night']);
      expect(titles(build({ events, settings: settings({ timezone: 'Pacific/Auckland' }) }))).toEqual([]);
    });

    it('lists all-day events first on their day, then by start, whatever order they arrive in', () => {
      const events = [
        event('tomorrow-8am', '2026-10-23T15:00:00.000Z', '2026-10-23T16:00:00.000Z'),
        event('today-10am', '2026-10-22T17:00:00.000Z', '2026-10-22T18:00:00.000Z'),
        allDay('all-day-today', '2026-10-22', '2026-10-23'),
        event('today-9am', '2026-10-22T16:00:00.000Z', '2026-10-22T17:00:00.000Z'),
        allDay('trip', '2026-10-21', '2026-10-24'),
        // 7pm today in Los Angeles is already tomorrow in UTC; it still belongs to today.
        event('today-7pm', '2026-10-23T02:00:00.000Z', '2026-10-23T03:00:00.000Z'),
        allDay('all-day-tomorrow', '2026-10-23', '2026-10-24'),
      ];
      const order = ['trip', 'all-day-today', 'today-9am', 'today-10am', 'today-7pm', 'all-day-tomorrow', 'tomorrow-8am'];

      expect(titles(build({ events }))).toEqual(order);
      expect(titles(build({ events: [...events].reverse() }))).toEqual(order);
    });

    it('converts the flags to booleans and keeps all-day dates as they are', () => {
      const events = [allDay('holiday', '2026-10-22', '2026-10-23', { pending: 1, people: ['p-alex', 'p-sam'] })];

      const [e] = build({ events }).events;

      expect(e).toMatchObject({
        title: 'holiday', start: '2026-10-22', end: '2026-10-23', allDay: true, busy: false, pending: true,
        location: 'Somewhere', people: ['p-alex', 'p-sam'],
      });
    });

    it('busy events carry no title or location', () => {
      const events = [
        event('plain', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'),
        // The sync masked this one, because it is private.
        event('private', '2026-10-22T21:00:00.000Z', '2026-10-22T22:00:00.000Z', { busy: 1, title: null, location: null }),
        // A row stored before the calendar went to busy mode still has its title: the mode applies at read time.
        event('from-busy-calendar', '2026-10-22T22:00:00.000Z', '2026-10-22T23:00:00.000Z', { calendarId: 'cal-sam' }),
        // A busy flag wins over a title that should not be there.
        event('flag-with-title', '2026-10-22T23:00:00.000Z', '2026-10-23T00:00:00.000Z', { busy: 1 }),
      ];
      const calendars = [calendar(), calendar({ id: 'cal-sam', displayMode: 'busy' })];

      const state = build({ events, calendars });

      const byStart = state.events.map(({ title, location, busy }) => ({ title, location, busy }));
      expect(byStart).toEqual([
        { title: 'plain', location: 'Somewhere', busy: false },
        { title: null, location: null, busy: true },
        { title: null, location: null, busy: true },
        { title: null, location: null, busy: true },
      ]);
      expect(JSON.stringify(state)).not.toContain('from-busy-calendar');
      expect(JSON.stringify(state)).not.toContain('flag-with-title');
    });

    it('never shows events of a hidden calendar, even ones synced before it was hidden', () => {
      const events = [
        event('kept', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'),
        event('hidden-one', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { calendarId: 'cal-hidden' }),
      ];
      const calendars = [calendar(), calendar({ id: 'cal-hidden', displayMode: 'hidden' })];

      expect(titles(build({ events, calendars }))).toEqual(['kept']);
    });

    it('drops events whose calendar is unknown', () => {
      const events = [event('orphan', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { calendarId: 'cal-gone' })];

      expect(build({ events }).events).toEqual([]);
    });

    it('leaves out the filming calendar when not filming', () => {
      const events = [
        event('real', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'),
        event('made-up', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { calendarId: 'cal-demo' }),
      ];
      const calendars = [calendar(), filmingCalendar()];
      // Not set, and a filming window that ended a minute ago.
      for (const filmingUntil of [null, iso(T0 - MINUTE)]) {
        expect(titles(build({ events, calendars, settings: settings({ filmingUntil }) }))).toEqual(['real']);
      }
    });

    it('gives events ids that are stable, distinct per calendar, and hide the calendar and event ids', () => {
      const events = [
        event('evt-abc123', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'),
        event('evt-abc123', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { calendarId: 'cal-sam' }),
      ];
      const calendars = [calendar(), calendar({ id: 'cal-sam' })];

      const ids = build({ events, calendars }).events.map((e) => e.id);

      expect(new Set(ids).size).toBe(2);
      expect(build({ events, calendars }).events.map((e) => e.id)).toEqual(ids);
      for (const id of ids) {
        expect(id).toMatch(/^[0-9a-z]{4,}$/);
        expect(id).not.toContain('cal-');
        expect(id).not.toContain('abc123');
      }
    });

    it('says nothing about where a calendar comes from', () => {
      const calendars = [calendar({ source: 'https://feeds.example.com/private-token-123/basic.ics', kind: 'ics' })];
      const events = [event('e', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z')];

      const text = JSON.stringify(build({ events, calendars }));

      expect(text).not.toContain('private-token-123');
      expect(text).not.toContain('example.com');
    });
  });

  describe('filming mode', () => {
    const events = [
      event('real', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { people: ['p-alex'] }),
      event('made-up', '2026-10-22T22:00:00.000Z', '2026-10-22T23:00:00.000Z', {
        calendarId: 'cal-demo', people: ['p-alex', 'p-sam'], location: '12 Imaginary Rd',
      }),
    ];
    const calendars = [calendar(), filmingCalendar()];
    const photos = [photo('u1', 'upload'), photo('d1', 'demo'), photo('m1', 'email'), photo('d2', 'demo')];
    const filming = settings(filmingFor(T0 + HOUR));

    it('filming mode keeps only the filming calendar and demo photos', () => {
      const state = build({ settings: filming, events, calendars, photos });

      expect(state.config.filming).toBe(true);
      expect(titles(state)).toEqual(['made-up']);
      expect(state.photos.map((p) => p.id)).toEqual(['d1', 'd2']);
    });

    it('filming mode nulls locations and captions', () => {
      const withEverything = [...events, event('made-up-2', '2026-10-22T23:00:00.000Z', '2026-10-23T00:00:00.000Z', { calendarId: 'cal-demo' })];

      const state = build({ settings: filming, events: withEverything, calendars, photos });

      expect(state.events.length).toBeGreaterThan(0);
      expect(state.events.every((e) => e.location === null)).toBe(true);
      expect(state.photos.length).toBeGreaterThan(0);
      expect(state.photos.every((p) => p.caption === null)).toBe(true);
      // Outside filming mode both are kept.
      const normal = build({ events, calendars, photos });
      expect(normal.events[0]!.location).toBe('Somewhere');
      expect(normal.photos[0]!.caption).toBe('caption u1');
    });

    it('shows only the people named in filmingNames, and strips the others from events', () => {
      const state = build({ settings: filming, events, calendars });

      expect(state.people).toEqual([ALEX]);
      expect(state.events[0]!.people).toEqual(['p-alex']);
    });

    it('shows nobody when filmingNames is empty, and matches names exactly', () => {
      for (const filmingNames of [[], ['alex'], ['Alex Smith']]) {
        const state = build({ settings: settings({ filmingUntil: iso(T0 + HOUR), filmingNames }), events, calendars });
        expect(state.people).toEqual([]);
        expect(state.events[0]!.people).toEqual([]);
      }
    });

    it('keeps people as they are outside filming mode', () => {
      const state = build({ events, calendars, settings: settings({ filmingNames: ['Alex'] }) });

      expect(state.people).toEqual([ALEX, SAM]);
      expect(state.events[0]!.people).toEqual(['p-alex']);
    });

    it('hides notes written before filming began, and keeps later ones', () => {
      const began = T0 + HOUR - FILMING_MS;
      const notes = [
        note('before', { createdAt: iso(began - 1) }),
        note('at-start', { createdAt: iso(began) }),
        note('during', { createdAt: iso(T0) }),
        note('garbled', { createdAt: 'not a date' }),
      ];

      const state = build({ settings: filming, notes });

      expect(state.notes.map((n) => n.id)).toEqual(['at-start', 'during']);
      // All of them are shown when not filming.
      expect(build({ notes }).notes.map((n) => n.id)).toEqual(['before', 'at-start', 'during', 'garbled']);
    });

    it('blanks the author of every note while filming, and keeps the text', () => {
      const notes = [
        note('mine', { text: 'Bring snacks', author: 'alex', createdAt: iso(T0) }),
        note('theirs', { text: 'Back at six', author: 'sam', createdAt: iso(T0) }),
      ];

      const during = build({ settings: filming, notes });
      expect(during.notes.map((n) => [n.text, n.author])).toEqual([['Bring snacks', ''], ['Back at six', '']]);

      // Outside filming mode the authors are shown as before.
      expect(build({ notes }).notes.map((n) => n.author)).toEqual(['alex', 'sam']);
    });

    it('hides who did a done note while filming', () => {
      const notes = [note('done', { createdAt: iso(T0), doneAt: iso(T0 - MINUTE), doneBy: 'Jordan' })];

      const state = build({ settings: filming, notes });

      expect(state.notes).toHaveLength(1);
      expect(state.notes[0]).toMatchObject({ author: '', doneBy: null, doneAt: iso(T0 - MINUTE) });
      expect(JSON.stringify(state)).not.toContain('Jordan');
    });

    it('is on until filmingUntil and off from then on', () => {
      const s = settings(filmingFor(T0 + FILMING_MS));

      expect(build({ settings: s, now: T0 + FILMING_MS - 1 }).config.filming).toBe(true);
      expect(build({ settings: s, now: T0 + FILMING_MS }).config.filming).toBe(false);
      expect(build({ settings: s, now: T0 + FILMING_MS + 1 }).config.filming).toBe(false);
      expect(build({ settings: settings({ filmingUntil: null }) }).config.filming).toBe(false);
    });

    it('only the filming calendars count toward lastSyncOkAt', () => {
      const calendarsWithSync = [
        calendar({ lastOkAt: iso(T0 - 5 * MINUTE) }),
        filmingCalendar({ lastOkAt: iso(T0 - 2 * MINUTE) }),
      ];

      expect(build({ settings: filming, calendars: calendarsWithSync }).lastSyncOkAt).toBe(iso(T0 - 2 * MINUTE));
      expect(build({ calendars: calendarsWithSync }).lastSyncOkAt).toBe(iso(T0 - 5 * MINUTE));
    });
  });

  describe('notes', () => {
    it('drops dismissed notes and notes that have expired, keeping the rest in order', () => {
      const notes = [
        note('open'),
        note('dismissed', { dismissedAt: iso(T0 - MINUTE) }),
        note('expired', { expiresAt: iso(T0 - 1) }),
        note('expires-now', { expiresAt: iso(T0) }),
        note('expires-later', { expiresAt: iso(T0 + 1) }),
        note('another'),
      ];

      const state = build({ notes });

      expect(state.notes.map((n) => n.id)).toEqual(['open', 'expires-later', 'another']);
      expect(state.notes[0]).toEqual({ id: 'open', text: 'note open', author: 'Alex', createdAt: iso(T0 - HOUR), doneAt: null, doneBy: null });
    });

    it('carries when a note was done and by whom, and drops it after the done window', () => {
      const notes = [
        note('done', { doneAt: iso(T0 - 2 * HOUR), doneBy: 'Alex', expiresAt: iso(T0 - HOUR) }),
        note('stale', { doneAt: iso(T0 - 25 * HOUR), doneBy: 'Alex', expiresAt: null }),
      ];

      const state = build({ notes });

      expect(state.notes.map((n) => n.id)).toEqual(['done']);
      expect(state.notes[0]).toMatchObject({ doneAt: iso(T0 - 2 * HOUR), doneBy: 'Alex' });
    });

    it('keeps the order it is given, with done notes where the repo put them', () => {
      const notes = [note('new-1'), note('done-1', { doneAt: iso(T0 - HOUR), doneBy: 'Sam' }), note('new-2')];

      expect(build({ notes }).notes.map((n) => n.id)).toEqual(['new-1', 'done-1', 'new-2']);
    });
  });

  describe('photos', () => {
    it('hands over id, url, caption and size, and not where the photo came from', () => {
      const state = build({ photos: [photo('p1', 'email', { width: 800, height: 600 })] });

      expect(state.photos).toEqual([{ id: 'p1', url: '/api/display/photos/p1', caption: 'caption p1', width: 800, height: 600 }]);
    });
  });

  describe('lastSyncOkAt', () => {
    const oldest = iso(T0 - 20 * MINUTE);

    it('is the oldest successful sync among the calendars on screen', () => {
      const calendars = [
        calendar({ id: 'a', lastOkAt: iso(T0 - MINUTE) }),
        calendar({ id: 'b', lastOkAt: oldest }),
        calendar({ id: 'c', lastOkAt: iso(T0 - 5 * MINUTE) }),
      ];

      expect(build({ calendars }).lastSyncOkAt).toBe(oldest);
    });

    it('is null when a calendar on screen has never synced, or when none is on screen', () => {
      expect(build({ calendars: [calendar(), calendar({ id: 'b', lastOkAt: null })] }).lastSyncOkAt).toBeNull();
      expect(build({ calendars: [] }).lastSyncOkAt).toBeNull();
      expect(build({ calendars: [filmingCalendar()] }).lastSyncOkAt).toBeNull();
    });

    it('ignores hidden calendars, and the filming calendar when not filming', () => {
      const calendars = [
        calendar({ lastOkAt: iso(T0 - MINUTE) }),
        calendar({ id: 'hidden', displayMode: 'hidden', lastOkAt: null }),
        filmingCalendar({ lastOkAt: oldest }),
      ];

      expect(build({ calendars }).lastSyncOkAt).toBe(iso(T0 - MINUTE));
    });

    it('counts a busy-mode calendar, which is still on screen', () => {
      const calendars = [calendar({ lastOkAt: iso(T0 - MINUTE) }), calendar({ id: 'busy', displayMode: 'busy', lastOkAt: oldest })];

      expect(build({ calendars }).lastSyncOkAt).toBe(oldest);
    });
  });
});

// ---- the endpoints ----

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
  vi.unstubAllGlobals();
});

const VERSION = '9.9.9-test';

/** A fresh database with a paired frame, a person and a calendar, and the app wired to it. */
async function setup() {
  const db = makeD1();
  const env = accessEnv(db, { APP_VERSION: VERSION });
  const app = createApp({ accessKey: access.getKey });
  const frame = await addDevice(db);
  await createPerson(db, { id: ALEX.id, name: ALEX.name, initial: ALEX.initial, color: ALEX.color });
  await createPerson(db, { id: SAM.id, name: SAM.name, initial: SAM.initial, color: SAM.color, sort: 1 });
  await createCalendar(db, { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: ALEX.id });
  await db.prepare('UPDATE calendars SET last_ok_at = ? WHERE id = ?').bind(iso(T0 - MINUTE), 'cal-alex').run();

  const getState = (headers: Record<string, string> = {}, cookie: string | null = frame.cookie) =>
    app.request('/api/display/state', { headers: { ...(cookie ? { cookie } : {}), ...headers } }, env);
  const state = async (): Promise<DisplayState> => (await getState()).json() as Promise<DisplayState>;
  const filming = async (body: unknown) =>
    app.request(
      '/api/app/filming',
      {
        method: 'POST',
        headers: { ...(await access.headers()), 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    );
  return { db, env, app, frame, getState, state, filming };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function addEvent(db: D1Database, row: EventRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO events (calendar_id, event_id, start, end, all_day, title, location, busy, people, pending, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.calendarId, row.eventId, row.start, row.end, row.allDay, row.title, row.location, row.busy,
      JSON.stringify(row.people), row.pending, row.updatedAt,
    )
    .run();
}

async function addPhoto(db: D1Database, id: string, over: Partial<PhotoRow> = {}): Promise<void> {
  const p = {
    r2Key: `photos/${id}.jpg`, source: 'upload', sender: null, width: 1280, height: 800, bytes: 100_000, addedAt: iso(T0), hidden: 0,
    ...over,
  };
  await db
    .prepare('INSERT INTO photos (id, r2_key, source, sender, width, height, bytes, added_at, hidden) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(id, p.r2Key, p.source, p.sender, p.width, p.height, p.bytes, p.addedAt, p.hidden)
    .run();
}

/** A calendar for filming, with one made-up event. */
async function addFilmingCalendar(db: D1Database): Promise<void> {
  await createCalendar(db, { id: 'cal-demo', kind: 'google', source: 'demo@example.com', label: 'Filming', role: 'filming' });
  await addEvent(db, event('demo-1', '2026-10-22T22:00:00.000Z', '2026-10-22T23:00:00.000Z', { calendarId: 'cal-demo', location: '12 Imaginary Rd' }));
}

describe('GET /api/display/state', () => {
  it('401 without device cookie', async () => {
    const { getState } = await setup();

    const none = await getState({}, null);
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'unpaired' });

    expect((await getState({}, 'hb_device=not-a-real-token')).status).toBe(401);
  });

  it('401 for a revoked frame', async () => {
    const { db, getState, frame } = await setup();
    await db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').bind(iso(T0), frame.id).run();

    expect((await getState()).status).toBe(401);
  });

  it('answers with the state, an ETag, and no-store', async () => {
    const { db, getState } = await setup();
    await addEvent(db, event('e1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { people: ['p-alex'] }));
    await db.prepare("INSERT INTO notes (id, text, author, created_at) VALUES ('n1', 'Milk', 'Alex', ?)").bind(iso(T0 - HOUR)).run();

    const res = await getState();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/);
    const body = (await res.json()) as DisplayState;
    expect(body).toEqual({
      serverTime: iso(T0),
      version: VERSION,
      people: [ALEX, SAM],
      events: [{
        id: expect.stringMatching(/^[0-9a-z]+$/), title: 'e1', start: '2026-10-22T20:00:00.000Z', end: '2026-10-22T21:00:00.000Z',
        allDay: false, location: 'Somewhere', people: ['p-alex'], busy: false, pending: false,
      }],
      weather: null,
      notes: [{ id: 'n1', text: 'Milk', author: 'Alex', createdAt: iso(T0 - HOUR), doneAt: null, doneBy: null }],
      photos: [],
      config: {
        timezone: LA, idle: DEFAULT_SETTINGS.idle, brightness: DEFAULT_SETTINGS.brightness, filming: false,
      },
      lastSyncOkAt: iso(T0 - MINUTE),
    });
  });

  it('never sends a calendar source or an email', async () => {
    const { db, getState } = await setup();
    await createCalendar(db, { id: 'cal-feed', kind: 'ics', source: 'https://feeds.example.com/secret-token-9/basic.ics', label: 'School' });
    await addEvent(db, event('e1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', { calendarId: 'cal-feed' }));

    const text = await (await getState()).text();

    expect(text).toContain('"e1"');
    expect(text).not.toContain('secret-token-9');
    expect(text).not.toContain('example.com');
  });

  it('etag stable across serverTime changes', async () => {
    const { db, getState } = await setup();
    await addEvent(db, event('e1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'));
    const first = await getState();

    vi.setSystemTime(T0 + 31_000);
    const second = await getState();

    expect(((await first.json()) as DisplayState).serverTime).toBe(iso(T0));
    expect(((await second.json()) as DisplayState).serverTime).toBe(iso(T0 + 31_000));
    expect(first.headers.get('etag')).toBeTruthy();
    expect(second.headers.get('etag')).toBe(first.headers.get('etag'));
  });

  it('the etag changes when anything on the screen changes', async () => {
    const { db, getState, filming } = await setup();
    const etagOf = async () => (await getState()).headers.get('etag');
    const seen = [await etagOf()];

    await addEvent(db, event('e1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'));
    seen.push(await etagOf());
    await db.prepare("INSERT INTO notes (id, text, author, created_at) VALUES ('n1', 'Milk', 'Alex', ?)").bind(iso(T0)).run();
    seen.push(await etagOf());
    await db.prepare("UPDATE events SET title = 'Dentist'").run();
    seen.push(await etagOf());
    await filming({ on: true });
    seen.push(await etagOf());

    expect(new Set(seen).size).toBe(seen.length);
  });

  it('304 on matching If-None-Match', async () => {
    const { getState } = await setup();
    const etag = (await getState()).headers.get('etag')!;

    vi.setSystemTime(T0 + 30_000);
    const res = await getState({ 'if-none-match': etag });

    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('etag')).toBe(etag);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 200 to an If-None-Match that does not match, and 304 to the other ways of matching', async () => {
    const { getState } = await setup();
    const etag = (await getState()).headers.get('etag')!;

    expect((await getState({ 'if-none-match': '"0000"' })).status).toBe(200);
    expect((await getState({ 'if-none-match': '' })).status).toBe(200);
    expect((await getState({ 'if-none-match': `W/${etag}` })).status).toBe(304);
    expect((await getState({ 'if-none-match': `"0000", ${etag}` })).status).toBe(304);
    expect((await getState({ 'if-none-match': '*' })).status).toBe(304);
  });

  it('a 304 still renews the device cookie', async () => {
    const { db, getState, frame } = await setup();
    const etag = (await getState()).headers.get('etag')!;
    // The first request wrote last_seen_at, so a poll 30 s later would not renew. A minute later it does.
    vi.setSystemTime(T0 + 30_000);
    expect((await getState({ 'if-none-match': etag })).headers.get('set-cookie')).toBeNull();
    vi.setSystemTime(T0 + 2 * MINUTE);

    const res = await getState({ 'if-none-match': etag });

    expect(res.status).toBe(304);
    expect(res.headers.get('set-cookie')).toMatch(new RegExp(`^hb_device=${frame.token};`));
    expect(
      (await db.prepare('SELECT last_seen_at FROM devices WHERE id = ?').bind(frame.id).first<{ last_seen_at: string }>())!.last_seen_at,
    ).toBe(iso(T0 + 2 * MINUTE));
  });

  describe('weather', () => {
    const LOC = { lat: 12.34, lon: 56.78 };
    const forecast = {
      current: { temperature_2m: 58.4, weather_code: 3 },
      daily: { temperature_2m_max: [63.2], temperature_2m_min: [51.1] },
      hourly: { time: [], precipitation_probability: [], weather_code: [] },
    };

    async function withLocation({ db }: Ctx) {
      await setSetting(db, 'location', LOC);
    }

    it('comes from the cache, and the request never goes out to fetch it', async () => {
      const ctx = await setup();
      await withLocation(ctx);
      const fetchImpl = vi.fn(async () => new Response(JSON.stringify(forecast)));
      await getWeather(ctx.db, LOC, LA, { fetchImpl, now: () => T0 - 45 * MINUTE }); // cached, and no longer fresh
      const outbound = vi.fn(async () => { throw new Error('the state route must not fetch'); });
      vi.stubGlobal('fetch', outbound);

      const state = await ctx.state();

      expect(outbound).not.toHaveBeenCalled();
      expect(state.weather).toMatchObject({ tempF: 58, label: 'Cloudy', highF: 63, lowF: 51 });
    });

    it('is null, again without fetching, when nothing is cached', async () => {
      const ctx = await setup();
      await withLocation(ctx);
      const outbound = vi.fn(async () => { throw new Error('the state route must not fetch'); });
      vi.stubGlobal('fetch', outbound);

      expect((await ctx.state()).weather).toBeNull();
      expect(outbound).not.toHaveBeenCalled();
    });
  });

  describe('events and calendars', () => {
    it('applies a calendar mode change before the next sync', async () => {
      const { db, state } = await setup();
      await addEvent(db, event('e1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'));
      expect((await state()).events[0]).toMatchObject({ title: 'e1', location: 'Somewhere', busy: false });

      await db.prepare("UPDATE calendars SET display_mode = 'busy'").run();
      expect((await state()).events[0]).toMatchObject({ title: null, location: null, busy: true });

      await db.prepare("UPDATE calendars SET display_mode = 'hidden'").run();
      expect((await state()).events).toEqual([]);
    });

    it('reads the time zone from the settings', async () => {
      const { db, state } = await setup();
      await addEvent(db, event('late-night', '2026-10-22T10:00:00.000Z', '2026-10-22T10:30:00.000Z'));
      expect((await state()).events).toHaveLength(1);

      await setSetting(db, 'timezone', 'Pacific/Auckland');

      const after = await state();
      expect(after.events).toEqual([]);
      expect(after.config.timezone).toBe('Pacific/Auckland');
    });
  });

  describe('photos', () => {
    it('lists visible photos newest first, with their url, and a caption on an emailed one', async () => {
      const { db, state } = await setup();
      await addPhoto(db, 'old', { addedAt: iso(T0 - 2 * HOUR), width: 800, height: 600 });
      await addPhoto(db, 'new', { addedAt: iso(T0 - HOUR), sender: 'sam@example.com', source: 'email' });
      await addPhoto(db, 'hidden', { addedAt: iso(T0), hidden: 1 });

      const { photos } = await state();

      expect(photos).toEqual([
        { id: 'new', url: '/api/display/photos/new', caption: 'sam', width: 1280, height: 800 },
        { id: 'old', url: '/api/display/photos/old', caption: null, width: 800, height: 600 },
      ]);
    });

    it('sends 200 photos at most', async () => {
      const { db, state } = await setup();
      for (let i = 0; i < 205; i++) await addPhoto(db, `p${String(i).padStart(3, '0')}`, { addedAt: iso(T0 - i * MINUTE) });

      const { photos } = await state();

      expect(photos).toHaveLength(200);
      expect(photos[0]!.id).toBe('p000');
      expect(photos[199]!.id).toBe('p199');
    });
  });

  describe('notes', () => {
    it('leaves out notes that were dismissed or have expired', async () => {
      const { db, state } = await setup();
      await createNote(db, { id: 'open', text: 'Milk', author: 'Alex', createdAt: iso(T0 - 3 * HOUR) });
      await createNote(db, { id: 'done', text: 'Bins', author: 'Sam', createdAt: iso(T0 - 2 * HOUR) });
      await db.prepare('UPDATE notes SET dismissed_at = ? WHERE id = ?').bind(iso(T0 - HOUR), 'done').run();
      await createNote(db, { id: 'old', text: 'Party', author: 'Sam', createdAt: iso(T0 - 5 * HOUR), expiresAt: iso(T0 - HOUR) });
      await createNote(db, { id: 'soon', text: 'Call Gran', author: 'Alex', createdAt: iso(T0 - HOUR), expiresAt: iso(T0 + HOUR) });

      const { notes } = await state();

      expect(notes.map((n) => n.id)).toEqual(['soon', 'open']); // newest first
    });
  });
});

describe('POST /api/app/filming', () => {
  const stored = async (db: D1Database) => (await getSettings(db)).filmingUntil;

  it('is behind Access', async () => {
    const { app, env, db } = await setup();

    const res = await app.request(
      '/api/app/filming',
      { method: 'POST', headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN }, body: JSON.stringify({ on: true }) },
      env,
    );

    expect(res.status).toBe(401);
    expect(await stored(db)).toBeNull();
  });

  it('on sets filmingUntil four hours ahead, and off clears it', async () => {
    const { db, filming } = await setup();

    const on = await filming({ on: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ filmingUntil: iso(T0 + 4 * HOUR) });
    expect(await stored(db)).toBe(iso(T0 + 4 * HOUR));

    const off = await filming({ on: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ filmingUntil: null });
    expect(await stored(db)).toBeNull();
  });

  it('turning it on again starts the four hours over', async () => {
    const { db, filming } = await setup();
    await filming({ on: true });

    vi.setSystemTime(T0 + HOUR);
    await filming({ on: true });

    expect(await stored(db)).toBe(iso(T0 + 5 * HOUR));
  });

  it.each([
    ['a string', { on: 'true' }],
    ['a number', { on: 1 }],
    ['null', { on: null }],
    ['missing', {}],
    ['an array body', [true]],
    ['a null body', null],
    ['not JSON', '{nope'],
    ['empty', ''],
  ])('refuses an `on` that is %s with 400, and changes nothing', async (_what, body) => {
    const { db, filming } = await setup();
    await filming({ on: true });

    const res = await filming(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'on must be true or false' });
    expect(await stored(db)).toBe(iso(T0 + 4 * HOUR));
  });
});

describe('Filming mode end to end', () => {
  it('filming expires after 4 hours', async () => {
    const { db, state, filming } = await setup();
    await addFilmingCalendar(db);
    await addEvent(db, event('real-1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'));
    expect((await state()).config.filming).toBe(false);

    await filming({ on: true });
    vi.setSystemTime(T0 + 4 * HOUR - 1);
    expect((await state()).config.filming).toBe(true);

    vi.setSystemTime(T0 + 4 * HOUR + 1);
    const after = await state();
    expect(after.config.filming).toBe(false);
    expect(after.events.map((e) => e.title)).not.toContain('demo-1');
  });

  it('turning it on swaps the display to the filming calendar, demo photos and the cleared names', async () => {
    const { db, state, filming } = await setup();
    await addFilmingCalendar(db);
    await addEvent(db, event('real-1', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z'));
    await addPhoto(db, 'family', { source: 'upload', addedAt: iso(T0) });
    await addPhoto(db, 'sample', { source: 'demo', addedAt: iso(T0 - HOUR) });
    await setSetting(db, 'filmingNames', ['Alex']);

    const before = await state();
    expect(before.events.map((e) => e.title)).toEqual(['real-1']);
    expect(before.photos.map((p) => p.id)).toEqual(['family', 'sample']);
    expect(before.people).toEqual([ALEX, SAM]);

    await filming({ on: true });
    const during = await state();

    expect(during.config.filming).toBe(true);
    expect(during.events.map((e) => [e.title, e.location])).toEqual([['demo-1', null]]);
    expect(during.photos.map((p) => p.id)).toEqual(['sample']);
    expect(during.people).toEqual([ALEX]);
    expect(during.lastSyncOkAt).toBeNull(); // the filming calendar has not synced

    await filming({ on: false });
    expect((await state()).events.map((e) => e.title)).toEqual(['real-1']);
  });

  describe('with a whole household in the database', () => {
    /** Every column that holds something a family would not want on camera, by table. */
    const SENSITIVE: Record<string, string[]> = {
      people: ['id', 'name'],
      calendars: ['id', 'source', 'label'],
      events: ['event_id', 'title', 'location'],
      photos: ['id', 'r2_key', 'sender'],
      notes: ['author', 'text'],
    };

    /** What is cleared for the camera. Everything else stored in SENSITIVE columns must stay off the screen. */
    const CLEARED = ['Alex', 'p-alex', 'Demo dinner', 'demo-photo-1', 'Bring snacks'];

    /** A household with people, calendars of every mode, events with titles and places, photos with senders, and notes. */
    async function seedHousehold(db: D1Database): Promise<void> {
      await createPerson(db, { id: 'p-jordan', name: 'Jordan', initial: 'J', color: '#2a9d8f', sort: 2 });
      const cals = [
        { id: 'cal-school', kind: 'ics', source: 'https://feeds.example.com/school-token-5/basic.ics', label: 'School Feed' },
        { id: 'cal-jordan', kind: 'google', source: 'jordan.k@example.com', label: 'Jordan Personal', personId: 'p-jordan', displayMode: 'busy' },
        { id: 'cal-hidden', kind: 'google', source: 'clinic@example.com', label: 'Clinic Visits', displayMode: 'hidden' },
        { id: 'cal-demo', kind: 'google', source: 'demo@example.com', label: 'Sample Shots', role: 'filming' },
      ] as const;
      for (const cal of cals) await createCalendar(db, cal);
      const rows: EventRow[] = [
        event('evt-ortho', '2026-10-22T20:00:00.000Z', '2026-10-22T21:00:00.000Z', {
          title: 'Orthodontist consult', location: '88 Birchwood Lane', people: ['p-alex', 'p-sam'],
        }),
        event('evt-parents', '2026-10-23T01:00:00.000Z', '2026-10-23T02:00:00.000Z', {
          calendarId: 'cal-school', title: 'Parent evening', location: 'Maple Elementary', people: ['p-sam'],
        }),
        event('evt-jordan', '2026-10-23T15:00:00.000Z', '2026-10-23T16:00:00.000Z', {
          calendarId: 'cal-jordan', title: 'Interview at Initech', location: '4 Cubicle Court', people: ['p-jordan'],
        }),
        event('evt-clinic', '2026-10-24T15:00:00.000Z', '2026-10-24T16:00:00.000Z', {
          calendarId: 'cal-hidden', title: 'Physio appointment', location: 'Riverside Clinic',
        }),
        event('evt-demo', '2026-10-22T22:00:00.000Z', '2026-10-22T23:00:00.000Z', {
          calendarId: 'cal-demo', title: 'Demo dinner', location: '12 Imaginary Rd', people: ['p-alex', 'p-sam', 'p-jordan'],
        }),
      ];
      for (const row of rows) await addEvent(db, row);
      await addPhoto(db, 'family-photo-7', { source: 'upload', sender: 'grandma@example.com', addedAt: iso(T0) });
      await addPhoto(db, 'emailed-photo-9', { source: 'email', sender: 'dad@example.com', addedAt: iso(T0 - HOUR) });
      await addPhoto(db, 'demo-photo-1', { source: 'demo', addedAt: iso(T0 - 2 * HOUR) });
      await createNote(db, { id: 'n-old', text: 'Pick up prescription', author: 'jordan.k', createdAt: iso(T0 - HOUR) });
      await setSetting(db, 'filmingNames', ['Alex']);
    }

    /** Distinct strings in the SENSITIVE columns, less those cleared for the camera. */
    async function secrets(db: D1Database): Promise<string[]> {
      const found = new Set<string>();
      for (const [table, columns] of Object.entries(SENSITIVE)) {
        const { results } = await db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all<Record<string, unknown>>();
        for (const row of results) for (const value of Object.values(row)) if (typeof value === 'string' && value) found.add(value);
      }
      return [...found].filter((value) => !CLEARED.includes(value));
    }

    it('shows nothing of it on camera but what is cleared', async () => {
      const { db, getState, filming } = await setup();
      await seedHousehold(db);
      await filming({ on: true });
      // Someone not in filmingNames leaves a note while filming. Its text may show; its author may not.
      vi.setSystemTime(T0 + HOUR);
      await createNote(db, { id: 'n-new', text: 'Bring snacks', author: 'sam', createdAt: iso(T0 + HOUR - MINUTE) });

      const res = await getState();
      const body = (await res.text()).toLowerCase();

      expect((JSON.parse(body) as DisplayState).config.filming).toBe(true);
      const forbidden = await secrets(db);
      expect(forbidden.length).toBeGreaterThan(20); // the seed has not quietly emptied
      expect(forbidden).toEqual(expect.arrayContaining(['Jordan', 'Orthodontist consult', '12 Imaginary Rd', 'sam', 'grandma@example.com']));
      expect(forbidden.filter((secret) => body.includes(secret.toLowerCase()))).toEqual([]);
      // And the cleared things are there, so the check above is not passing on an empty screen.
      for (const shown of CLEARED) expect(body).toContain(shown.toLowerCase());
    });

    it('shows the household as usual once filming is off', async () => {
      const { db, getState, filming } = await setup();
      await seedHousehold(db);
      await filming({ on: true });
      await filming({ on: false });

      const body = await (await getState()).text();

      for (const shown of ['Orthodontist consult', '88 Birchwood Lane', 'Parent evening', 'Jordan', 'jordan.k']) {
        expect(body).toContain(shown);
      }
      // The busy and hidden calendars still keep their secrets.
      expect(body).not.toContain('Interview at Initech');
      expect(body).not.toContain('Physio appointment');
    });
  });

  it('finds the demo photos even when 200 newer photos are not demo ones', async () => {
    const { db, state, filming } = await setup();
    for (let i = 0; i < 205; i++) await addPhoto(db, `family-${i}`, { addedAt: iso(T0 - i * MINUTE) });
    await addPhoto(db, 'sample', { source: 'demo', addedAt: iso(T0 - 10 * HOUR) }); // older than all 205
    await filming({ on: true });

    expect((await state()).photos.map((p) => p.id)).toEqual(['sample']);
  });
});
