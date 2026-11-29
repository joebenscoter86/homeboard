import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_HEALTH, CRON_SYNC } from '../src/crons';
import { createCalendar } from '../src/db/repos';
import { setSetting } from '../src/db/settings';
import type { AppEnv, Env } from '../src/env';
import { accessEnv, makeAccess, PAGE_ORIGIN, type TestAccess } from './helpers/access';
import { makeD1 } from './helpers/d1';
import { addDevice } from './helpers/device';

// The worker is imported fresh for each test, because it keeps its Google token source at module level.
vi.mock('../src/google/auth', () => ({ makeTokenSource: vi.fn(() => async () => 'tok-test') }));

const KEY_JSON = 'stub-key-json';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';

let worker: (typeof import('../src/worker'))['default'];
let createApp: (typeof import('../src/worker'))['createApp'];
let startSync: (typeof import('../src/worker'))['startSync'];
let makeTokenSource: ReturnType<typeof vi.fn>;
let google: ReturnType<typeof vi.fn>;
let access: TestAccess;

beforeAll(async () => {
  access = await makeAccess();
});

beforeEach(async () => {
  vi.resetModules();
  ({ default: worker, createApp, startSync } = await import('../src/worker'));
  makeTokenSource = (await import('../src/google/auth')).makeTokenSource as unknown as ReturnType<typeof vi.fn>;
  google = vi.fn(async () =>
    new Response(
      JSON.stringify({
        items: [{
          id: 'a', status: 'confirmed', summary: 'Dentist',
          start: { dateTime: '2026-10-23T09:00:00-07:00' }, end: { dateTime: '2026-10-23T10:00:00-07:00' },
        }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );
  vi.stubGlobal('fetch', google);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function makeEnv(): Promise<{ env: Env; db: D1Database }> {
  const db = makeD1();
  await createCalendar(db, { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex' });
  return { env: accessEnv(db, { GOOGLE_SA_KEY_JSON: KEY_JSON }), db };
}

/** An ExecutionContext that remembers what was handed to waitUntil. */
function makeCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: vi.fn((p: Promise<unknown>) => void pending.push(p)),
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  return { ctx, settled: () => Promise.all(pending) };
}

const cron = (expression: string) => ({ cron: expression, scheduledTime: Date.now(), noRetry: () => {} }) as ScheduledController;

const eventIds = async (db: D1Database): Promise<string[]> =>
  (await db.prepare('SELECT event_id FROM events ORDER BY event_id').all<{ event_id: string }>()).results.map((r) => r.event_id);

describe('scheduled', () => {
  it('the sync cron runs syncAll in waitUntil, with a token source built from the secret', async () => {
    const { env, db } = await makeEnv();
    const { ctx, settled } = makeCtx();

    await worker.scheduled(cron(CRON_SYNC), env, ctx);
    expect(ctx.waitUntil).toHaveBeenCalledTimes(2); // the sync, and the weather refresh beside it
    await settled();

    expect(await eventIds(db)).toEqual(['a']);
    expect(makeTokenSource).toHaveBeenCalledTimes(1);
    expect(makeTokenSource.mock.calls[0]!.slice(0, 2)).toEqual([KEY_JSON, [SCOPE]]);
    const [, init] = google.mock.calls[0]!;
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer tok-test');
  });

  it('keeps one token source across invocations, so its cached token survives', async () => {
    const { env } = await makeEnv();

    for (let run = 0; run < 3; run++) {
      const { ctx, settled } = makeCtx();
      await worker.scheduled(cron(CRON_SYNC), env, ctx);
      await settled();
    }

    expect(makeTokenSource).toHaveBeenCalledTimes(1);
    expect(google).toHaveBeenCalledTimes(3);
  });

  describe('weather refresh', () => {
    const LOC = { lat: 12.34, lon: 56.78 };
    const forecast = {
      current: { temperature_2m: 58.4, weather_code: 3 },
      daily: { temperature_2m_max: [63.2], temperature_2m_min: [51.1] },
      hourly: { time: [], precipitation_probability: [], weather_code: [] },
    };
    const isWeather = (input: RequestInfo | URL) => String(input).startsWith('https://api.open-meteo.com/');
    const cachedWeather = async (db: D1Database) =>
      (await db.prepare("SELECT value FROM cache WHERE key = 'weather'").first<{ value: string }>())?.value ?? null;

    it('the sync cron fetches the weather for the location and time zone in the settings', async () => {
      const { env, db } = await makeEnv();
      await setSetting(db, 'location', LOC);
      await setSetting(db, 'timezone', 'Asia/Tokyo');
      const outbound = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        isWeather(input) ? new Response(JSON.stringify(forecast)) : google(input, init),
      );
      vi.stubGlobal('fetch', outbound);
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_SYNC), env, ctx);
      await settled();

      const [weatherCall] = outbound.mock.calls.filter(([input]) => isWeather(input));
      const url = new URL(String(weatherCall![0]));
      expect(url.searchParams.get('latitude')).toBe('12.34');
      expect(url.searchParams.get('timezone')).toBe('Asia/Tokyo');
      expect(weatherCall![1]?.signal).toBeInstanceOf(AbortSignal); // it carries a time limit
      expect(JSON.parse((await cachedWeather(db))!).weather.tempF).toBe(58);
      expect(await eventIds(db)).toEqual(['a']);
    });

    it('does not ask for weather while no location is set', async () => {
      const { env } = await makeEnv();
      const outbound = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        isWeather(input) ? new Response(JSON.stringify(forecast)) : google(input, init),
      );
      vi.stubGlobal('fetch', outbound);
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_SYNC), env, ctx);
      await settled();

      expect(outbound.mock.calls.filter(([input]) => isWeather(input))).toHaveLength(0);
    });

    it('a weather failure leaves the calendar sync alone', async () => {
      const { env, db } = await makeEnv();
      await setSetting(db, 'location', LOC);
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (isWeather(input)) throw new Error('open-meteo is down');
        return google(input, init);
      }));
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_SYNC), env, ctx);

      await expect(settled()).resolves.toBeDefined(); // nothing rejected, so nothing is reported as a failed run
      expect(await eventIds(db)).toEqual(['a']);
      expect(await cachedWeather(db)).toBeNull();
    });

    it('a database error while refreshing the weather does not reject either', async () => {
      const { env, db } = await makeEnv();
      await setSetting(db, 'location', LOC);
      // The first read of the settings (the weather refresh's) fails; the sync does not read them.
      const prepare = db.prepare.bind(db);
      let failures = 0;
      (db as { prepare: unknown }).prepare = (sql: string) => {
        if (sql.includes('FROM settings') && failures++ === 0) throw new Error('D1_ERROR: unavailable');
        return prepare(sql);
      };
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_SYNC), env, ctx);

      await expect(settled()).resolves.toBeDefined();
      expect(await eventIds(db)).toEqual(['a']);
      expect(log.mock.calls).toEqual([['Weather refresh failed:', 'Error']]); // the name only, not the message
      log.mockRestore();
    });
  });

  describe('the health cron', () => {
    const NOW = '2026-10-22T17:40:00.000Z'; // 10:40 in Los Angeles, inside the alert window
    const DAY_MS = 86_400_000;
    let ntfy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
      ntfy = vi.fn(async () => new Response('ok'));
      vi.stubGlobal('fetch', ntfy);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const beat = (db: D1Database, deviceId: string, at: string) =>
      db.prepare('INSERT INTO heartbeats (device_id, at) VALUES (?, ?)').bind(deviceId, at).run();
    const alertRows = async (db: D1Database) =>
      (await db.prepare('SELECT kind, notified_at, resolved_at FROM alerts').all<Record<string, string | null>>()).results;

    it('checks the alerts in waitUntil and tells ntfy about a silent frame, without syncing', async () => {
      const { env, db } = await makeEnv();
      const device = await addDevice(db);
      await beat(db, device.id, '2026-10-22T17:00:00.000Z'); // 40 min ago
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_HEALTH), { ...env, ALERT_NTFY_TOPIC: 'topic-test' }, ctx);
      expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
      await settled();

      expect(ntfy).toHaveBeenCalledTimes(1); // ntfy only: the calendars are not synced
      const [url, init] = ntfy.mock.calls[0]!;
      expect(url).toBe('https://ntfy.sh/topic-test');
      expect(init).toMatchObject({ method: 'POST', body: 'No heartbeat for 40 min.', headers: { Title: 'Homeboard: frame offline' } });
      expect(await alertRows(db)).toEqual([{ kind: 'heartbeat', notified_at: NOW, resolved_at: null }]);
      expect(await eventIds(db)).toEqual([]);
    });

    it('without a topic, warns and leaves the incident un-notified so it is retried', async () => {
      const { env, db } = await makeEnv();
      const device = await addDevice(db);
      await beat(db, device.id, '2026-10-22T17:00:00.000Z');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_HEALTH), env, ctx);
      await settled();

      expect(ntfy).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(await alertRows(db)).toEqual([{ kind: 'heartbeat', notified_at: null, resolved_at: null }]);
      warn.mockRestore();
    });

    it('prunes the history that has aged out (see test/prune.test.ts for the rules), and never touches the cache', async () => {
      const { env, db } = await makeEnv();
      const device = await addDevice(db);
      const now = Date.parse(NOW);
      const old = new Date(now - 36 * DAY_MS).toISOString();
      const recent = new Date(now - 34 * DAY_MS).toISOString();
      for (const at of [old, recent]) {
        await beat(db, device.id, at);
        await db.prepare('INSERT INTO sync_runs (started_at, finished_at, ok, failed_calendars) VALUES (?, ?, 1, 0)').bind(at, at).run();
        await db.prepare("INSERT INTO notes (id, text, author, created_at, expires_at) VALUES (?, 'Hi', 'alex', ?, ?)").bind(at, at, at).run();
      }
      await db.prepare("INSERT INTO cache (key, value, expires_at) VALUES ('weather', '{}', ?)").bind(old).run();
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_HEALTH), env, ctx);
      await settled();

      expect((await db.prepare('SELECT at FROM heartbeats').all()).results).toEqual([{ at: recent }]);
      expect((await db.prepare('SELECT started_at FROM sync_runs').all()).results).toEqual([{ started_at: recent }]);
      // A note that expired 34 days ago is past its week too; only the heartbeat and sync history keeps 35 days.
      expect((await db.prepare('SELECT id FROM notes').all()).results).toEqual([]);
      expect((await db.prepare('SELECT key FROM cache').all()).results).toEqual([{ key: 'weather' }]);
    });

    it('a failure in the alert check does not stop the pruning, and logs only the error name', async () => {
      const { env, db } = await makeEnv();
      const device = await addDevice(db);
      const old = new Date(Date.parse(NOW) - 36 * DAY_MS).toISOString();
      await beat(db, device.id, old);
      const prepare = db.prepare.bind(db);
      (db as { prepare: unknown }).prepare = (sql: string) => {
        if (sql.includes('FROM settings')) throw new Error('D1_ERROR: unavailable');
        return prepare(sql);
      };
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { ctx, settled } = makeCtx();

      await worker.scheduled(cron(CRON_HEALTH), env, ctx);

      await expect(settled()).resolves.toBeDefined();
      expect(await db.prepare('SELECT at FROM heartbeats').all()).toMatchObject({ results: [] });
      expect(log.mock.calls).toEqual([['Alert check failed:', 'Error']]);
      log.mockRestore();
    });
  });
});

describe('POST /api/app/sync', () => {
  it('is refused with 401 without an Access JWT', async () => {
    const { env } = await makeEnv();
    const { ctx } = makeCtx();

    const res = await createApp({ accessKey: access.getKey }).request('/api/app/sync', { method: 'POST', headers: { Origin: PAGE_ORIGIN } }, env, ctx);

    expect(res.status).toBe(401);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
    expect(google).not.toHaveBeenCalled();
  });

  it('with Access passing, answers 202 and syncs after the response', async () => {
    const { env, db } = await makeEnv();
    const { ctx, settled } = makeCtx();
    const init = { method: 'POST', headers: await access.headers() };

    const res = await createApp({ accessKey: access.getKey }).request('/api/app/sync', init, env, ctx);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    await settled();
    expect(await eventIds(db)).toEqual(['a']);
  });

  it('the handler answers 202 { started: true } and syncs after the response', async () => {
    const { env, db } = await makeEnv();
    const { ctx, settled } = makeCtx();
    const app = new Hono<AppEnv>().post('/sync', startSync);

    const res = await app.request('/sync', { method: 'POST' }, env, ctx);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    await settled();
    expect(await eventIds(db)).toEqual(['a']);
  });
});
