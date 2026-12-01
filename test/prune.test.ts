// The health cron's pruning: what each table keeps, the edges of each rule, that nothing the sync or
// the display can still read is ever deleted, and that each delete is answered from an index.
import { describe, expect, it, vi } from 'vitest';
import { createCalendar } from '../src/db/repos';
import { pruneHistory, pruneStatements } from '../src/db/prune';
import { listEventsInRange } from '../src/display/queries';
import { storedEventBounds } from '../src/display/state';
import { addDevice } from './helpers/device';
import { makeD1 } from './helpers/d1';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// 2026-10-22 14:10 in Los Angeles (PDT, UTC-7).
const NOW = Date.UTC(2026, 9, 22, 21, 10);
const iso = (ms: number): string => new Date(ms).toISOString();
const dateOf = (ms: number): string => iso(ms).slice(0, 10);

const column = async (db: D1Database, sql: string): Promise<unknown[]> =>
  (await db.prepare(sql).all<Record<string, unknown>>()).results.map((row) => Object.values(row)[0]);

async function withCalendar() {
  const db = makeD1();
  await createCalendar(db, { id: 'c1', kind: 'google', source: 'family@example.com', label: 'Family' });
  return db;
}

const addEvent = (db: D1Database, id: string, start: string, end: string, allDay: boolean) =>
  db
    .prepare('INSERT INTO events (calendar_id, event_id, start, end, all_day, title, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('c1', id, start, end, allDay ? 1 : 0, id, iso(NOW))
    .run();

/** An all-day event ending (exclusive) on `end`, one day long. */
const addAllDay = (db: D1Database, end: string) => {
  const start = dateOf(Date.parse(`${end}T00:00:00Z`) - DAY);
  return addEvent(db, `all-day ${end}`, start, end, true);
};

describe('pruneHistory', () => {
  it('deletes heartbeats and sync runs older than 35 days', async () => {
    const db = makeD1();
    const device = await addDevice(db);
    const old = iso(NOW - 35 * DAY - 1);
    const kept = iso(NOW - 35 * DAY);
    for (const at of [old, kept]) {
      await db.prepare('INSERT INTO heartbeats (device_id, at) VALUES (?, ?)').bind(device.id, at).run();
      await db.prepare('INSERT INTO sync_runs (started_at, finished_at, ok, failed_calendars) VALUES (?, ?, 1, 0)').bind(at, at).run();
    }

    await pruneHistory(db, NOW);

    expect(await column(db, 'SELECT at FROM heartbeats')).toEqual([kept]);
    expect(await column(db, 'SELECT started_at FROM sync_runs')).toEqual([kept]);
  });

  it('deletes a timed event three days after it ends, and not a millisecond sooner', async () => {
    const db = await withCalendar();
    const cutoff = NOW - 3 * DAY;
    await addEvent(db, 'ended before the cutoff', iso(cutoff - HOUR - 1), iso(cutoff - 1), false);
    await addEvent(db, 'ended at the cutoff', iso(cutoff - HOUR), iso(cutoff), false);
    await addEvent(db, 'ended yesterday', iso(NOW - DAY - HOUR), iso(NOW - DAY), false);
    await addEvent(db, 'long, began a week ago, still on', iso(NOW - 7 * DAY), iso(NOW + DAY), false);

    await pruneHistory(db, NOW);

    expect((await column(db, 'SELECT event_id FROM events ORDER BY event_id')).sort()).toEqual(
      ['ended at the cutoff', 'ended yesterday', 'long, began a week ago, still on'].sort(),
    );
  });

  it('deletes an all-day event only once it has ended over three days ago even in UTC-12', async () => {
    // The end date is exclusive, and the zone is unknown here. In UTC-12, the zone furthest behind, a
    // day ends at noon UTC of the next date, so an event ending on E is over everywhere at E 12:00Z.
    for (let now = NOW - DAY; now <= NOW + DAY; now += HOUR) {
      const db = await withCalendar();
      const ends = Array.from({ length: 12 }, (_, i) => dateOf(now - (i - 2) * DAY));
      for (const end of ends) await addAllDay(db, end);

      await pruneHistory(db, now);

      const kept = new Set(await column(db, 'SELECT end FROM events'));
      for (const end of ends) {
        const overEverywhere = Date.parse(`${end}T12:00:00Z`);
        if (!kept.has(end)) expect(overEverywhere, `${end} at ${iso(now)}`).toBeLessThan(now - 3 * DAY);
        if (overEverywhere < now - 4 * DAY) expect(kept.has(end), `${end} at ${iso(now)}`).toBe(false);
      }
    }
  });

  it('never deletes an event the sync or the display could still read', async () => {
    const db = await withCalendar();
    // Timed events ending every hour, and all-day events ending every day, from 10 days ago to tomorrow.
    for (let end = NOW - 10 * DAY; end <= NOW + DAY; end += HOUR) await addEvent(db, `timed ${iso(end)}`, iso(end - HOUR), iso(end), false);
    for (let day = -10; day <= 1; day++) await addAllDay(db, dateOf(NOW + day * DAY));
    const zones = ['Etc/GMT+12', 'Pacific/Pago_Pago', 'America/Los_Angeles', 'UTC', 'Asia/Tokyo', 'Pacific/Kiritimati'];
    const read = async () =>
      Promise.all(zones.map(async (tz) => (await listEventsInRange(db, storedEventBounds(NOW, tz))).map((e) => e.eventId).sort()));
    // What sync compares with Google's answer: stored events in its window (now - 1 day on; for all-day
    // events, dates from that instant plus 14 hours).
    const syncWindow = async () =>
      column(
        db,
        `SELECT event_id FROM events WHERE (all_day = 0 AND end > '${iso(NOW - DAY)}') OR (all_day = 1 AND end > '${dateOf(NOW - DAY + 14 * HOUR)}') ORDER BY event_id`,
      );
    const [displayBefore, syncBefore] = [await read(), await syncWindow()];

    await pruneHistory(db, NOW);

    expect(await read()).toEqual(displayBefore);
    expect(await syncWindow()).toEqual(syncBefore);
    expect(await column(db, 'SELECT COUNT(*) FROM events')).not.toEqual([0]);
    // And the ones well past are gone.
    expect(await column(db, `SELECT COUNT(*) FROM events WHERE end < '${dateOf(NOW - 5 * DAY)}'`)).toEqual([0]);
  });

  it('deletes notes dismissed or expired more than 7 days ago, and keeps every other note', async () => {
    const db = makeD1();
    const cutoff = NOW - 7 * DAY;
    const note = (id: string, expiresAt: string | null, dismissedAt: string | null) =>
      db
        .prepare('INSERT INTO notes (id, text, author, created_at, expires_at, dismissed_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, id, 'alex', iso(NOW - 30 * DAY), expiresAt, dismissedAt)
        .run();
    await note('dismissed long ago', iso(NOW + DAY), iso(cutoff - 1));
    await note('dismissed at the cutoff', iso(NOW + DAY), iso(cutoff));
    await note('expired long ago', iso(cutoff - 1), null);
    await note('expired at the cutoff', iso(cutoff), null);
    await note('expired yesterday, dismissed long ago', iso(NOW - DAY), iso(cutoff - DAY));
    await note('still up', iso(NOW + HOUR), null);
    await note('never expires', null, null);

    await pruneHistory(db, NOW);

    expect((await column(db, 'SELECT id FROM notes')).sort()).toEqual(
      ['dismissed at the cutoff', 'expired at the cutoff', 'never expires', 'still up'].sort(),
    );
  });

  it('deletes notes done more than 7 days ago, and keeps one done 6 days ago', async () => {
    const db = makeD1();
    const cutoff = NOW - 7 * DAY;
    const done = (id: string, doneAt: string) =>
      db
        .prepare('INSERT INTO notes (id, text, author, created_at, done_at) VALUES (?, ?, ?, ?, ?)')
        .bind(id, id, 'alex', iso(NOW - 30 * DAY), doneAt)
        .run();
    await done('done long ago', iso(cutoff - 1));
    await done('done at the cutoff', iso(cutoff));
    await done('done 6 days ago', iso(NOW - 6 * DAY));

    await pruneHistory(db, NOW);

    expect((await column(db, 'SELECT id FROM notes')).sort()).toEqual(['done 6 days ago', 'done at the cutoff']);
  });

  it('deletes email log rows, fridge-add keys and resolved alerts after 35 days, and never an open alert', async () => {
    const db = makeD1();
    const old = iso(NOW - 35 * DAY - 1);
    const kept = iso(NOW - 35 * DAY);
    for (const at of [old, kept]) {
      await db.prepare("INSERT INTO photo_ingest_log (at, source, outcome) VALUES (?, 'email', 'rejected')").bind(at).run();
      await db.prepare("INSERT INTO fridge_adds (idempotency_key, event_id, created_at) VALUES (?, 'g1', ?)").bind(`key ${at}`, at).run();
      await db.prepare("INSERT INTO alerts (kind, subject, opened_at, resolved_at) VALUES ('sync', ?, ?, ?)").bind(`resolved ${at}`, old, at).run();
    }
    await db.prepare("INSERT INTO alerts (kind, subject, opened_at) VALUES ('heartbeat', 'open', ?)").bind(iso(NOW - 100 * DAY)).run();

    await pruneHistory(db, NOW);

    expect(await column(db, 'SELECT at FROM photo_ingest_log')).toEqual([kept]);
    expect(await column(db, 'SELECT created_at FROM fridge_adds')).toEqual([kept]);
    expect((await column(db, 'SELECT subject FROM alerts')).sort()).toEqual(['open', `resolved ${kept}`]);
  });

  it('deletes texted-event ids and text log rows after 35 days', async () => {
    const db = makeD1();
    const old = iso(NOW - 35 * DAY - 1);
    const kept = iso(NOW - 35 * DAY);
    for (const at of [old, kept]) {
      await db.prepare('INSERT INTO sms_events (event_id, at) VALUES (?, ?)').bind(`evt ${at}`, at).run();
      await db.prepare("INSERT INTO sms_log (at, sender, outcome) VALUES (?, 'Alex', 'accepted')").bind(at).run();
    }

    await pruneHistory(db, NOW);

    expect(await column(db, 'SELECT at FROM sms_events')).toEqual([kept]);
    expect(await column(db, 'SELECT at FROM sms_log')).toEqual([kept]);
  });

  it('never touches the cache, whatever its expiry', async () => {
    const db = makeD1();
    await db.prepare("INSERT INTO cache (key, value, expires_at) VALUES ('weather', '{}', ?)").bind(iso(NOW - 400 * DAY)).run();

    await pruneHistory(db, NOW);

    expect(await column(db, 'SELECT key FROM cache')).toEqual(['weather']);
    expect(pruneStatements(NOW).some(({ sql }) => /\bcache\b/.test(sql))).toBe(false);
  });

  it('runs every delete in one batch', async () => {
    const db = makeD1();
    const batch = vi.spyOn(db, 'batch');

    await pruneHistory(db, NOW);

    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]![0]).toHaveLength(pruneStatements(NOW).length);
  });

  it.each(pruneStatements(NOW).map(({ sql, cutoff }) => [sql, cutoff]))('answers %s from an index, with no table scan', async (sql, cutoff) => {
    const { results } = await makeD1().prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(cutoff).all<{ detail: string }>();
    const steps = results.map((row) => row.detail);

    expect(steps.some((step) => /^SEARCH \w+ USING (COVERING )?INDEX /.test(step))).toBe(true);
    expect(steps.filter((step) => /\bSCAN\b/.test(step))).toEqual([]);
  });
});
