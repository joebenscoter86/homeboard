import { describe, expect, it, vi } from 'vitest';
import type { HomeboardBridge } from '@shared/types';
import { devClock, installDevBridge } from '../../web/display/devOverrides';

describe('devClock', () => {
  it('is the time `?now=` gives, and runs on from it', () => {
    let monotonic = 5_000;
    const clock = devClock('?now=2026-10-22T22:31:00-07:00', () => monotonic)!;
    expect(clock.now()).toBe(Date.parse('2026-10-23T05:31:00Z'));
    monotonic += 90_000;
    expect(clock.now()).toBe(Date.parse('2026-10-23T05:32:30Z'));
  });

  it('counts as heard from the server, which going dark waits for, and is not moved by it', () => {
    const clock = devClock('?now=2026-10-22T22:31:00-07:00')!;
    expect(clock.isLive()).toBe(true);
    clock.update('2021-01-01T00:00:00Z', 0);
    expect(Math.abs(clock.now() - Date.parse('2026-10-23T05:31:00Z'))).toBeLessThan(5_000);
  });

  it('reads a + offset that a query string turned into a space', () => {
    const still = () => 0;
    expect(devClock('?now=2026-10-23T11:01:00+05:30', still)!.now()).toBe(Date.parse('2026-10-23T05:31:00Z'));
    expect(devClock('?now=2026-10-23T11:01:00%2B05:30', still)!.now()).toBe(Date.parse('2026-10-23T05:31:00Z'));
  });

  it('is nothing without the parameter, or with one that is not a time', () => {
    expect(devClock('')).toBeNull();
    expect(devClock('?other=1')).toBeNull();
    expect(devClock('?now=')).toBeNull();
    expect(devClock('?now=tonight')).toBeNull();
  });
});

describe('installDevBridge', () => {
  it('installs a stand-in that logs its calls, and says yes to them', () => {
    const target: { Homeboard?: HomeboardBridge } = {};
    const log = vi.fn();

    expect(installDevBridge(target, log)).toBe(true);
    expect(target.Homeboard!.setBrightness(80)).toBe(true);
    expect(target.Homeboard!.goDark(Date.parse('2026-10-23T13:00:00Z'))).toBe(true);

    expect(log.mock.calls[0]).toEqual(['[homeboard dev] setBrightness', 80]);
    expect(log.mock.calls[1]![0]).toBe('[homeboard dev] goDark');
    expect(log.mock.calls[1]).toContain('2026-10-23T13:00:00.000Z');
  });

  it('reports no health, so the heartbeat sends no kiosk rather than invented numbers', () => {
    const target: { Homeboard?: HomeboardBridge } = {};
    installDevBridge(target, vi.fn());
    expect(JSON.parse(target.Homeboard!.getHealth())).toBeNull();
  });

  it('leaves a real bridge alone', () => {
    const real = { setBrightness: vi.fn(), goDark: vi.fn(), getHealth: () => '{}', version: () => '0.3.0' } as unknown as HomeboardBridge;
    const target = { Homeboard: real };
    expect(installDevBridge(target, vi.fn())).toBe(false);
    expect(target.Homeboard).toBe(real);
  });
});
