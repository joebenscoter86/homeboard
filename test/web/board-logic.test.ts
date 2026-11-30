import { describe, expect, it } from 'vitest';
import type { AgendaEvent } from '@shared/types';
import { boardAgenda } from '../../web/display/logic/board';

const TZ = 'America/Los_Angeles';
// Thursday 2026-10-22, 10:00 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T17:00:00Z');

let seq = 0;
const event = (extra: Partial<AgendaEvent>): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event', start: '2026-10-22T20:00:00Z', end: '2026-10-22T21:00:00Z', allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
// An hour-long event on 2026-10-`day` at `hour` o'clock in Los Angeles (PDT).
const at = (day: number, hour: number, extra: Partial<AgendaEvent> = {}) =>
  event({
    start: new Date(Date.UTC(2026, 9, day, hour + 7)).toISOString(),
    end: new Date(Date.UTC(2026, 9, day, hour + 8)).toISOString(),
    ...extra,
  });
const opts = { nowMs: NOW, tz: TZ, maxLines: 10 };
const ids = (list: AgendaEvent[]) => list.map((e) => e.id);

describe('boardAgenda', () => {
  it('drops an event that ended a minute ago and keeps one that is under way', () => {
    const ended = event({ start: '2026-10-22T16:00:00Z', end: '2026-10-22T16:59:00Z' });
    const going = event({ start: '2026-10-22T16:00:00Z', end: '2026-10-22T17:30:00Z' });
    expect(ids(boardAgenda([ended, going], opts).today)).toEqual([going.id]);
  });

  it('puts all-day events first, then the rest by start', () => {
    const late = at(22, 18);
    const early = at(22, 11);
    const banner = event({ allDay: true, start: '2026-10-22', end: '2026-10-23' });
    const tomorrowBanner = event({ allDay: true, start: '2026-10-23', end: '2026-10-24' });
    const tomorrowEarly = at(23, 8);
    const r = boardAgenda([late, tomorrowEarly, early, tomorrowBanner, banner], opts);
    expect(ids(r.today)).toEqual([banner.id, early.id, late.id]);
    expect(ids(r.tomorrow)).toEqual([tomorrowBanner.id, tomorrowEarly.id]);
    expect(r.more).toBe(0);
  });

  it('fills today first and counts what was left out', () => {
    const today = [11, 12, 13, 14, 15].map((h) => at(22, h));
    const tomorrow = [9, 10, 11].map((h) => at(23, h));
    const r = boardAgenda([...today, ...tomorrow], { ...opts, maxLines: 6 });
    expect(r.today).toHaveLength(5);
    expect(ids(r.tomorrow)).toEqual([tomorrow[0]!.id]);
    expect(r.more).toBe(2);
  });

  it('cuts today itself when it alone is over the limit', () => {
    const today = [11, 12, 13, 14].map((h) => at(22, h));
    const r = boardAgenda([...today, at(23, 9)], { ...opts, maxLines: 3 });
    expect(ids(r.today)).toEqual(ids(today.slice(0, 3)));
    expect(r.tomorrow).toEqual([]);
    expect(r.more).toBe(2);
  });

  it('shows a timed event that started yesterday and ends today', () => {
    const overnight = event({ start: '2026-10-22T05:00:00Z', end: '2026-10-22T19:00:00Z' }); // 22:00 on the 21st to noon
    expect(ids(boardAgenda([overnight], opts).today)).toEqual([overnight.id]);
  });

  it('finds the right "tomorrow" across the clocks going back (2026-11-01)', () => {
    // Saturday 2026-10-31 at 22:00 PDT: tomorrow is the 25-hour Sunday.
    const now = Date.parse('2026-11-01T05:00:00Z');
    const tonight = event({ start: '2026-11-01T05:30:00Z', end: '2026-11-01T06:30:00Z' });
    const sunMorning = event({ start: '2026-11-01T15:00:00Z', end: '2026-11-01T16:00:00Z' }); // 07:00 PST
    const sunLate = event({ start: '2026-11-02T07:30:00Z', end: '2026-11-02T08:30:00Z' }); // 23:30 PST
    const monday = event({ start: '2026-11-02T08:30:00Z', end: '2026-11-02T09:30:00Z' }); // 00:30 PST Monday
    const r = boardAgenda([monday, sunLate, sunMorning, tonight], { nowMs: now, tz: TZ, maxLines: 10 });
    expect(ids(r.today)).toEqual([tonight.id]);
    expect(ids(r.tomorrow)).toEqual([sunMorning.id, sunLate.id]);
  });

  it('keeps a zero-length or unreadable-end event until its start has passed', () => {
    const reminder = event({ start: '2026-10-22T22:00:00Z', end: '2026-10-22T22:00:00Z' }); // 15:00, no length
    const broken = event({ start: '2026-10-22T23:00:00Z', end: 'not a time' });
    const pastReminder = event({ start: '2026-10-22T16:00:00Z', end: '2026-10-22T16:00:00Z' });
    const pastBroken = event({ start: '2026-10-22T15:00:00Z', end: 'not a time' });
    const r = boardAgenda([pastReminder, pastBroken, reminder, broken], opts);
    expect(ids(r.today)).toEqual([reminder.id, broken.id]);
  });

  it('lists an event running past midnight once, but a multi-day all-day event on each day', () => {
    const overnight = event({ start: '2026-10-23T05:00:00Z', end: '2026-10-23T11:00:00Z' }); // 22:00 to 04:00
    const trip = event({ allDay: true, start: '2026-10-22', end: '2026-10-24' });
    const r = boardAgenda([overnight, trip], opts);
    expect(ids(r.today)).toEqual([trip.id, overnight.id]);
    expect(ids(r.tomorrow)).toEqual([trip.id]);
    expect(r.more).toBe(0);
  });
});
