import { describe, expect, it } from 'vitest';
import type { AgendaEvent } from '@shared/types';
import { makeState } from './display-fixtures';
import { morningFirst, nextEvents } from '../../web/display/logic/upcoming';

const TZ = 'America/Los_Angeles';
// Thursday 2026-10-22, 07:42 in Los Angeles (PDT).
const NOW = Date.parse('2026-10-22T14:42:00Z');

let seq = 0;
const event = (extra: Partial<AgendaEvent>): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event', start: '2026-10-22T20:00:00Z', end: '2026-10-22T21:00:00Z', allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
// An hour-long event on Thursday the 22nd or Friday the 23rd, at `hour` o'clock in Los Angeles (PDT, UTC-7).
const on = (day: number) => (hour: number, extra: Partial<AgendaEvent> = {}) =>
  event({
    start: new Date(Date.UTC(2026, 9, day, hour + 7)).toISOString(),
    end: new Date(Date.UTC(2026, 9, day, hour + 8)).toISOString(),
    ...extra,
  });
const today = on(22);
const friday = on(23);

describe('nextEvents', () => {
  it('is the next two that have not started, in order', () => {
    const events = [
      today(6, { title: 'Pilates' }), // over
      today(7, { title: 'Breakfast' }), // 07:00, already begun
      today(15, { title: 'Dentist' }),
      today(9, { title: 'Car in for service' }),
      today(17, { title: 'Dinner' }),
    ];
    expect(nextEvents(events, NOW, TZ, 2).map((e) => e.event.title)).toEqual(['Car in for service', 'Dentist']);
  });

  it('says which day an event is on, when it is not today', () => {
    const events = [today(9, { title: 'Car in for service' }), friday(8, { title: 'Market' })];
    const next = nextEvents(events, NOW, TZ, 2);
    expect(next.map((e) => [e.event.title, e.day])).toEqual([['Car in for service', 'Today'], ['Market', 'Tomorrow']]);
  });

  it('names the weekday for a day after tomorrow', () => {
    const sunday = event({ title: 'Brunch', start: '2026-10-25T17:00:00Z', end: '2026-10-25T18:00:00Z' });
    expect(nextEvents([sunday], NOW, TZ, 2).map((e) => e.day)).toEqual(['Sun']);
  });

  it('goes on to tomorrow when today has nothing left', () => {
    const events = [today(6, { title: 'Pilates' }), friday(9, { title: 'Haircut' }), friday(8, { title: 'Market' })];
    expect(nextEvents(events, NOW, TZ, 2).map((e) => e.event.title)).toEqual(['Market', 'Haircut']);
  });

  it('leaves out all-day events, and anything more than a week away', () => {
    const events = [
      event({ title: 'Trash out', allDay: true, start: '2026-10-22', end: '2026-10-23' }),
      event({ title: 'Far off', start: '2026-11-20T20:00:00Z', end: '2026-11-20T21:00:00Z' }),
    ];
    expect(nextEvents(events, NOW, TZ, 2)).toEqual([]);
  });

  it('lists an event that spans days once', () => {
    const trip = event({ title: 'Trip', start: '2026-10-22T22:00:00Z', end: '2026-10-24T02:00:00Z' });
    expect(nextEvents([trip], NOW, TZ, 2)).toHaveLength(1);
  });

  it('is fewer when there are fewer', () => {
    expect(nextEvents([today(15)], NOW, TZ, 2)).toHaveLength(1);
    expect(nextEvents([], NOW, TZ, 2)).toEqual([]);
  });
});

describe('morningFirst', () => {
  // The brightness settings (day from 06:00) decide which morning is the coming one.
  const settings = makeState().config.brightness;
  const first = (events: AgendaEvent[], at = NOW, brightness = settings) => morningFirst(events, at, TZ, brightness);

  it('is the first timed event tomorrow, in the evening', () => {
    const events = [today(15, { title: 'Dentist' }), friday(12, { title: 'Lunch' }), friday(8, { title: 'Market' })];
    const found = first(events, Date.parse('2026-10-23T06:05:00Z')); // 23:05 Thursday
    expect(found.event?.title).toBe('Market');
    expect(found.date).toBe('2026-10-23');
    expect(found.label).toBe('Tomorrow');
  });

  it('is an all-day event when nothing tomorrow has a time', () => {
    const banner = event({ title: 'Mom visiting', allDay: true, start: '2026-10-23', end: '2026-10-24' });
    expect(first([today(15), banner]).event?.title).toBe('Mom visiting');
  });

  it('prefers a timed event to an all-day one, since it says when to be up', () => {
    const banner = event({ title: 'Mom visiting', allDay: true, start: '2026-10-23', end: '2026-10-24' });
    expect(first([banner, friday(9, { title: 'Haircut' })]).event?.title).toBe('Haircut');
  });

  it('has no event when the morning is empty, but still says which morning it is', () => {
    expect(first([today(15)])).toMatchObject({ event: null, label: 'Tomorrow', date: '2026-10-23' });
    expect(first([], Date.parse('2026-10-23T07:30:00Z'))).toMatchObject({ event: null, label: 'This morning', date: '2026-10-23' });
  });

  it('after midnight the coming morning is this one: today, not the day after', () => {
    const saturday = event({ title: 'Soccer', start: '2026-10-24T16:00:00Z', end: '2026-10-24T17:00:00Z' });
    const justAfterMidnight = Date.parse('2026-10-23T07:30:00Z'); // 00:30 Friday in Los Angeles
    const found = first([friday(8, { title: 'Market' }), saturday], justAfterMidnight);
    expect(found.event?.title).toBe('Market');
    expect(found.date).toBe('2026-10-23');
    expect(found.label).toBe('This morning');
  });

  it('is still this morning at 05:59, and tomorrow from 06:00, when the day is on', () => {
    const events = [friday(8, { title: 'Market' }), event({ title: 'Soccer', start: '2026-10-24T16:00:00Z', end: '2026-10-24T17:00:00Z' })];
    expect(first(events, Date.parse('2026-10-23T12:59:00Z')).label).toBe('This morning'); // 05:59
    // By day the plan is not dark; the clock is not shown then, but it does not guess wrong if it is.
    expect(first(events, Date.parse('2026-10-23T13:01:00Z')).event?.title).toBe('Soccer');
    expect(first(events, Date.parse('2026-10-23T13:01:00Z')).label).toBe('Tomorrow');
  });

  it('follows the configured day start', () => {
    const late = { ...settings, dayFrom: '07:30' };
    const events = [friday(8, { title: 'Market' })];
    expect(first(events, Date.parse('2026-10-23T13:45:00Z'), late).label).toBe('This morning'); // 06:45, before 07:30
    expect(first(events, Date.parse('2026-10-23T13:45:00Z')).label).toBe('Tomorrow'); // 06:45 is day by the default
  });

  it('leaves out an event this morning that has started already', () => {
    const early = event({ title: 'Night shift', start: '2026-10-23T06:00:00Z', end: '2026-10-23T09:00:00Z' }); // 23:00 to 02:00
    const market = friday(8, { title: 'Market' });
    expect(first([early, market], Date.parse('2026-10-23T07:30:00Z')).event?.title).toBe('Market'); // 00:30
  });
});
