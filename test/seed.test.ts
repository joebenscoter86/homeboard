import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listCalendars, listPeople } from '../src/db/repos';
import { DEFAULT_SETTINGS } from '../src/db/settings';
import { listEventsInRange } from '../src/display/queries';
import { buildDisplayState, storedEventBounds } from '../src/display/state';
import { layoutDays } from '../web/display/logic/layout';
// The seed script is plain ESM and runs under tsx; its pure half is tested here.
import { assertLocal, seedSql } from '../scripts/seed-dev.mjs';
import { makeD1 } from './helpers/d1';

const demo = JSON.parse(readFileSync(new URL('../seed/demo.json', import.meta.url), 'utf8'));
const LA = 'America/Los_Angeles';
const NOW = Date.parse('2026-10-22T14:00:00Z'); // Thursday 07:00 in Los Angeles
const photos = [
  { id: 'demo-landscape', r2Key: 'photos/demo-landscape.jpg', width: 1280, height: 800, bytes: 1234 },
  { id: 'demo-portrait', r2Key: 'photos/demo-portrait.jpg', width: 600, height: 800, bytes: 567 },
];

const seed = (db: D1Database, source = demo, now = NOW) => db.exec(seedSql(source, { now, tz: LA, photos }));

/** The state the fridge would get, in or out of Filming mode, from what the seed wrote. */
async function stateOf(db: D1Database, filming = false) {
  const settings = {
    ...DEFAULT_SETTINGS,
    filmingUntil: filming ? new Date(NOW + 3_600_000).toISOString() : null,
    filmingNames: ['Alex', 'Sam'],
  };
  const { results: notes } = await db.prepare('SELECT * FROM notes').all<Record<string, unknown>>();
  return buildDisplayState({
    now: NOW,
    settings,
    people: await listPeople(db),
    calendars: await listCalendars(db),
    events: await listEventsInRange(db, storedEventBounds(NOW, LA)),
    weather: null,
    notes: notes.map((n) => ({
      id: n.id as string, text: n.text as string, author: n.author as string, createdAt: n.created_at as string,
      expiresAt: n.expires_at as string | null, dismissedAt: n.dismissed_at as string | null,
      doneAt: n.done_at as string | null, doneBy: n.done_by as string | null,
    })),
    photos: [],
    version: 'test',
  });
}

const count = async (db: D1Database, table: string): Promise<number> =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe('seedSql', () => {
  it('loads Alex and Sam and two fictional calendars, one per role', async () => {
    const db = makeD1();
    await seed(db);

    const people = await listPeople(db);
    expect(people.map((p) => p.name)).toEqual(['Alex', 'Sam']);
    const calendars = await listCalendars(db);
    expect(calendars.map((c) => [c.role, c.source, c.kind])).toEqual([
      ['events', 'demo-family', 'ics'],
      ['filming', 'demo-filming', 'ics'],
    ]);
    expect(calendars.every((c) => c.writable === 0 && c.displayMode === 'full')).toBe(true);
  });

  it('gives each calendar the same events under separate ids, so the demo shows in both modes', async () => {
    const db = makeD1();
    await seed(db);

    const normal = await stateOf(db, false);
    const filming = await stateOf(db, true);

    expect(normal.events.length).toBeGreaterThan(10);
    expect(filming.events).toHaveLength(normal.events.length);
    const normalIds = new Set(normal.events.map((e) => e.id));
    expect(filming.events.every((e) => !normalIds.has(e.id))).toBe(true);
    expect(filming.config.filming).toBe(true);
  });

  it('marks both calendars as just synced, so the stamp reads fresh', async () => {
    const db = makeD1();
    await seed(db);

    expect((await stateOf(db, false)).lastSyncOkAt).toBe(new Date(NOW).toISOString());
    expect((await stateOf(db, true)).lastSyncOkAt).toBe(new Date(NOW).toISOString());
  });

  it('puts the sample events on today and the days after it, in the household zone', async () => {
    const db = makeD1();
    await seed(db);
    const { events } = await stateOf(db);

    const car = events.find((e) => e.title === 'Car in for service')!;
    expect(car.start).toBe('2026-10-22T16:00:00.000Z'); // 09:00 PDT, today
    expect(car.location).toBe('123 Example St');
    const trash = events.find((e) => e.title?.startsWith('Trash'))!;
    expect([trash.allDay, trash.start, trash.end]).toEqual([true, '2026-10-22', '2026-10-23']);
    const camping = events.find((e) => e.title === 'Camping trip')!;
    expect([camping.start, camping.end]).toEqual(['2026-10-23', '2026-10-26']);
  });

  it('moves with the day it is run on, and lands on the right wall time across a DST change', async () => {
    const db = makeD1();
    // Saturday 2026-10-31 07:00 PDT: the days after it cross the clocks going back on Sunday 11-01.
    await seed(db, demo, Date.parse('2026-10-31T14:00:00Z'));
    const now = Date.parse('2026-10-31T14:00:00Z');
    const rows = await listEventsInRange(db, storedEventBounds(now, LA));

    const market = rows.find((r) => r.title === 'Farmers market')!; // day 2 = Monday 11-02, 08:00 PST
    expect(market.start).toBe('2026-11-02T16:00:00.000Z');
    const soccer = rows.find((r) => r.title === 'Soccer practice')!;
    expect(soccer.start).toBe('2026-11-02T17:30:00.000Z');
  });

  it('has a busy event, one with a location, a three-day event and a day too full for its column', async () => {
    const db = makeD1();
    await seed(db);
    const { events, config } = await stateOf(db);

    expect(events.some((e) => e.busy && e.title === null && e.location === null)).toBe(true);
    expect(events.some((e) => e.location !== null)).toBe(true);
    const columns = layoutDays(events, { nowMs: NOW, tz: config.timezone, days: 3, maxPerDay: 6, filter: null });
    expect(columns.map((c) => c.more)).toEqual([0, 0, 2]); // the third day: the banner and seven events, so +2 more
    expect(columns[1]!.allDay.map((e) => e.title)).toEqual(['Camping trip']);
    expect(columns[2]!.allDay.map((e) => e.title)).toEqual(['Camping trip']);
  });

  it('seeds a fridge note that expires later, and the two demo photos with their real sizes', async () => {
    const db = makeD1();
    await seed(db);

    const state = await stateOf(db);
    expect(state.notes).toHaveLength(1);
    expect(state.notes[0]!.createdAt).toBe('2026-10-22T13:40:00.000Z');
    const { results } = await db.prepare('SELECT id, r2_key, source, width, height, bytes, hidden FROM photos ORDER BY id').all();
    expect(results).toEqual([
      { id: 'demo-landscape', r2_key: 'photos/demo-landscape.jpg', source: 'demo', width: 1280, height: 800, bytes: 1234, hidden: 0 },
      { id: 'demo-portrait', r2_key: 'photos/demo-portrait.jpg', source: 'demo', width: 600, height: 800, bytes: 567, hidden: 0 },
    ]);
  });

  it('can be run again: it replaces its own rows and nothing else', async () => {
    const db = makeD1();
    await db.prepare("INSERT INTO people (id, name, initial, color, sort) VALUES ('mine', 'Real Person', 'R', '#123456', 9)").run();
    await db.prepare("INSERT INTO notes (id, text, author, created_at) VALUES ('mine', 'keep me', 'me', '2026-10-22T00:00:00.000Z')").run();
    await seed(db);
    await db.prepare("UPDATE people SET name = 'Changed' WHERE id = 'demo-alex'").run();
    await db.prepare("DELETE FROM events WHERE event_id = 'demo-pilates'").run();
    const before = { people: await count(db, 'people'), events: await count(db, 'events'), photos: await count(db, 'photos') };

    await seed(db, demo, NOW + 3_600_000); // an hour later

    expect({ people: await count(db, 'people'), events: await count(db, 'events'), photos: await count(db, 'photos') })
      .toEqual({ ...before, events: before.events + 2 }); // the deleted event is back, in both calendars
    expect((await listPeople(db)).map((p) => p.name)).toEqual(['Alex', 'Sam', 'Real Person']);
    expect(await count(db, 'calendars')).toBe(2);
    expect(await count(db, 'notes')).toBe(2); // the demo note, once, and mine
    const mine = await db.prepare("SELECT text FROM notes WHERE id = 'mine'").first<{ text: string }>();
    expect(mine?.text).toBe('keep me');
  });

  it('keeps an apostrophe in a title', async () => {
    const db = makeD1();
    const odd = { ...demo, events: [{ key: 'x', day: 0, start: '09:00', end: '10:00', title: "Sam's \"big\" day; DROP TABLE people", people: ['demo-sam'] }] };

    await seed(db, odd);

    expect((await stateOf(db)).events[0]!.title).toBe("Sam's \"big\" day; DROP TABLE people");
    expect(await count(db, 'people')).toBe(2);
  });

  it('refuses an event for someone who is not in the seed', () => {
    const bad = { ...demo, events: [{ key: 'x', day: 0, start: '09:00', end: '10:00', title: 'X', people: ['nobody'] }] };

    expect(() => seedSql(bad, { now: NOW, tz: LA, photos })).toThrow(/nobody/);
  });
});

describe('assertLocal', () => {
  it('lets a local run through', () => {
    expect(() => assertLocal([])).not.toThrow();
    expect(() => assertLocal(['--local'])).not.toThrow();
  });

  it('refuses --remote, however it is spelled', () => {
    expect(() => assertLocal(['--remote'])).toThrow(/local/i);
    expect(() => assertLocal(['--remote=true'])).toThrow(/local/i);
    expect(() => assertLocal(['--preview'])).toThrow(/local/i);
  });

  it('refuses anything it does not know, rather than passing it on', () => {
    expect(() => assertLocal(['--persist-to', '/tmp/x'])).toThrow(/unknown/i);
  });
});

describe('seed/demo.json', () => {
  it('holds only made-up data: no addresses, links or ids of any real account', () => {
    const text = readFileSync(new URL('../seed/demo.json', import.meta.url), 'utf8');

    expect(text).not.toMatch(/@|https?:|\.com\b|\.org\b|\.net\b/i);
    expect(demo.people.map((p: { name: string }) => p.name)).toEqual(['Alex', 'Sam']);
    expect(demo.calendars.map((c: { source: string }) => c.source)).toEqual(['demo-family', 'demo-filming']);
  });
});
