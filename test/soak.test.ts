import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeartbeatRow, SyncRunRow } from '../src/db/rows';
import { setSetting } from '../src/db/settings';
import { summarizeSoak } from '../src/health/soak';
import { zonedToUtc } from '../src/time/tz';
import { createApp } from '../src/worker';
import { accessEnv, makeAccess, type TestAccess } from './helpers/access';
import { addDevice } from './helpers/device';
import { makeD1 } from './helpers/d1';

const TZ = 'America/Los_Angeles';
const MIN = 60_000;
const NIGHT = { from: '22:30', to: '06:00' };

/** Epoch ms of local wall time `time` (HH:MM) on `date`: Tuesday 2026-10-20 is PDT (UTC-7). */
const local = (time: string, date = '2026-10-20'): number => Date.parse(zonedToUtc(date, time, TZ));

const hb = (ms: number, over: Partial<HeartbeatRow> = {}): HeartbeatRow => ({
  deviceId: 'dev-1', at: new Date(ms).toISOString(), uptimeS: 1000, socTempC: 50, freeMemMb: 400,
  darkStrategy: 'brightness-zero', pir: 'ok', appVersion: '0.1.0', ...over,
});

/** One beat a minute from `from` to `to`, both included. */
const minutely = (from: number, to: number, over: Partial<HeartbeatRow> = {}): HeartbeatRow[] => {
  const rows: HeartbeatRow[] = [];
  for (let ms = from; ms <= to; ms += MIN) rows.push(hb(ms, over));
  return rows;
};

/** A sync run that finished at `finishedMs` (null: still running), `failed` calendars failing. */
const syncRun = (finishedMs: number | null, failed = 0, id = 0, startedMs = (finishedMs ?? 0) - 5000): SyncRunRow => ({
  id,
  startedAt: new Date(startedMs).toISOString(),
  finishedAt: finishedMs === null ? null : new Date(finishedMs).toISOString(),
  ok: finishedMs === null ? null : 1,
  failedCalendars: finishedMs === null ? null : failed,
  error: null,
});

const summarize = (
  rows: HeartbeatRow[], window: { from: number; to: number }, runs: SyncRunRow[] = [],
  nightWindow?: { from: string; to: string }, pairedAt?: number,
) => summarizeSoak(rows, runs, window, { tz: TZ, nightWindow, pairedAt });

describe('summarizeSoak', () => {
  it('summarizes a quiet stretch', () => {
    const rows = [
      hb(local('10:00'), { uptimeS: 100, socTempC: 48 }),
      hb(local('10:01'), { uptimeS: 160, socTempC: 55.5 }),
      hb(local('10:02'), { uptimeS: 220, socTempC: 52 }),
    ];

    expect(summarizeSoak(rows, [], { from: local('10:00'), to: local('10:02') }, { tz: TZ })).toEqual({
      deviceId: 'dev-1',
      from: new Date(local('10:00')).toISOString(),
      to: new Date(local('10:02')).toISOString(),
      heartbeats: 3,
      maxGapMin: 1,
      maxSocTempC: 55.5,
      uptimeResets: 0,
      staleStretches: 0, // no sync runs, but 2 min is too short a window to hold a 10 min stretch
    });
  });

  it('a frame that sent nothing all window shows the whole window as one gap', () => {
    const s = summarizeSoak([], [], { from: local('10:00'), to: local('12:00') }, { tz: TZ, deviceId: 'dev-9' });

    expect(s).toMatchObject({ deviceId: 'dev-9', heartbeats: 0, maxGapMin: 120, maxSocTempC: null, uptimeResets: 0 });
  });

  it('counts only the heartbeats inside the window, whatever order they come in', () => {
    const rows = [
      hb(local('10:03')), hb(local('09:00')), hb(local('10:00')), hb(local('10:01')), hb(local('12:00')),
    ];

    const s = summarize(rows, { from: local('10:00'), to: local('10:03') });

    expect(s.heartbeats).toBe(3); // 09:00 and 12:00 are outside the window
    expect(s.maxGapMin).toBe(60); // from the 09:00 beat to 10:00: the beat before the window opens the first gap
  });

  describe('maxGapMin', () => {
    it('soak excludes the 03:00 reload gap', () => {
      // The page reloads at 03:00 and is back by 03:11: a 12 min hole, 10 of them planned.
      const reload = [...minutely(local('02:00'), local('02:59')), ...minutely(local('03:11'), local('04:00'))];
      expect(summarize(reload, { from: local('02:00'), to: local('04:00') }).maxGapMin).toBe(2);

      // The same hole at 05:00 is not planned, and counts in full.
      const outage = [...minutely(local('04:00'), local('04:59')), ...minutely(local('05:11'), local('06:00'))];
      expect(summarize(outage, { from: local('04:00'), to: local('06:00') }).maxGapMin).toBe(12);

      // A hole that only overlaps the reload loses only the overlap: 03:05 to 03:30 is 25 min, 5 of them planned.
      const partial = [hb(local('03:05')), hb(local('03:30'))];
      expect(summarize(partial, { from: local('03:05'), to: local('03:30') }).maxGapMin).toBe(20);

      // A real outage that spans the reload keeps everything but the 10 min.
      const spanning = [hb(local('02:30')), hb(local('03:40'))];
      expect(summarize(spanning, { from: local('02:30'), to: local('03:40') }).maxGapMin).toBe(60);
    });

    it('soak excludes the night window for screen-sleep', () => {
      const asleep = [
        hb(local('22:29'), { darkStrategy: 'screen-sleep' }),
        hb(local('06:00', '2026-10-21') + 30_000, { darkStrategy: 'screen-sleep' }),
      ];
      const window = { from: local('22:29'), to: local('06:00', '2026-10-21') + 30_000 };

      // 22:29 to 22:30 and 06:00 to 06:00:30 are all that is left. The 03:00 reload sits inside the night,
      // and is not taken off twice.
      expect(summarize(asleep, window, [], NIGHT).maxGapMin).toBe(1.5);

      // Without the setting there is no night to exclude (the reload still is).
      expect(summarize(asleep, window).maxGapMin).toBe(441.5);

      // A frame that does not sleep (it dims) is expected to beat all night, so the same hole counts.
      const dimmed = asleep.map((row) => ({ ...row, darkStrategy: 'brightness-zero' }));
      expect(summarize(dimmed, window, [], NIGHT).maxGapMin).toBe(441.5);
    });

    it('judges the night by the strategy on the beat that starts the gap, and not for a frame with no kiosk', () => {
      const window = { from: local('22:29'), to: local('06:00', '2026-10-21') + 30_000 };
      const next = local('06:00', '2026-10-21') + 30_000;

      const noKiosk = [hb(local('22:29'), { darkStrategy: null }), hb(next, { darkStrategy: 'screen-sleep' })];
      expect(summarize(noKiosk, window, [], NIGHT).maxGapMin).toBe(441.5);

      const fellAsleep = [hb(local('22:29'), { darkStrategy: 'screen-sleep' }), hb(next, { darkStrategy: null })];
      expect(summarize(fellAsleep, window, [], NIGHT).maxGapMin).toBe(1.5);
    });

    it('still counts a daytime hole for a frame that sleeps at night', () => {
      const rows = [
        hb(local('13:00'), { darkStrategy: 'screen-sleep' }),
        hb(local('13:40'), { darkStrategy: 'screen-sleep' }),
      ];

      expect(summarize(rows, { from: local('13:00'), to: local('13:40') }, [], NIGHT).maxGapMin).toBe(40);
    });

    it('finds the reload by local time across the November clock change (03:00 is PST, UTC-8)', () => {
      const a = Date.parse('2026-11-01T10:59:00Z');
      const b = Date.parse('2026-11-01T11:11:00Z');

      expect(summarize([hb(a), hb(b)], { from: a, to: b }).maxGapMin).toBe(2);
    });

    it('finds the reload by local time across the March clock change (03:00 is PDT, UTC-7)', () => {
      const a = Date.parse('2027-03-14T09:59:00Z');
      const b = Date.parse('2027-03-14T10:11:00Z');

      expect(summarize([hb(a), hb(b)], { from: a, to: b }).maxGapMin).toBe(2);
    });

    it('takes the night by local time on the night the clocks go back (8.5 h of real time)', () => {
      const a = local('22:29', '2026-10-31');
      const b = local('06:00', '2026-11-01') + 30_000;
      const rows = [hb(a, { darkStrategy: 'screen-sleep' }), hb(b, { darkStrategy: 'screen-sleep' })];

      expect(summarize(rows, { from: a, to: b }, [], NIGHT).maxGapMin).toBe(1.5);
    });

    it('counts the silence since the last heartbeat, up to the end of the window', () => {
      const rows = minutely(local('10:00'), local('10:05'));

      expect(summarize(rows, { from: local('10:00'), to: local('10:30') }).maxGapMin).toBe(25);
    });

    it('does not count the planned reload as silence when the window ends inside it', () => {
      const rows = minutely(local('02:00'), local('02:59'));

      expect(summarize(rows, { from: local('02:00'), to: local('03:05') }).maxGapMin).toBe(1);
    });

    describe('the start of the window', () => {
      const W = { from: local('10:00'), to: local('12:00') };

      it('measures the first gap from the heartbeat before the window, not from the window start', () => {
        // Beating at 09:00, silent until 10:20: the gap is 80 min, though only 20 of them are inside the window.
        const rows = [hb(local('09:00')), ...minutely(local('10:20'), local('12:00'))];

        expect(summarize(rows, W).maxGapMin).toBe(80);
        expect(summarize(rows, W).heartbeats).toBe(101); // the beat before the window is not counted as one
      });

      it('counts a 12 min gap that straddles the start of the window, in the window it ends in', () => {
        // Last beat 09:55, back at 10:07: only 7 min of that are after 10:00, and the gate is on 10.
        const rows = [hb(local('09:55')), ...minutely(local('10:07'), local('12:00'))];

        expect(summarize(rows, W).maxGapMin).toBe(12);
      });

      it('takes the planned reloads off a leading gap that began days before the window', () => {
        const rows = [hb(local('12:00', '2026-10-17')), ...minutely(local('10:30'), local('12:00'))];

        // 70.5 h from the last beat to the first one in the window, less the 03:00 reload on the 18th, 19th and 20th.
        expect(summarize(rows, W).maxGapMin).toBe(4200);
      });

      it('a frame that died before the window is silent since its last beat', () => {
        expect(summarize([hb(local('09:30'))], W).maxGapMin).toBe(150);
        expect(summarize([hb(local('09:30'))], W).heartbeats).toBe(0);
      });

      it('takes the night off the leading gap by the strategy of the beat before the window', () => {
        const night = { from: local('23:00'), to: local('05:00', '2026-10-21') };
        const before = (darkStrategy: string) => [hb(local('22:29'), { darkStrategy })];

        // 22:29 to 05:00 is all night but the first minute, for a frame that sleeps...
        expect(summarize(before('screen-sleep'), night, [], NIGHT).maxGapMin).toBe(1);
        // ...and one that does not has all of it, less the 10 min reload.
        expect(summarize(before('brightness-zero'), night, [], NIGHT).maxGapMin).toBe(381);
      });

      it('with no beat before the window, starts at the later of the window start and the pairing', () => {
        const beats = minutely(local('11:02'), local('12:00'));

        // Paired mid-window: not charged for the time before it.
        expect(summarize(beats, W, [], undefined, local('11:00')).maxGapMin).toBe(2);
        // Paired before the window: charged from the window start.
        expect(summarize(beats, W, [], undefined, local('09:00')).maxGapMin).toBe(62);
        // With no pairing given, the same: no beat on record is read as silence.
        expect(summarize(beats, W).maxGapMin).toBe(62);
      });

      it('a frame paired mid-window that has not beaten yet is charged from its pairing', () => {
        expect(summarize([], W, [], undefined, local('11:30')).maxGapMin).toBe(30);
      });

      it('a frame paired after the window is charged nothing', () => {
        expect(summarize([], W, [], undefined, local('12:30')).maxGapMin).toBe(0);
      });
    });

    it('reports minutes to one decimal', () => {
      const rows = [hb(local('10:00')), hb(local('10:00') + 100_000)];

      expect(summarize(rows, { from: local('10:00'), to: local('10:00') + 100_000 }).maxGapMin).toBe(1.7);
    });
  });

  describe('maxSocTempC', () => {
    it('is the hottest reading, ignoring beats with none', () => {
      const rows = [hb(local('10:00'), { socTempC: 61 }), hb(local('10:01'), { socTempC: null }), hb(local('10:02'), { socTempC: 64.5 })];
      expect(summarize(rows, { from: local('10:00'), to: local('10:02') }).maxSocTempC).toBe(64.5);
    });

    it('is null when no beat has a temperature', () => {
      const rows = [hb(local('10:00'), { socTempC: null }), hb(local('10:01'), { socTempC: null })];
      expect(summarize(rows, { from: local('10:00'), to: local('10:01') }).maxSocTempC).toBeNull();
    });
  });

  describe('uptimeResets', () => {
    it('soak counts uptime resets', () => {
      const uptimes = [100, 160, 220, 30, 90, 150, 20];
      const rows = uptimes.map((uptimeS, i) => hb(local('10:00') + i * MIN, { uptimeS }));

      expect(summarize(rows, { from: local('10:00'), to: local('10:06') }).uptimeResets).toBe(2); // 220 to 30, and 150 to 20
    });

    it('compares across a beat with no uptime, and does not count an equal reading', () => {
      const uptimes = [500, null, 40, 40, 41];
      const rows = uptimes.map((uptimeS, i) => hb(local('10:00') + i * MIN, { uptimeS }));

      expect(summarize(rows, { from: local('10:00'), to: local('10:04') }).uptimeResets).toBe(1);
    });

    it('reads the beats in time order, not the order given', () => {
      const rows = [hb(local('10:02'), { uptimeS: 220 }), hb(local('10:00'), { uptimeS: 100 }), hb(local('10:01'), { uptimeS: 160 })];

      expect(summarize(rows, { from: local('10:00'), to: local('10:02') }).uptimeResets).toBe(0);
    });
  });

  describe('staleStretches', () => {
    const T0 = local('12:00');
    /** Successful runs every 2 min over `[from, to]`. */
    const everyTwoMin = (from: number, to: number): SyncRunRow[] => {
      const runs: SyncRunRow[] = [];
      for (let ms = from; ms <= to; ms += 2 * MIN) runs.push(syncRun(ms, 0, runs.length + 1));
      return runs;
    };

    it('soak counts sync stale stretches over 10 min', () => {
      const runs = [
        ...everyTwoMin(T0, T0 + 10 * MIN),
        // 12:10 to 12:26 is 16 min without a success. A failed run and one that never finished do not help.
        syncRun(T0 + 12 * MIN, 1, 90),
        syncRun(null, 0, 91, T0 + 14 * MIN),
        ...everyTwoMin(T0 + 26 * MIN, T0 + 30 * MIN),
      ];

      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1);
    });

    it('does not count a stretch of exactly 10 min', () => {
      const runs = [syncRun(T0), syncRun(T0 + 10 * MIN), syncRun(T0 + 20 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 20 * MIN }, runs).staleStretches).toBe(0);
    });

    it('counts each stretch once, however long', () => {
      const runs = [syncRun(T0), syncRun(T0 + 45 * MIN), syncRun(T0 + 47 * MIN), syncRun(T0 + 90 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 90 * MIN }, runs).staleStretches).toBe(2);
    });

    it('counts a sync that has stopped as of the end of the window', () => {
      const runs = everyTwoMin(T0, T0 + 20 * MIN);

      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(0); // 10 min since the last
      expect(summarize([], { from: T0, to: T0 + 31 * MIN }, runs).staleStretches).toBe(1);
    });

    it('counts runs that all failed as one stretch from the first run', () => {
      const runs = [syncRun(T0, 1), syncRun(T0 + 2 * MIN, 1), syncRun(T0 + 4 * MIN, 1)];

      expect(summarize([], { from: T0 - MIN, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1);
    });

    it('counts a stall that spans the start of the window, from the newest success before it', () => {
      const runs = [syncRun(T0 - 25 * MIN), ...everyTwoMin(T0 + 15 * MIN, T0 + 30 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1);
    });

    it('counts a 12 min stall that straddles the start of the window, in the window it ends in', () => {
      // The last success was at T0 - 5 min and the next at T0 + 7 min: 7 min inside the window, 12 in all.
      const runs = [syncRun(T0 - 5 * MIN), ...everyTwoMin(T0 + 7 * MIN, T0 + 30 * MIN)];
      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1);

      // 9 min in all is fine.
      const short = [syncRun(T0 - 5 * MIN), ...everyTwoMin(T0 + 4 * MIN, T0 + 30 * MIN)];
      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, short).staleStretches).toBe(0);
    });

    it('measures from the last success before the window even when a failed run came after it', () => {
      const runs = [syncRun(T0 - 20 * MIN), syncRun(T0 - 2 * MIN, 1), ...everyTwoMin(T0 + 3 * MIN, T0 + 30 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1); // 23 min since the success
    });

    it('measures a stall that began before the window from the first run on record when none ever succeeded', () => {
      const runs = [syncRun(T0 - 8 * MIN, 1), syncRun(T0 - 2 * MIN, 1), ...everyTwoMin(T0 + 6 * MIN, T0 + 30 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 30 * MIN }, runs).staleStretches).toBe(1); // 14 min since the first run
    });

    it('does not count the time before the first run on record (a young deployment, or pruned history)', () => {
      const runs = everyTwoMin(T0 + 3 * 60 * MIN, T0 + 4 * 60 * MIN);

      expect(summarize([], { from: T0, to: T0 + 4 * 60 * MIN }, runs).staleStretches).toBe(0);
    });

    it('counts the whole window as stale when there is no run at all in it', () => {
      expect(summarize([], { from: T0, to: T0 + 60 * MIN }, []).staleStretches).toBe(1);
    });

    it('ignores runs outside the window, and only the newest success before it matters', () => {
      const runs = [syncRun(T0 - 600 * MIN), syncRun(T0 - 2 * MIN), ...everyTwoMin(T0, T0 + 20 * MIN), syncRun(T0 + 120 * MIN)];

      expect(summarize([], { from: T0, to: T0 + 20 * MIN }, runs).staleStretches).toBe(0);
    });
  });
});

describe('GET /api/app/devices/:id/soak', () => {
  const NOW = Date.parse('2026-10-22T18:00:00.000Z'); // 11:00 PDT
  let access: TestAccess;
  let db: D1Database;
  let deviceId: string;
  const app = () => createApp({ accessKey: access.getKey });

  beforeAll(async () => {
    access = await makeAccess();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    db = makeD1();
    deviceId = (await addDevice(db)).id;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const get = async (path: string, headers?: Record<string, string>) =>
    app().request(path, { headers: headers ?? (await access.headers()) }, accessEnv(db));

  async function seed(rows: HeartbeatRow[]): Promise<void> {
    for (const r of rows) {
      await db
        .prepare('INSERT INTO heartbeats (device_id, at, uptime_s, soc_temp_c, free_mem_mb, dark_strategy, pir, app_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(deviceId, r.at, r.uptimeS, r.socTempC, r.freeMemMb, r.darkStrategy, r.pir, r.appVersion)
        .run();
    }
  }

  const pairedAt = (ms: number) =>
    db.prepare('UPDATE devices SET created_at = ? WHERE id = ?').bind(new Date(ms).toISOString(), deviceId).run();

  async function seedSyncRuns(from: number, to: number, stepMin = 2): Promise<void> {
    for (let ms = from; ms <= to; ms += stepMin * MIN) {
      await db
        .prepare('INSERT INTO sync_runs (started_at, finished_at, ok, failed_calendars) VALUES (?, ?, 1, 0)')
        .bind(new Date(ms).toISOString(), new Date(ms + 3000).toISOString())
        .run();
    }
  }

  it('is refused with 401 without an Access JWT', async () => {
    const res = await app().request(`/api/app/devices/${deviceId}/soak`, {}, accessEnv(db));
    expect(res.status).toBe(401);
  });

  it('answers 404 for a device it does not know', async () => {
    const res = await get('/api/app/devices/nope/soak');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'unknown device' });
  });

  it.each(['0', '31', '-1', '1.5', 'abc', '', '7d', '1e1'])('answers 400 for days=%j', async (days) => {
    const res = await get(`/api/app/devices/${deviceId}/soak?days=${days}`);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'days must be a whole number from 1 to 30' });
  });

  it.each(['1', '7', '30'])('accepts days=%s', async (days) => {
    expect((await get(`/api/app/devices/${deviceId}/soak?days=${days}`)).status).toBe(200);
  });

  it('summarizes the last 7 days by default, for the device asked about', async () => {
    const other = await addDevice(db);
    await pairedAt(NOW - 4 * MIN); // paired just now, so the minutes before it are not the frame's silence
    await seed([
      hb(NOW - 3 * MIN, { uptimeS: 500, socTempC: 58 }),
      hb(NOW - 2 * MIN, { uptimeS: 560, socTempC: 61.5 }),
      hb(NOW - 1 * MIN, { uptimeS: 20, socTempC: 55 }), // a reboot
    ]);
    await db.prepare('INSERT INTO heartbeats (device_id, at, soc_temp_c) VALUES (?, ?, 99)').bind(other.id, new Date(NOW - MIN).toISOString()).run();
    await seedSyncRuns(NOW - 60 * MIN, NOW);

    const res = await get(`/api/app/devices/${deviceId}/soak`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deviceId,
      from: new Date(NOW - 7 * 86_400_000).toISOString(),
      to: new Date(NOW).toISOString(),
      heartbeats: 3,
      maxGapMin: 1,
      maxSocTempC: 61.5,
      uptimeResets: 1,
      staleStretches: 0,
    });
  });

  it('days=1 looks back one day', async () => {
    await seed([hb(NOW - 2 * 86_400_000, { socTempC: 90 }), hb(NOW - 60 * MIN, { socTempC: 50 }), hb(NOW - 59 * MIN, { socTempC: 51 })]);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as Record<string, unknown>;

    // The beat from two days ago is not counted or read for its temperature, but the silence since it is:
    // 47 h to the first beat in the window, less the 10 min reload at 03:00 on each of the two nights.
    expect(body).toMatchObject({ heartbeats: 2, maxSocTempC: 51, maxGapMin: 2800, from: new Date(NOW - 86_400_000).toISOString() });
  });

  it('a frame silent all day reads as one long gap, not a pass', async () => {
    await seed([hb(NOW - 86_400_000 - 5 * MIN)]); // its last beat, just before the window opened

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as Record<string, unknown>;

    expect(body).toMatchObject({ heartbeats: 0, maxGapMin: 1435 }); // 24 h 5 min since the last beat, less the 10 min reload
  });

  it('a frame that has not beaten since it was paired is charged from its pairing', async () => {
    await pairedAt(NOW - 90 * MIN);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as Record<string, unknown>;

    expect(body).toMatchObject({ heartbeats: 0, maxGapMin: 90 });
  });

  it('a frame paired mid-window is not charged for the time before it', async () => {
    await pairedAt(NOW - 30 * MIN);
    await seed([hb(NOW - 28 * MIN), hb(NOW - 27 * MIN)]);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as Record<string, unknown>;

    expect(body).toMatchObject({ heartbeats: 2, maxGapMin: 27 }); // 2 min from pairing, then 27 min of silence to now
  });

  it('serves a revoked frame too: its history is still its own', async () => {
    await db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').bind('2026-10-22T00:00:00.000Z', deviceId).run();
    await seed([hb(NOW - MIN)]);

    expect(((await (await get(`/api/app/devices/${deviceId}/soak`)).json()) as { heartbeats: number }).heartbeats).toBe(1);
  });

  it('excludes the night for a screen-sleep frame, using the brightness settings', async () => {
    // Now is 06:01 local on the 23rd; the frame slept from 22:29 and woke at 06:00:30.
    const now = local('06:01', '2026-10-23');
    vi.setSystemTime(now);
    await pairedAt(local('22:28', '2026-10-22') + 30_000);
    await seed([
      hb(local('22:29', '2026-10-22'), { darkStrategy: 'screen-sleep' }),
      hb(local('06:00', '2026-10-23') + 30_000, { darkStrategy: 'screen-sleep' }),
    ]);
    await seedSyncRuns(now - 60 * MIN, now);

    const slept = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { maxGapMin: number };
    expect(slept.maxGapMin).toBe(1.5);

    // A later dayFrom moves the end of the night: 08:00 leaves 06:00 to 06:00:30 inside it too.
    await setSetting(db, 'brightness', { dayFrom: '08:00', eveningFrom: '21:00', darkFrom: '22:30', day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000 });
    const later = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { maxGapMin: number };
    expect(later.maxGapMin).toBe(1);
  });

  it('reads the last beat from before the window, so a night the window opens inside is excused for a sleeping frame', async () => {
    // Now is 23:30, so the window opens at 23:30 the evening before: inside that night.
    const now = local('23:30', '2026-10-21');
    vi.setSystemTime(now);
    const woke = local('06:00', '2026-10-21') + 30_000;
    const beats = [hb(local('22:29', '2026-10-20'), { darkStrategy: 'screen-sleep' })]; // asleep from 22:29, before the window
    for (let ms = woke; ms <= now; ms += 5 * MIN) beats.push(hb(ms, { darkStrategy: 'screen-sleep' }));
    await seed(beats);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as Record<string, unknown>;

    // 22:29 to 06:00:30 is all night but 1.5 min; the longest gap left is the 5 min between daytime beats.
    expect(body).toMatchObject({ maxGapMin: 5, heartbeats: beats.length - 1 });
  });

  it('counts a sync stall from the sync log', async () => {
    await seedSyncRuns(NOW - 60 * MIN, NOW - 30 * MIN);
    await seedSyncRuns(NOW - 10 * MIN, NOW);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { staleStretches: number };

    expect(body.staleStretches).toBe(1);
  });

  it('counts a sync stall that began before the window and runs into it', async () => {
    const DAY = 86_400_000;
    await seedSyncRuns(NOW - DAY - 40 * MIN, NOW - DAY - 30 * MIN, 5); // the last run before the window opened
    await seedSyncRuns(NOW - DAY + 20 * MIN, NOW, 5); // the next one, 20 min into it

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { staleStretches: number };

    expect(body.staleStretches).toBe(1);
  });

  it('counts a 12 min sync stall that straddles the start of the window', async () => {
    const DAY = 86_400_000;
    await seedSyncRuns(NOW - DAY - 5 * MIN, NOW - DAY - 5 * MIN); // the last success before the window
    await seedSyncRuns(NOW - DAY + 7 * MIN, NOW, 5); // the next, 12 min after it

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { staleStretches: number };

    expect(body.staleStretches).toBe(1);
  });

  it('measures a sync stall from the last success before the window, though a failed run came after it', async () => {
    const DAY = 86_400_000;
    await seedSyncRuns(NOW - DAY - 20 * MIN, NOW - DAY - 20 * MIN);
    await db
      .prepare('INSERT INTO sync_runs (started_at, finished_at, ok, failed_calendars) VALUES (?, ?, 0, 1)')
      .bind(new Date(NOW - DAY - 2 * MIN).toISOString(), new Date(NOW - DAY - 2 * MIN + 3000).toISOString())
      .run();
    await seedSyncRuns(NOW - DAY + 3 * MIN, NOW, 5);

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { staleStretches: number };

    expect(body.staleStretches).toBe(1); // 23 min since that success; the failed run alone would show 5
  });

  it('does not charge a young deployment for the time before its first run', async () => {
    await seedSyncRuns(NOW - 2 * 3_600_000, NOW, 5); // the log starts two hours ago

    const body = (await (await get(`/api/app/devices/${deviceId}/soak?days=1`)).json()) as { staleStretches: number };

    expect(body.staleStretches).toBe(0);
  });
});
