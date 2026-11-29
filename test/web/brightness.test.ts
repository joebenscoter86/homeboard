import { describe, expect, it } from 'vitest';
import type { DisplayConfig } from '@shared/types';
import { localMinutes } from '@time/tz';
import { brightnessPlan } from '../../web/display/logic/brightness';

const TZ = 'America/Los_Angeles';
const CFG: DisplayConfig['brightness'] = {
  dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30',
  day: 255, evening: 80, nightWake: 40, nightWakeMs: 60_000,
};

/** The plan at an instant, with the local minute worked out the way the display does it. */
const planAt = (iso: string, cfg = CFG) => {
  const nowMs = Date.parse(iso);
  return brightnessPlan(localMinutes(nowMs, TZ), nowMs, cfg, TZ);
};

describe('brightnessPlan', () => {
  it('05:59 is dark with wake at 06:00 local', () => {
    // 05:59 PDT on Thursday 2026-10-22 is 12:59Z; the wake is 06:00 PDT, 13:00Z.
    expect(planAt('2026-10-22T12:59:00Z')).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-10-22T13:00:00Z') });
  });

  it('06:00 day 255', () => {
    expect(planAt('2026-10-22T13:00:00Z')).toEqual({ kind: 'level', level: 255 });
  });

  it('21:00 evening 80', () => {
    // 20:59 is still day; 21:00 PDT is 04:00Z the next day.
    expect(planAt('2026-10-23T03:59:00Z')).toEqual({ kind: 'level', level: 255 });
    expect(planAt('2026-10-23T04:00:00Z')).toEqual({ kind: 'level', level: 80 });
  });

  it('is evening until 22:30 and dark from 22:30', () => {
    expect(planAt('2026-10-23T05:29:00Z')).toEqual({ kind: 'level', level: 80 }); // 22:29
    expect(planAt('2026-10-23T05:30:00Z')).toMatchObject({ kind: 'dark' }); // 22:30
  });

  it('after midnight the wake is 06:00 the same day, not the next', () => {
    // 00:15 PDT on 2026-10-23 is 07:15Z.
    expect(planAt('2026-10-23T07:15:00Z')).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-10-23T13:00:00Z') });
  });

  it('22:30 dark until next 06:00 across the DST change on 2026-11-01', () => {
    // Friday 22:30 PDT (05:30Z on the 1st). The clocks go back at 02:00 on the 1st, so the night is
    // 9.5 hours, not 7.5: 06:00 is then PST (UTC-8), which is 14:00Z.
    const plan = planAt('2026-11-01T05:30:00Z');
    expect(plan).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-11-01T14:00:00Z') });
    // Not what adding 7.5 hours to the start would say.
    expect(plan.kind === 'dark' && plan.wakeAtMs).not.toBe(Date.parse('2026-11-01T05:30:00Z') + 7.5 * 3_600_000);

    // The night after is on PST throughout.
    expect(planAt('2026-11-02T06:30:00Z')).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-11-02T14:00:00Z') });
  });

  it('is right in the repeated hour, when the clocks go back', () => {
    // 01:30 PDT (08:30Z) and 01:30 PST (09:30Z) on 2026-11-01: dark either way, waking at 06:00 PST.
    for (const iso of ['2026-11-01T08:30:00Z', '2026-11-01T09:30:00Z']) {
      expect(planAt(iso), iso).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-11-01T14:00:00Z') });
    }
  });

  it('is one hour shorter across the change in spring', () => {
    // Saturday 2026-03-07 22:30 PST (2026-03-08T06:30Z): the next 06:00 is PDT, 13:00Z.
    expect(planAt('2026-03-08T06:30:00Z')).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-03-08T13:00:00Z') });
  });

  it('follows the configured hours and levels', () => {
    const cfg = { ...CFG, dayFrom: '07:30', eveningFrom: '19:00', darkFrom: '23:15', day: 200, evening: 60 };
    expect(planAt('2026-10-22T14:29:00Z', cfg)).toMatchObject({ kind: 'dark' }); // 07:29 PDT
    expect(planAt('2026-10-22T14:30:00Z', cfg)).toEqual({ kind: 'level', level: 200 });
    expect(planAt('2026-10-23T02:00:00Z', cfg)).toEqual({ kind: 'level', level: 60 }); // 19:00
    expect(planAt('2026-10-22T14:29:00Z', cfg)).toEqual({ kind: 'dark', wakeAtMs: Date.parse('2026-10-22T14:30:00Z') });
  });
});
