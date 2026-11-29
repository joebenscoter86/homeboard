import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createCalendar, updateCalendar } from '../src/db/repos';
import { getSettings, setSetting, type Settings } from '../src/db/settings';
import { evaluateAlerts } from '../src/health/alerts';
import { makeAlert, type AlertFn } from '../src/shell/alert';
import { zonedToUtc } from '../src/time/tz';
import { addDevice, type TestDevice } from './helpers/device';
import { makeD1 } from './helpers/d1';

const TZ = 'America/Los_Angeles'; // the default time zone; PDT (UTC-7) on these dates
const MIN = 60_000;

/** Epoch ms of local wall time `time` (HH:MM) on `date`. */
const local = (time: string, date = '2026-10-22'): number => Date.parse(zonedToUtc(date, time, TZ));

let db: D1Database;
let device: TestDevice;
let settings: Settings;
let alert: Mock<AlertFn>;

beforeEach(async () => {
  db = makeD1();
  device = await addDevice(db);
  settings = await getSettings(db);
  alert = vi.fn<AlertFn>(async () => true);
});

const run = (now: number) => evaluateAlerts({ db, now, settings, alert });

async function beat(deviceId: string, at: number, socTempC: number | null = 50): Promise<void> {
  await db
    .prepare(
      'INSERT INTO heartbeats (device_id, at, uptime_s, soc_temp_c, free_mem_mb, dark_strategy, pir, app_version) VALUES (?, ?, 1000, ?, 400, ?, ?, ?)',
    )
    .bind(deviceId, new Date(at).toISOString(), socTempC, 'screen-sleep', 'ok', '0.1.0')
    .run();
}

const incidents = async () =>
  (await db.prepare('SELECT * FROM alerts ORDER BY opened_at').all<Record<string, string | null>>()).results;

describe('heartbeat gap alert', () => {
  it('gap alert fires at 31 min inside the window', async () => {
    await beat(device.id, local('10:00'));

    expect(await run(local('10:30'))).toEqual([]); // 30 min is not more than 30
    expect(alert).not.toHaveBeenCalled();
    expect(await incidents()).toEqual([]);

    expect(await run(local('10:31'))).toEqual(['heartbeat']);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Homeboard: frame offline', 'No heartbeat for 31 min.');
    const [row] = await incidents();
    expect(row).toMatchObject({ kind: 'heartbeat', subject: device.id, resolved_at: null });
    expect(row!.notified_at).toBe(new Date(local('10:31')).toISOString());
  });

  it('no gap alert at 23:00', async () => {
    await beat(device.id, local('21:30'));

    expect(await run(local('23:00'))).toEqual([]);

    expect(alert).not.toHaveBeenCalled();
    expect(await incidents()).toEqual([]);
  });

  it('does not alert a frame that sleeps overnight until 31 min after the window opens at 06:00', async () => {
    await beat(device.id, local('22:29', '2026-10-21')); // screen-sleep: heartbeats paused for the night

    expect(await run(local('06:05'))).toEqual([]); // 7 h since the last beat, but the clock starts at 06:00
    expect(await run(local('06:30'))).toEqual([]);
    expect(alert).not.toHaveBeenCalled();

    expect(await run(local('06:31'))).toEqual(['heartbeat']); // it should have woken by now
    expect(alert).toHaveBeenCalledWith('Homeboard: frame offline', 'No heartbeat for 31 min.');
  });

  it('measures a frame with no heartbeats yet from when it was paired', async () => {
    await db.prepare('UPDATE devices SET created_at = ? WHERE id = ?').bind(new Date(local('09:00')).toISOString(), device.id).run();

    expect(await run(local('09:30'))).toEqual([]);
    expect(await run(local('10:01'))).toEqual(['heartbeat']);
    expect(alert).toHaveBeenCalledWith('Homeboard: frame offline', 'No heartbeat for 61 min.');
  });

  it('ignores a revoked frame', async () => {
    const revoked = await addDevice(db, { revokedAt: '2026-10-20T00:00:00.000Z' });
    await beat(revoked.id, local('08:00'));
    await beat(device.id, local('11:29'));

    expect(await run(local('11:30'))).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('raises one incident per frame, and returns the kind once', async () => {
    const second = await addDevice(db);
    await beat(device.id, local('10:00'));
    await beat(second.id, local('10:00'));

    expect(await run(local('10:40'))).toEqual(['heartbeat']);

    expect(alert).toHaveBeenCalledTimes(2);
    expect((await incidents()).map((row) => row.subject).sort()).toEqual([device.id, second.id].sort());
  });

  it('names no frame in the message', async () => {
    await beat(device.id, local('10:00'));
    await run(local('10:40'));

    const [title, message] = alert.mock.calls[0]!;
    expect(`${title} ${message}`).not.toContain(device.id);
    expect(`${title} ${message}`).not.toContain('Kitchen');
  });
});

describe('incidents', () => {
  it('alert notifies once per incident and resolves', async () => {
    await beat(device.id, local('10:00'));

    expect(await run(local('10:31'))).toEqual(['heartbeat']);
    expect(await run(local('10:36'))).toEqual([]); // still down: no second message
    expect(await run(local('10:41'))).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(1);
    expect((await incidents()).map((row) => row.resolved_at)).toEqual([null]);

    await beat(device.id, local('10:44')); // the frame is back
    expect(await run(local('10:45'))).toEqual([]);
    const [first] = await incidents();
    expect(first!.resolved_at).toBe(new Date(local('10:45')).toISOString());

    // A later outage is a new incident, and it notifies again.
    expect(await run(local('11:20'))).toEqual(['heartbeat']);
    expect(alert).toHaveBeenCalledTimes(2);
    expect((await incidents()).map((row) => [row.resolved_at === null, row.notified_at !== null])).toEqual([
      [false, true],
      [true, true],
    ]);
  });

  it('retries a send that failed on the next run, and then stops', async () => {
    await beat(device.id, local('10:00'));
    alert.mockResolvedValueOnce(false);

    expect(await run(local('10:31'))).toEqual([]);
    expect((await incidents())[0]!.notified_at).toBeNull(); // opened, but nobody has been told

    expect(await run(local('10:36'))).toEqual(['heartbeat']);
    expect((await incidents())[0]!.notified_at).toBe(new Date(local('10:36')).toISOString());

    expect(await run(local('10:41'))).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(await incidents()).toHaveLength(1);
  });

  it('treats an alert function that throws as a failed send, naming only the error', async () => {
    await beat(device.id, local('10:00'));
    alert.mockRejectedValueOnce(new Error('secret-topic-name'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await run(local('10:31'))).toEqual([]);

    expect(log.mock.calls).toEqual([['Alert send failed:', 'Error']]);
    expect((await incidents())[0]!.notified_at).toBeNull();
    log.mockRestore();
  });

  it('heartbeat incidents are neither opened nor resolved outside the window', async () => {
    await beat(device.id, local('21:30'));
    expect(await run(local('22:10'))).toEqual(['heartbeat']); // 40 min, and the window is open until 22:30

    expect(await run(local('23:00'))).toEqual([]); // outside: nothing new, nothing closed
    expect(await run(local('03:00', '2026-10-23'))).toEqual([]);
    expect((await incidents()).map((row) => row.resolved_at)).toEqual([null]);

    // The window opens at 06:00. The frame is still silent, but the 30 min start then, so this is not a
    // new outage, and the old incident is not resolved only to be raised again at 06:31.
    expect(await run(local('06:10', '2026-10-23'))).toEqual([]);
    expect(await run(local('06:31', '2026-10-23'))).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(await incidents()).toHaveLength(1);
  });

  it('a fresh heartbeat resolves a heartbeat incident even outside the window', async () => {
    await beat(device.id, local('21:30'));
    await run(local('22:10'));

    await beat(device.id, local('23:05'));
    expect(await run(local('23:06'))).toEqual([]);

    expect((await incidents())[0]!.resolved_at).toBe(new Date(local('23:06')).toISOString());
  });

  it('resolves the heartbeat incident of a frame that is then revoked', async () => {
    await beat(device.id, local('10:00'));
    await run(local('10:40'));

    await db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').bind('2026-10-22T18:00:00.000Z', device.id).run();
    await run(local('10:45'));

    expect((await incidents())[0]!.resolved_at).not.toBeNull();
  });

  it('an unset topic leaves the incident un-notified, to be retried once there is one', async () => {
    const send = makeAlert({});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await beat(device.id, local('10:00'));

    expect(await evaluateAlerts({ db, now: local('10:31'), settings, alert: send })).toEqual([]);

    expect((await incidents())[0]!.notified_at).toBeNull();
    warn.mockRestore();
  });
});

describe('sync alert', () => {
  const NOW = local('10:00');
  const failFor = (min: number, lastError: string | null = '403') =>
    updateCalendar(db, 'cal-alex', { failingSince: new Date(NOW - min * MIN).toISOString(), lastError });

  beforeEach(async () => {
    await createCalendar(db, { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex' });
    await beat(device.id, NOW - MIN); // the frame is fine; only the sync is not
  });

  it('sync alert after 15 min of failing_since', async () => {
    await failFor(15);
    expect(await run(NOW)).toEqual([]); // 15 min is not more than 15
    expect(await incidents()).toEqual([]);

    await failFor(16);
    expect(await run(NOW)).toEqual(['sync']);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Homeboard: calendar sync failing',
      'A calendar has failed to sync for 16 min (status 403).',
    );
    expect((await incidents())[0]).toMatchObject({ kind: 'sync', subject: 'cal-alex', resolved_at: null });
  });

  it('notifies once, then resolves when the calendar syncs again', async () => {
    await failFor(20);
    expect(await run(NOW)).toEqual(['sync']);
    expect(await run(NOW + 5 * MIN)).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(1);

    await updateCalendar(db, 'cal-alex', { failingSince: null, lastError: null });
    expect(await run(NOW + 10 * MIN)).toEqual([]);

    expect((await incidents())[0]!.resolved_at).toBe(new Date(NOW + 10 * MIN).toISOString());
  });

  it('puts no calendar id, label or address in the message', async () => {
    await failFor(20);
    await run(NOW);

    const text = alert.mock.calls.flat().join(' ');
    for (const household of ['cal-alex', 'Alex', 'alex@example.com', 'example.com']) expect(text).not.toContain(household);
  });

  it('describes a non-HTTP failure by its code, and drops anything else', async () => {
    await failFor(20, 'timeout');
    await run(NOW);
    expect(alert).toHaveBeenLastCalledWith('Homeboard: calendar sync failing', 'A calendar has failed to sync for 20 min (timeout).');

    await updateCalendar(db, 'cal-alex', { failingSince: null });
    await run(NOW + MIN); // resolves the first incident
    await failFor(20, 'Could not read https://example.com/private.ics');
    await run(NOW + 2 * MIN);
    expect(alert).toHaveBeenLastCalledWith('Homeboard: calendar sync failing', 'A calendar has failed to sync for 22 min.');
  });

  it('ignores a hidden calendar and resolves its incident once it is hidden', async () => {
    await failFor(20);
    await run(NOW);

    await updateCalendar(db, 'cal-alex', { displayMode: 'hidden' });
    expect(await run(NOW + MIN)).toEqual([]);
    expect((await incidents())[0]!.resolved_at).not.toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('is not held back by the alert window: a calendar failing at night is still told', async () => {
    await db.prepare('DELETE FROM heartbeats').run();
    const night = local('02:00');
    await updateCalendar(db, 'cal-alex', { failingSince: new Date(night - 20 * MIN).toISOString(), lastError: '500' });

    expect(await run(night)).toEqual(['sync']);
  });

  it('returns the kinds notified in order', async () => {
    await db.prepare('DELETE FROM heartbeats').run();
    await beat(device.id, NOW - 40 * MIN);
    await failFor(20);

    expect(await run(NOW)).toEqual(['heartbeat', 'sync']);
  });
});

describe('heat alert', () => {
  const NOW = local('10:10');
  /** A beat a minute from `NOW - 10 min` to `NOW`, all at `temp`. */
  const hotFor = async (temp: number) => {
    for (let m = 10; m >= 0; m--) await beat(device.id, NOW - m * MIN, temp);
  };

  it('heat alert needs 10 min above 70', async () => {
    // Hot for the last 5 min, but 10 min ago it was cool: the 10 min are not all above 70.
    await beat(device.id, NOW - 10 * MIN, 60);
    for (let m = 5; m >= 0; m--) await beat(device.id, NOW - m * MIN, 72);
    expect(await run(NOW)).toEqual([]);
    expect(alert).not.toHaveBeenCalled();

    // Hot at every beat of the last 10 min.
    await db.prepare('UPDATE heartbeats SET soc_temp_c = 72 WHERE soc_temp_c < 70').run();
    for (let m = 9; m >= 6; m--) await beat(device.id, NOW - m * MIN, 72);
    expect(await run(NOW)).toEqual(['heat']);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith(
      'Homeboard: frame running hot',
      'Temperature has stayed above 70 °C for 10 min (now 72 °C).',
    );
  });

  it('needs at least two samples', async () => {
    await beat(device.id, NOW - MIN, 80);

    expect(await run(NOW)).toEqual([]);

    await beat(device.id, NOW, 80);
    expect(await run(NOW)).toEqual(['heat']);
  });

  it('one beat at or below 70 clears the case', async () => {
    await hotFor(72);
    await db.prepare('UPDATE heartbeats SET soc_temp_c = 70 WHERE at = ?').bind(new Date(NOW - 4 * MIN).toISOString()).run();

    expect(await run(NOW)).toEqual([]);
  });

  it('a beat with no temperature is not hot', async () => {
    await hotFor(72);
    await db.prepare('UPDATE heartbeats SET soc_temp_c = NULL WHERE at = ?').bind(new Date(NOW - 4 * MIN).toISOString()).run();

    expect(await run(NOW)).toEqual([]);
  });

  it('ignores beats from before the last 10 min', async () => {
    for (let m = 40; m >= 11; m--) await beat(device.id, NOW - m * MIN, 50); // cool, but long ago
    await beat(device.id, NOW - 5 * MIN, 80);
    await beat(device.id, NOW, 80);

    expect(await run(NOW)).toEqual(['heat']);
  });

  it('notifies once, and resolves when the frame cools', async () => {
    await hotFor(72);
    expect(await run(NOW)).toEqual(['heat']);
    expect(await run(NOW + MIN)).toEqual([]);
    expect(alert).toHaveBeenCalledTimes(1);

    await beat(device.id, NOW + 2 * MIN, 55);
    expect(await run(NOW + 2 * MIN)).toEqual([]);

    expect((await incidents())[0]!.resolved_at).toBe(new Date(NOW + 2 * MIN).toISOString());
  });

  it('is not held back by the alert window', async () => {
    const night = local('02:10');
    for (let m = 10; m >= 0; m--) await beat(device.id, night - m * MIN, 75);

    expect(await run(night)).toEqual(['heat']);
  });
});

describe('makeAlert', () => {
  afterEach(() => vi.restoreAllMocks());

  it('posts the message to the topic on ntfy.sh and says whether it got through', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok'));

    const sent = await makeAlert({ ntfyTopic: 'topic-abc', fetchImpl })('A title', 'A message');

    expect(sent).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://ntfy.sh/topic-abc');
    expect(init).toMatchObject({ method: 'POST', body: 'A message', headers: { Title: 'A title', Priority: 'high', Tags: 'warning' } });
    expect(init.signal).toBeInstanceOf(AbortSignal); // a hung ntfy cannot hold the cron open
  });

  it('with no topic, logs a warning and reports that nothing was sent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn();

    expect(await makeAlert({ fetchImpl })('A title', 'A message')).toBe(false);

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([['[alert:no-channel]', 'A title', 'A message']]);
  });

  it('reports false for an error status, logging the status and not the topic', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response('no', { status: 429 }));

    expect(await makeAlert({ ntfyTopic: 'topic-abc', fetchImpl })('A title', 'A message')).toBe(false);

    expect(error.mock.calls).toEqual([['[alert:ntfy]', 'A title', 429]]);
  });

  it('reports false when the request fails, and redacts the topic from what it logs', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect failed for https://ntfy.sh/topic-abc');
    });

    expect(await makeAlert({ ntfyTopic: 'topic-abc', fetchImpl })('A title', 'A message')).toBe(false);

    expect(error.mock.calls).toEqual([['[alert:failed]', 'A title', 'connect failed for https://ntfy.sh/[secret]']]);
  });
});

describe('the alert window setting', () => {
  it('follows alertWindow from the settings, not 06:00–22:30', async () => {
    await setSetting(db, 'alertWindow', { from: '08:00', to: '20:00' });
    settings = await getSettings(db);
    await beat(device.id, local('06:00'));

    expect(await run(local('07:00'))).toEqual([]); // before 08:00
    expect(await run(local('08:31'))).toEqual(['heartbeat']); // the clock started at 08:00
    expect(alert).toHaveBeenCalledWith('Homeboard: frame offline', 'No heartbeat for 31 min.');
  });

  it('handles a window that runs past midnight', async () => {
    await setSetting(db, 'alertWindow', { from: '18:00', to: '02:00' });
    settings = await getSettings(db);
    await beat(device.id, local('23:00', '2026-10-21'));

    expect(await run(local('00:10'))).toEqual(['heartbeat']); // inside the window, 70 min after the last beat
    expect(await run(local('12:00'))).toEqual([]);
  });
});
