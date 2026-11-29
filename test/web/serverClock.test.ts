import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerClock } from '../../web/display/serverClock';

const SERVER = '2026-10-22T14:00:00Z';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('serverClock', () => {
  it('serverClock uses server time when device clock is 2021', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock();

    clock.update(SERVER, Date.now());

    expect(Math.abs(clock.now() - Date.parse(SERVER))).toBeLessThan(1000);
  });

  it('keeps pace with the device clock after an update', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock();
    clock.update(SERVER, Date.now());

    vi.advanceTimersByTime(90_000);

    expect(clock.now()).toBe(Date.parse(SERVER) + 90_000);
  });

  it('follows the latest update, not the first', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock();
    clock.update(SERVER, Date.now());

    // NTP corrects the device; the next poll measures an offset of nothing.
    vi.setSystemTime(new Date('2026-10-22T14:00:30Z'));
    clock.update('2026-10-22T14:00:30Z', Date.now());

    expect(clock.now()).toBe(Date.parse('2026-10-22T14:00:30Z'));
  });

  it('is the device clock before it has heard from the server', () => {
    vi.setSystemTime(new Date('2026-10-22T09:15:00Z'));
    expect(createServerClock().now()).toBe(Date.parse('2026-10-22T09:15:00Z'));
  });

  it('is never earlier than the cached state it was started from, even if the device says 2021', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock({ floorIso: SERVER });

    expect(clock.now()).toBe(Date.parse(SERVER));
    vi.advanceTimersByTime(45_000);
    expect(clock.now()).toBe(Date.parse(SERVER) + 45_000); // and still moves, on the monotonic clock
  });

  it('prefers a device clock that is ahead of the cached state', () => {
    vi.setSystemTime(new Date('2026-10-22T16:00:00Z'));
    const clock = createServerClock({ floorIso: SERVER });

    expect(clock.now()).toBe(Date.parse('2026-10-22T16:00:00Z'));
  });

  it('drops the cached floor once the server has spoken', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock({ floorIso: '2026-10-22T20:00:00Z' }); // a cache from later than the live answer

    clock.update(SERVER, Date.now());

    expect(clock.now()).toBe(Date.parse(SERVER));
  });

  it('ignores a floor or an update it cannot read', () => {
    vi.setSystemTime(new Date('2026-10-22T09:15:00Z'));
    const clock = createServerClock({ floorIso: 'not a date' });

    clock.update('also not a date', Date.now());

    expect(clock.now()).toBe(Date.parse('2026-10-22T09:15:00Z'));
  });

  it('is live only once the server has spoken: the cached floor and the device clock are guesses', () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    const clock = createServerClock({ floorIso: SERVER });
    expect(createServerClock().isLive()).toBe(false);
    expect(clock.isLive()).toBe(false);

    clock.update('also not a date', Date.now()); // not an answer
    expect(clock.isLive()).toBe(false);

    clock.update(SERVER, Date.now());
    expect(clock.isLive()).toBe(true);
  });
});
