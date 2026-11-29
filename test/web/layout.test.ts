import { describe, expect, it } from 'vitest';
import type { AgendaEvent } from '@shared/types';
import { zonedToUtc } from '@time/tz';
import { dropOne, layoutDays, nowMarks } from '../../web/display/logic/layout';

const LA = 'America/Los_Angeles';
// Thursday 2026-10-22, 07:00 in Los Angeles (PDT, UTC-7).
const MORNING = Date.parse('2026-10-22T14:00:00Z');

let seq = 0;
const timed = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `t${++seq}`, title: 'Event', start, end, allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const allDay = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `a${++seq}`, title: 'All day', start, end, allDay: true,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const base = { tz: LA, days: 3, maxPerDay: 6, filter: null };
/** An event on `date` (local) from `from` to `to`, as wall-clock times in Los Angeles. */
const local = (date: string, from: string, to: string, extra: Partial<AgendaEvent> = {}): AgendaEvent =>
  timed(zonedToUtc(date, from, LA), zonedToUtc(date, to, LA), extra);
const hhmm = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const ids = (events: AgendaEvent[]) => events.map((e) => e.id);

describe('layoutDays', () => {
  it('gives today and the next two days, labelled', () => {
    const days = layoutDays([], { ...base, nowMs: MORNING });

    expect(days.map((d) => d.date)).toEqual(['2026-10-22', '2026-10-23', '2026-10-24']);
    expect(days.map((d) => d.label)).toEqual(['Today', 'Fri', 'Sat']);
    expect(days.every((d) => d.allDay.length === 0 && d.timed.length === 0 && d.more === 0)).toBe(true);
  });

  it('counts days across a month end', () => {
    const days = layoutDays([], { ...base, nowMs: Date.parse('2026-10-31T19:00:00Z') });

    expect(days.map((d) => d.date)).toEqual(['2026-10-31', '2026-11-01', '2026-11-02']);
  });

  it('3-day event appears on each day', () => {
    // All-day: Thu to Sat inclusive, so the end is Sunday. Timed: Thu 13:00 to Sat 13:00 local.
    const trip = allDay('2026-10-22', '2026-10-25', { id: 'trip' });
    const flight = timed('2026-10-22T20:00:00Z', '2026-10-24T20:00:00Z', { id: 'away' });
    const before = timed('2026-10-20T20:00:00Z', '2026-10-21T20:00:00Z', { id: 'before' });
    const after = timed('2026-10-25T20:00:00Z', '2026-10-26T20:00:00Z', { id: 'after' });

    const days = layoutDays([trip, flight, before, after], { ...base, nowMs: MORNING });

    expect(days.map((d) => ids(d.allDay))).toEqual([['trip'], ['trip'], ['trip']]);
    expect(days.map((d) => ids(d.timed))).toEqual([['away'], ['away'], ['away']]);
  });

  it('all-day end is exclusive', () => {
    const yesterday = allDay('2026-10-21', '2026-10-22', { id: 'yesterday' }); // ends before today starts
    const today = allDay('2026-10-22', '2026-10-23', { id: 'today' });
    const fri = allDay('2026-10-23', '2026-10-24', { id: 'fri' });
    const sun = allDay('2026-10-25', '2026-10-26', { id: 'sun' }); // the day after the last column
    const running = allDay('2026-10-20', '2026-10-23', { id: 'running' }); // started earlier, ends Thu

    const days = layoutDays([yesterday, today, fri, sun, running], { ...base, nowMs: MORNING });

    expect(ids(days[0]!.allDay)).toEqual(['today', 'running']);
    expect(ids(days[1]!.allDay)).toEqual(['fri']);
    expect(ids(days[2]!.allDay)).toEqual([]);
  });

  it('a timed event that ends exactly at midnight does not spill into the next day', () => {
    const late = timed('2026-10-23T05:00:00Z', '2026-10-23T07:00:00Z', { id: 'late' }); // 22:00 to 00:00 local

    const days = layoutDays([late], { ...base, nowMs: MORNING });

    expect(ids(days[0]!.timed)).toEqual(['late']);
    expect(ids(days[1]!.timed)).toEqual([]);
  });

  it('DST day keeps 01:30 event on 2026-11-01', () => {
    // Fri 2026-10-30 12:00 PDT. Sun 2026-11-01 is 25 hours long: 00:00 PDT is 07:00Z and 00:00 PST
    // (the day after) is 08:00Z the day after that, i.e. 2026-11-02T08:00:00Z.
    const now = Date.parse('2026-10-30T19:00:00Z');
    const events = [
      timed('2026-11-01T08:30:00Z', '2026-11-01T09:00:00Z', { id: 'first0130' }), // 01:30 PDT
      timed('2026-11-01T09:30:00Z', '2026-11-01T10:00:00Z', { id: 'second0130' }), // 01:30 PST
      timed('2026-11-02T07:30:00Z', '2026-11-02T07:45:00Z', { id: 'sun2330' }), // 23:30 PST, still Sunday
      timed('2026-11-02T08:30:00Z', '2026-11-02T09:00:00Z', { id: 'mon0030' }), // 00:30 PST Monday
      timed('2026-11-01T06:30:00Z', '2026-11-01T06:45:00Z', { id: 'sat2330' }), // 23:30 PDT Saturday
      allDay('2026-11-01', '2026-11-02', { id: 'sun-all' }),
    ];

    const days = layoutDays(events, { ...base, nowMs: now });

    expect(days.map((d) => d.date)).toEqual(['2026-10-30', '2026-10-31', '2026-11-01']);
    expect(ids(days[1]!.timed)).toEqual(['sat2330']);
    expect(ids(days[2]!.timed)).toEqual(['first0130', 'second0130', 'sun2330']);
    expect(ids(days[2]!.allDay)).toEqual(['sun-all']);

    // Seen from the Sunday itself, the columns run Sunday to Tuesday, and 00:30 is Monday's.
    const sunday = layoutDays(events, { ...base, nowMs: Date.parse('2026-11-01T19:00:00Z') });
    expect(ids(sunday[1]!.timed)).toEqual(['mon0030']);
  });

  it('7 timed events gives 6 and more=1', () => {
    const events = [9, 10, 11, 12, 13, 14, 15].map((hour) => local('2026-10-23', hhmm(hour), hhmm(hour + 1), { id: `h${hour}` }));

    const [, friday] = layoutDays(events, { ...base, nowMs: MORNING });

    expect(ids(friday!.timed)).toEqual(['h9', 'h10', 'h11', 'h12', 'h13', 'h14']);
    expect(friday!.more).toBe(1);
  });

  it('15 events gives more=9', () => {
    // All-day and timed count against the same six: the all-day ones come first.
    const events = [
      ...Array.from({ length: 2 }, (_, i) => allDay('2026-10-23', '2026-10-24', { id: `all${i}` })),
      ...Array.from({ length: 13 }, (_, i) => local('2026-10-23', hhmm(i + 8), `${hhmm(i + 8).slice(0, 2)}:30`, { id: `t${i}` })),
    ];

    const [, friday] = layoutDays(events, { ...base, nowMs: MORNING });

    expect(friday!.allDay).toHaveLength(2);
    expect(friday!.timed).toHaveLength(4);
    expect(friday!.more).toBe(9);
  });

  it('shows no more than six when all-day events alone are too many', () => {
    const events = Array.from({ length: 8 }, (_, i) => allDay('2026-10-23', '2026-10-24', { id: `all${i}` }));
    events.push(timed('2026-10-23T18:00:00Z', '2026-10-23T19:00:00Z', { id: 'one' }));

    const [, friday] = layoutDays(events, { ...base, nowMs: MORNING });

    expect(friday!.allDay).toHaveLength(6);
    expect(friday!.timed).toHaveLength(0);
    expect(friday!.more).toBe(3);
  });

  it('filter by person', () => {
    const a = timed('2026-10-22T16:00:00Z', '2026-10-22T17:00:00Z', { id: 'a', people: ['alex'] });
    const s = timed('2026-10-22T17:00:00Z', '2026-10-22T18:00:00Z', { id: 's', people: ['sam'] });
    const both = timed('2026-10-22T18:00:00Z', '2026-10-22T19:00:00Z', { id: 'both', people: ['alex', 'sam'] });
    const nobody = timed('2026-10-22T19:00:00Z', '2026-10-22T20:00:00Z', { id: 'nobody' });
    const sAll = allDay('2026-10-22', '2026-10-23', { id: 'sAll', people: ['sam'] });
    const events = [a, s, both, nobody, sAll];

    const alex = layoutDays(events, { ...base, nowMs: MORNING, filter: new Set(['alex']) });
    const sam = layoutDays(events, { ...base, nowMs: MORNING, filter: new Set(['sam']) });
    const everyone = layoutDays(events, { ...base, nowMs: MORNING, filter: null });

    expect(ids(alex[0]!.timed)).toEqual(['a', 'both']);
    expect(ids(alex[0]!.allDay)).toEqual([]);
    expect(ids(sam[0]!.timed)).toEqual(['s', 'both']);
    expect(ids(sam[0]!.allDay)).toEqual(['sAll']);
    expect(ids(everyone[0]!.timed)).toEqual(['a', 's', 'both', 'nobody']);
  });

  it('counts what is left after the filter against the six, not what came before it', () => {
    const events = Array.from({ length: 10 }, (_, i) =>
      local('2026-10-23', hhmm(i + 8), `${hhmm(i + 8).slice(0, 2)}:30`, { id: `e${i}`, people: [i < 4 ? 'alex' : 'sam'] }),
    );

    const [, friday] = layoutDays(events, { ...base, nowMs: MORNING, filter: new Set(['alex']) });

    expect(friday!.timed).toHaveLength(4);
    expect(friday!.more).toBe(0);
  });

  it('nowIndex and nextId on Today only', () => {
    const now = Date.parse('2026-10-22T18:00:00Z'); // 11:00 PDT
    const events = [
      timed('2026-10-22T16:00:00Z', '2026-10-22T17:00:00Z', { id: 'nine' }), // over at 10:00
      timed('2026-10-22T20:00:00Z', '2026-10-22T21:00:00Z', { id: 'one' }),
      timed('2026-10-22T23:00:00Z', '2026-10-23T00:00:00Z', { id: 'four' }),
      timed('2026-10-23T16:00:00Z', '2026-10-23T17:00:00Z', { id: 'tomorrow' }),
      timed('2026-10-24T16:00:00Z', '2026-10-24T17:00:00Z', { id: 'saturday' }),
    ];

    const days = layoutDays(events, { ...base, nowMs: now });

    expect(days[0]!.nowIndex).toBe(1); // the line sits after the 09:00 event
    expect(days[0]!.nextId).toBe('one');
    expect(days[1]!.nowIndex).toBeNull();
    expect(days[1]!.nextId).toBeNull();
    expect(days[2]!.nowIndex).toBeNull();
    expect(days[2]!.nextId).toBeNull();
  });

  it('puts the line below an event that is under way, and has no next event once all have started', () => {
    const now = Date.parse('2026-10-22T20:30:00Z'); // 13:30 PDT
    const events = [
      timed('2026-10-22T16:00:00Z', '2026-10-22T17:00:00Z', { id: 'done' }),
      timed('2026-10-22T20:00:00Z', '2026-10-22T22:00:00Z', { id: 'under-way' }),
    ];

    const [today] = layoutDays(events, { ...base, nowMs: now });

    expect(today!.nowIndex).toBe(2);
    expect(today!.nextId).toBeNull();
  });

  it('has no line on a day with nothing timed', () => {
    const [today] = layoutDays([allDay('2026-10-22', '2026-10-23')], { ...base, nowMs: MORNING });

    expect(today!.nowIndex).toBeNull();
    expect(today!.nextId).toBeNull();
  });

  it('puts an event that began yesterday first on its second day', () => {
    const overnight = timed('2026-10-23T05:00:00Z', '2026-10-23T14:00:00Z', { id: 'overnight' }); // 22:00 Thu to 07:00 Fri
    const early = timed('2026-10-23T14:30:00Z', '2026-10-23T15:00:00Z', { id: 'early' }); // 07:30 Fri

    const days = layoutDays([early, overnight], { ...base, nowMs: MORNING });

    expect(ids(days[0]!.timed)).toEqual(['overnight']);
    expect(ids(days[1]!.timed)).toEqual(['overnight', 'early']);
  });

  it('on Today, lets events that are over give way first when there are too many', () => {
    const now = Date.parse('2026-10-22T22:30:00Z'); // 15:30 PDT
    const hours = [8, 9, 10, 11, 12, 13, 16, 17, 18]; // local; the first six are over, three are ahead
    const events = hours.map((h) => local('2026-10-22', hhmm(h), `${hhmm(h).slice(0, 2)}:30`, { id: `h${h}` }));

    const [today, tomorrow] = layoutDays(events, { ...base, nowMs: now });

    // Everything ahead is kept, and the most recent of the finished ones fill what is left.
    expect(ids(today!.timed)).toEqual(['h11', 'h12', 'h13', 'h16', 'h17', 'h18']);
    expect(today!.more).toBe(3);
    expect(today!.nowIndex).toBe(3);
    expect(today!.nextId).toBe('h16');
    expect(tomorrow!.more).toBe(0);
  });

  it('keeps the first six on a later day, however many there are', () => {
    const events = Array.from({ length: 9 }, (_, i) =>
      local('2026-10-24', hhmm(i + 8), `${hhmm(i + 8).slice(0, 2)}:30`, { id: `s${i}` }),
    );

    const days = layoutDays(events, { ...base, nowMs: MORNING });

    expect(ids(days[2]!.timed)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5']);
    expect(days[2]!.more).toBe(3);
  });

  it('leaves out an event whose times cannot be read', () => {
    const broken = timed('not a time', 'neither', { id: 'broken' });
    const fine = timed('2026-10-22T16:00:00Z', '2026-10-22T17:00:00Z', { id: 'fine' });

    const [today] = layoutDays([broken, fine], { ...base, nowMs: MORNING });

    expect(ids(today!.timed)).toEqual(['fine']);
  });
});

describe('dropOne', () => {
  const col = (events: AgendaEvent[], nowMs = MORNING, filterOut: Set<string> | null = null) =>
    layoutDays(events, { ...base, nowMs, filter: filterOut })[0]!;
  const at = (id: string, from: string, to: string, extra: Partial<AgendaEvent> = {}) => local('2026-10-22', from, to, { id, ...extra });

  it('takes the last event off a day that is not today, and counts it in more', () => {
    const [, friday] = layoutDays(
      [local('2026-10-23', '09:00', '10:00', { id: 'a' }), local('2026-10-23', '11:00', '12:00', { id: 'b' }), local('2026-10-23', '13:00', '14:00', { id: 'c' })],
      { ...base, nowMs: MORNING },
    );

    const fewer = dropOne(friday!, MORNING);

    expect(ids(fewer.timed)).toEqual(['a', 'b']);
    expect(fewer.more).toBe(1);
    expect(fewer.nowIndex).toBeNull();
    expect(ids(friday!.timed)).toEqual(['a', 'b', 'c']); // the column it was given is untouched
    expect(dropOne(fewer, MORNING).more).toBe(2);
  });

  it('on today takes the oldest event that is over first, and moves the NOW line with it', () => {
    const now = Date.parse(zonedToUtc('2026-10-22', '15:30', LA));
    const today = col([at('e1', '08:00', '08:30'), at('e2', '09:00', '09:30'), at('under-way', '15:00', '16:00'), at('next', '17:00', '18:00')], now);
    expect([today.nowIndex, today.nextId]).toEqual([3, 'next']);

    const one = dropOne(today, now);
    expect(ids(one.timed)).toEqual(['e2', 'under-way', 'next']);
    expect([one.nowIndex, one.nextId, one.more]).toEqual([2, 'next', 1]);

    const two = dropOne(one, now);
    expect(ids(two.timed)).toEqual(['under-way', 'next']);
    expect(two.nowIndex).toBe(1);
  });

  it('on today, with nothing left that is over, takes the last event, and so can drop the NOW line', () => {
    const today = col([at('a', '09:00', '10:00'), at('b', '11:00', '12:00')]);
    expect(today.nowIndex).toBe(0);

    const one = dropOne(today, MORNING);
    expect(ids(one.timed)).toEqual(['a']);
    expect([one.nowIndex, one.nextId]).toEqual([0, 'a']);

    const none = dropOne(one, MORNING);
    expect(none.timed).toEqual([]);
    expect([none.nowIndex, none.nextId]).toEqual([null, null]);
  });

  it('takes banners only after every timed event is gone', () => {
    const [today] = layoutDays(
      [allDay('2026-10-22', '2026-10-23', { id: 'b1' }), allDay('2026-10-22', '2026-10-23', { id: 'b2' }), at('t', '09:00', '10:00')],
      { ...base, nowMs: MORNING },
    );

    const one = dropOne(today!, MORNING);
    expect([ids(one.allDay), ids(one.timed)]).toEqual([['b1', 'b2'], []]);
    const two = dropOne(one, MORNING);
    expect([ids(two.allDay), two.more]).toEqual([['b1'], 2]);
  });
});

describe('nowMarks', () => {
  it('puts the line after the events that have started, and names the next', () => {
    const events = [
      local('2026-10-22', '08:00', '09:00', { id: 'a' }),
      local('2026-10-22', '10:00', '11:00', { id: 'b' }),
    ];
    const noon = Date.parse(zonedToUtc('2026-10-22', '09:30', LA));

    expect(nowMarks(events, noon)).toEqual({ nowIndex: 1, nextId: 'b' });
    expect(nowMarks(events, Date.parse(zonedToUtc('2026-10-22', '11:30', LA)))).toEqual({ nowIndex: 2, nextId: null });
    expect(nowMarks([], noon)).toEqual({ nowIndex: null, nextId: null });
  });
});
