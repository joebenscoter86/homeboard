// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { canLoadPage, scheduleCrashReload, CRASH_RELOAD_DELAY_MS, CRASH_RELOAD_GAP_MS, PROBE_TIMEOUT_MS } from '../../web/display/reload';

const STAMP_KEY = 'hb:crashReloadAt';
const clock = { now: () => Date.now() };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-22T14:00:00Z'));
  localStorage.clear();
  vi.stubGlobal('location', { pathname: '/display/', reload: vi.fn() });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('canLoadPage', () => {
  it('is true when the page itself answers, asked for fresh and through whatever worker is in control', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('<html></html>', { status: 200 }));

    expect(await canLoadPage({ fetchImpl })).toBe(true);

    expect(fetchImpl).toHaveBeenCalledWith('/display/', expect.objectContaining({ cache: 'no-store' }));
  });

  it('is false for an error status, a failed request and a request that hangs', async () => {
    expect(await canLoadPage({ fetchImpl: async () => new Response('bad gateway', { status: 502 }) })).toBe(false);
    expect(await canLoadPage({ fetchImpl: async () => Promise.reject(new TypeError('Failed to fetch')) })).toBe(false);

    const hung = canLoadPage({ fetchImpl: () => new Promise<Response>(() => {}) });
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    expect(await hung).toBe(false);
  });
});

describe('scheduleCrashReload', () => {
  const start = (canReload: () => Promise<boolean> = async () => true) => {
    const reload = vi.fn<() => void>();
    const stop = scheduleCrashReload({ clock, canReload, reload });
    return { reload, stop };
  };

  it('reloads a little after the crash, once the page is known to load', async () => {
    const { reload } = start();

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_DELAY_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload while the page cannot be loaded, and asks again every minute', async () => {
    const canReload: Mock<() => Promise<boolean>> = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const { reload } = start(canReload);

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_DELAY_MS);
    expect(canReload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(canReload).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads at most once in ten minutes, however many crashes come: the next waits out the rest of the gap', async () => {
    const first = start();
    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_DELAY_MS);
    expect(first.reload).toHaveBeenCalledTimes(1);

    // The page that came back crashed again, a minute later.
    await vi.advanceTimersByTimeAsync(30_000);
    const second = start();
    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_GAP_MS + CRASH_RELOAD_DELAY_MS - 60_000 - 1); // just short of ten minutes since the first reload
    expect(second.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(second.reload).toHaveBeenCalledTimes(1);
  });

  it('is not held up by a stamp from the future (the clock was set back)', async () => {
    localStorage.setItem(STAMP_KEY, String(Date.now() + 3 * 60 * 60_000));
    const { reload } = start();

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_DELAY_MS);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload if it cannot record that it did, since it could then do so in a loop', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    const { reload } = start();

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_GAP_MS);

    expect(reload).not.toHaveBeenCalled();
  });

  it('says when it is done, after it reloads', async () => {
    const onSettled = vi.fn<() => void>();
    scheduleCrashReload({ clock, canReload: async () => true, reload: vi.fn(), onSettled });

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_DELAY_MS);

    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled', async () => {
    const { reload, stop } = start();
    stop();

    await vi.advanceTimersByTimeAsync(CRASH_RELOAD_GAP_MS);

    expect(reload).not.toHaveBeenCalled();
  });
});
