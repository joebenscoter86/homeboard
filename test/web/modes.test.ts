import { describe, expect, it } from 'vitest';
import { nextMode } from '../../web/display/logic/modes';
import { pixelShift } from '../../web/display/logic/pixelShift';

type Input = Parameters<typeof nextMode>[0];

const T = 1_800_000_000_000;
const SEC = 1000;
const MIN = 60_000;
const DAY: Input['plan'] = { kind: 'level', level: 255 };
const DARK: Input['plan'] = { kind: 'dark', wakeAtMs: T + 6 * 3_600_000 };

/** Someone touched and was seen at T, and it is T now; the caller moves `nowMs` or the stamps. */
const base: Input = {
  nowMs: T, lastTouchMs: T, lastPresenceMs: T, plan: DAY,
  idle: { homeAfterMs: 2 * MIN, photoAfterMs: 5 * MIN }, nightWakeMs: 60 * SEC, view: 'home',
};
const at = (extra: Partial<Input>) => nextMode({ ...base, ...extra });

describe('nextMode: interactive', () => {
  it('stays on the view it is on while there is touching', () => {
    expect(at({ view: 'week', nowMs: T + 119_999 })).toEqual({ mode: 'interactive', view: 'week' });
  });

  it('home after 2 min idle from week view', () => {
    expect(at({ view: 'week', nowMs: T + 2 * MIN })).toEqual({ mode: 'interactive', view: 'home' });
    expect(at({ view: 'month', nowMs: T + 2 * MIN })).toEqual({ mode: 'interactive', view: 'home' });
    expect(at({ view: 'add', nowMs: T + 2 * MIN })).toEqual({ mode: 'interactive', view: 'home' });
  });

  it('counts the 2 min from the touch, not from presence', () => {
    const view = at({ view: 'week', nowMs: T + 2 * MIN, lastPresenceMs: T + 2 * MIN - 1 }).view;
    expect(view).toBe('home');
  });
});

describe('nextMode: photos', () => {
  it('photos after 5 min without touch or presence', () => {
    expect(at({ nowMs: T + 5 * MIN - 1 }).mode).toBe('interactive');
    expect(at({ nowMs: T + 5 * MIN })).toEqual({ mode: 'photos', view: 'home' });
  });

  it('presence keeps it interactive', () => {
    // The last touch was 10 min ago, but someone was seen a minute ago.
    const s = { nowMs: T + 10 * MIN, lastTouchMs: T, lastPresenceMs: T + 9 * MIN };
    expect(at(s)).toEqual({ mode: 'interactive', view: 'home' });
    // Five minutes after that sighting, with nobody since, it gives way to photos.
    expect(at({ ...s, nowMs: T + 14 * MIN }).mode).toBe('photos');
  });

  it('a touch keeps it interactive too', () => {
    expect(at({ nowMs: T + 10 * MIN, lastTouchMs: T + 8 * MIN, lastPresenceMs: T }).mode).toBe('interactive');
  });

  it('stays on the board for as long as nobody comes, photos or not: the board needs none', () => {
    // The input has no photo count: with none, the board is the cork surface, the notes and the day.
    for (const nowMs of [T + 5 * MIN, T + 60 * MIN, T + 20 * 3_600_000]) {
      expect(at({ nowMs }), String(nowMs)).toEqual({ mode: 'photos', view: 'home' });
    }
  });

  it('leaves photos mode for interactive when someone is seen', () => {
    expect(at({ nowMs: T + 30 * MIN, lastPresenceMs: T + 30 * MIN }).mode).toBe('interactive');
  });

  it('follows the configured idle times', () => {
    const idle = { homeAfterMs: 30 * SEC, photoAfterMs: 90 * SEC };
    expect(at({ idle, nowMs: T + 89 * SEC }).mode).toBe('interactive');
    expect(at({ idle, nowMs: T + 90 * SEC }).mode).toBe('photos');
  });
});

describe('nextMode: night', () => {
  const night = (extra: Partial<Input>) => at({ plan: DARK, lastTouchMs: -Infinity, lastPresenceMs: -Infinity, ...extra });

  it('is dark when the plan is dark and nobody has come near', () => {
    expect(night({})).toEqual({ mode: 'night-dark', view: 'home' });
  });

  it('night-wake lasts 60 s after presence then night-dark', () => {
    expect(night({ nowMs: T + 59_999, lastPresenceMs: T })).toEqual({ mode: 'night-wake', view: 'home' });
    expect(night({ nowMs: T + 60_000, lastPresenceMs: T })).toEqual({ mode: 'night-dark', view: 'home' });
  });

  it('a touch wakes it the same way', () => {
    expect(night({ nowMs: T + 59_999, lastTouchMs: T }).mode).toBe('night-wake');
    expect(night({ nowMs: T + 60_000, lastTouchMs: T }).mode).toBe('night-dark');
  });

  it('keeps waking for as long as there is something new, counted from the latest', () => {
    expect(night({ nowMs: T + 100 * SEC, lastTouchMs: T, lastPresenceMs: T + 50 * SEC }).mode).toBe('night-wake');
  });

  it('follows the configured wake time', () => {
    expect(night({ nightWakeMs: 10 * SEC, nowMs: T + 10 * SEC, lastTouchMs: T }).mode).toBe('night-dark');
  });

  it('is never interactive or photos at night, whatever the idle times say', () => {
    for (const nowMs of [T, T + 30 * SEC, T + 6 * MIN, T + 60 * MIN]) {
      expect(['night-dark', 'night-wake']).toContain(night({ nowMs, lastTouchMs: T, view: 'week' }).mode);
    }
  });

  it('is Home at night once a tap on the night clock opened it, on the view it is on', () => {
    expect(night({ nightOpen: true, nowMs: T + 90 * SEC, lastTouchMs: T, view: 'week' })).toEqual({
      mode: 'interactive', view: 'week',
    });
  });

  it('comes back from the night as interactive on the home view', () => {
    expect(at({ plan: DAY, view: 'month', nowMs: T + 60 * MIN, lastPresenceMs: T + 60 * MIN })).toEqual({
      mode: 'interactive', view: 'home',
    });
  });
});

describe('pixelShift', () => {
  const minute = (n: number) => 1_800_000_000_000 - (1_800_000_000_000 % MIN) + n * MIN;

  it('pixelShift stable within a minute and within ±2', () => {
    for (let n = 0; n < 200; n++) {
      const first = pixelShift(minute(n));
      expect(pixelShift(minute(n) + 59_999), `minute ${n}`).toEqual(first);
      for (const axis of [first.x, first.y]) {
        expect(Number.isInteger(axis)).toBe(true);
        expect(Math.abs(axis)).toBeLessThanOrEqual(2);
      }
    }
  });

  it('changes at every new minute, so nothing sits on the same pixels for long', () => {
    for (let n = 0; n < 200; n++) {
      expect(pixelShift(minute(n + 1)), `minute ${n}`).not.toEqual(pixelShift(minute(n)));
    }
  });

  it('is deterministic and uses the whole ±2 range', () => {
    const seen = new Set<string>();
    for (let n = 0; n < 100; n++) {
      const a = pixelShift(minute(n));
      expect(pixelShift(minute(n))).toEqual(a);
      seen.add(`${a.x},${a.y}`);
    }
    expect(seen.size).toBe(25);
  });

  it('moves one pixel at a time, so the shift is not noticed', () => {
    for (let n = 0; n < 100; n++) {
      const a = pixelShift(minute(n));
      const b = pixelShift(minute(n + 1));
      expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeLessThanOrEqual(1);
    }
  });
});
