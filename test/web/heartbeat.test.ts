import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KioskHealth } from '@shared/types';
import { startHeartbeat } from '../../web/display/heartbeat';

const HEALTH: KioskHealth = {
  socTempC: null, freeMemMb: 300, uptimeS: 500, kioskVersion: '0.3.0', pir: 'none', darkStrategy: 'screen-sleep',
};

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('heartbeat', () => {
  it('posts at once and then every 60 s, with the app version and the kiosk health', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    const readHealth = vi.fn(() => HEALTH);

    const stop = startHeartbeat('0.1.0', { fetchImpl, readHealth });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/display/heartbeat');
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(bodyOf(fetchImpl.mock.calls[0]!)).toEqual({ appVersion: '0.1.0', kiosk: HEALTH });

    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(readHealth).toHaveBeenCalledTimes(3); // read fresh for every beat
    stop();
  });

  it('sends kiosk null where there is no kiosk', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));

    const stop = startHeartbeat('0.1.0', { fetchImpl, readHealth: () => null });
    await vi.advanceTimersByTimeAsync(0);

    expect(bodyOf(fetchImpl.mock.calls[0]!)).toEqual({ appVersion: '0.1.0', kiosk: null });
    stop();
  });

  it('shrugs off failures and keeps its schedule', async () => {
    const replies = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => new Response('nope', { status: 500 }),
      () => new Response('{"error":"unpaired"}', { status: 401 }),
      () => new Response(null, { status: 204 }),
    ];
    let i = 0;
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => replies[i++]!());

    const stop = startHeartbeat('0.1.0', { fetchImpl, readHealth: () => null });
    await vi.advanceTimersByTimeAsync(3 * 60_000);

    expect(fetchImpl).toHaveBeenCalledTimes(4);
    stop();
  });

  it('does not let a hung request stop the beats', async () => {
    const fetchImpl = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => {}));

    const stop = startHeartbeat('0.1.0', { fetchImpl, readHealth: () => null });
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(fetchImpl).toHaveBeenCalledTimes(6);
    stop();
  });

  it('stops when told to', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));

    const stop = startHeartbeat('0.1.0', { fetchImpl, readHealth: () => null });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
