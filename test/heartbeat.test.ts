import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHeartbeat } from '../src/health/heartbeat';
import { DARK_STRATEGIES, PIR_STATES } from '../src/shared/kiosk';
import type { KioskHealth } from '../src/shared/types';
import { createApp } from '../src/worker';
import { accessEnv, PAGE_ORIGIN } from './helpers/access';
import { addDevice, type TestDevice } from './helpers/device';
import { makeD1 } from './helpers/d1';

const KIOSK: KioskHealth = {
  socTempC: 51.5, freeMemMb: 412, uptimeS: 86_400, kioskVersion: '0.3.0', pir: 'ok', darkStrategy: 'screen-sleep',
};
const NOW = '2026-10-22T17:00:00.123Z';

let db: D1Database;
let device: TestDevice;
const app = createApp();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db = makeD1();
  device = await addDevice(db);
});

afterEach(() => {
  vi.useRealTimers();
});

const post = (body: unknown, cookie: string | null = device.cookie) =>
  app.request(
    '/api/display/heartbeat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', Origin: PAGE_ORIGIN, ...(cookie ? { cookie } : {}) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    accessEnv(db),
  );

const heartbeats = async () => (await db.prepare('SELECT * FROM heartbeats ORDER BY at').all()).results;
const deviceRow = () =>
  db.prepare('SELECT app_version, kiosk_version FROM devices WHERE id = ?').bind(device.id).first();

describe('POST /api/display/heartbeat', () => {
  it('heartbeat stores kiosk health', async () => {
    const res = await post({ appVersion: '0.1.0', kiosk: KIOSK });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(await heartbeats()).toEqual([
      {
        device_id: device.id, at: NOW, uptime_s: 86_400, soc_temp_c: 51.5, free_mem_mb: 412,
        dark_strategy: 'screen-sleep', pir: 'ok', app_version: '0.1.0',
      },
    ]);
    expect(await deviceRow()).toEqual({ app_version: '0.1.0', kiosk_version: '0.3.0' });
  });

  it('heartbeat with kiosk null is accepted', async () => {
    await db.prepare('UPDATE devices SET kiosk_version = ? WHERE id = ?').bind('0.2.0', device.id).run();

    const res = await post({ appVersion: '0.1.1', kiosk: null });

    expect(res.status).toBe(204);
    expect(await heartbeats()).toEqual([
      {
        device_id: device.id, at: NOW, uptime_s: null, soc_temp_c: null, free_mem_mb: null,
        dark_strategy: null, pir: null, app_version: '0.1.1',
      },
    ]);
    // The page's version moves; the kiosk's stays what the last kiosk heartbeat said.
    expect(await deviceRow()).toEqual({ app_version: '0.1.1', kiosk_version: '0.2.0' });
  });

  it('accepts a kiosk with no thermal zone (socTempC null)', async () => {
    expect((await post({ appVersion: '0.1.0', kiosk: { ...KIOSK, socTempC: null } })).status).toBe(204);
    expect((await heartbeats())[0]).toMatchObject({ soc_temp_c: null, uptime_s: 86_400 });
  });

  it('stamps the row with the server clock and ignores a second beat in the same millisecond', async () => {
    expect((await post({ appVersion: '0.1.0', kiosk: null })).status).toBe(204);
    expect((await post({ appVersion: '0.1.0', kiosk: null })).status).toBe(204);

    expect((await heartbeats()).map((row) => row.at)).toEqual([NOW]);
  });

  it('is refused with 401 without the device cookie, storing nothing', async () => {
    expect((await post({ appVersion: '0.1.0', kiosk: null }, null)).status).toBe(401);
    expect((await post({ appVersion: '0.1.0', kiosk: null }, 'hb_device=not-a-token')).status).toBe(401);
    expect(await heartbeats()).toEqual([]);
  });

  it('is refused with 401 for a revoked frame', async () => {
    const revoked = await addDevice(db, { revokedAt: '2026-10-01T00:00:00.000Z' });
    expect((await post({ appVersion: '0.1.0', kiosk: null }, revoked.cookie)).status).toBe(401);
    expect(await heartbeats()).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['text that is not JSON', '{nope'],
    ['JSON null', 'null'],
    ['a JSON array', []],
    ['no appVersion', { kiosk: null }],
    ['an appVersion that is not a string', { appVersion: 1, kiosk: null }],
    ['an appVersion that is too long', { appVersion: 'v'.repeat(65), kiosk: null }],
    ['no kiosk key', { appVersion: '0.1.0' }],
    ['a kiosk that is a string', { appVersion: '0.1.0', kiosk: 'ok' }],
    ['a kiosk that is an array', { appVersion: '0.1.0', kiosk: [] }],
    ['an empty kiosk', { appVersion: '0.1.0', kiosk: {} }],
    ['a kiosk without socTempC', { appVersion: '0.1.0', kiosk: { ...KIOSK, socTempC: undefined } }],
    ['a socTempC that is a string', { appVersion: '0.1.0', kiosk: { ...KIOSK, socTempC: '51' } }],
    ['a freeMemMb that is a string', { appVersion: '0.1.0', kiosk: { ...KIOSK, freeMemMb: '412' } }],
    ['an uptimeS that is null', { appVersion: '0.1.0', kiosk: { ...KIOSK, uptimeS: null } }],
    ['a kioskVersion that is a number', { appVersion: '0.1.0', kiosk: { ...KIOSK, kioskVersion: 3 } }],
    ['a kioskVersion that is too long', { appVersion: '0.1.0', kiosk: { ...KIOSK, kioskVersion: 'k'.repeat(65) } }],
    ['a pir that is not one of the three', { appVersion: '0.1.0', kiosk: { ...KIOSK, pir: 'maybe' } }],
    ['a darkStrategy that is not one of the five', { appVersion: '0.1.0', kiosk: { ...KIOSK, darkStrategy: 'always-on' } }],
  ])('answers 400 and stores nothing for %s', async (_name, body) => {
    const res = await post(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'malformed heartbeat' });
    expect(await heartbeats()).toEqual([]);
    expect(await deviceRow()).toEqual({ app_version: null, kiosk_version: null });
  });
});

describe('parseHeartbeat', () => {
  it('keeps the contract fields and drops unknown keys, at either level', () => {
    expect(parseHeartbeat({ appVersion: '0.1.0', extra: 1, kiosk: { ...KIOSK, extra: 'x' } })).toEqual({
      appVersion: '0.1.0',
      kiosk: KIOSK,
    });
    expect(Object.keys(parseHeartbeat({ appVersion: '0.1.0', extra: 1, kiosk: null })!)).toEqual(['appVersion', 'kiosk']);
  });

  it.each([NaN, Infinity, -Infinity])('refuses %s for any number (JSON cannot carry one, but the check is strict)', (bad) => {
    for (const field of ['socTempC', 'freeMemMb', 'uptimeS'] as const) {
      expect(parseHeartbeat({ appVersion: '0.1.0', kiosk: { ...KIOSK, [field]: bad } })).toBeNull();
    }
  });

  it('accepts a negative temperature (a cold room) and a zero uptime', () => {
    expect(parseHeartbeat({ appVersion: '0.1.0', kiosk: { ...KIOSK, socTempC: -4, uptimeS: 0 } })).not.toBeNull();
  });

  it('accepts every darkStrategy and pir the contract names', () => {
    for (const darkStrategy of ['backlight-root', 'brightness-zero', 'screen-sleep', 'system-init', 'min-brightness']) {
      expect(parseHeartbeat({ appVersion: '0.1.0', kiosk: { ...KIOSK, darkStrategy } })).not.toBeNull();
    }
    for (const pir of ['ok', 'none', 'error']) {
      expect(parseHeartbeat({ appVersion: '0.1.0', kiosk: { ...KIOSK, pir } })).not.toBeNull();
    }
  });
});

describe('the kiosk enums', () => {
  it('are the contract values, shared by the heartbeat check and the display bridge', () => {
    expect(PIR_STATES).toEqual(['ok', 'none', 'error']);
    expect(DARK_STRATEGIES).toEqual(['backlight-root', 'brightness-zero', 'screen-sleep', 'system-init', 'min-brightness']);
  });
});
