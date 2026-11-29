import { describe, expect, it } from 'vitest';
import type { AgendaEvent, Person } from '@shared/types';
import { WINDOW_DAYS } from '@shared/window';
import { zonedToUtc } from '@time/tz';
import { dayColumn, layoutDays, monthGrid, weekGrid, type MonthCell } from '../../web/display/logic/layout';

const LA = 'America/Los_Angeles';
// Thursday 2026-10-22, 07:00 in Los Angeles (PDT, UTC-7).
const MORNING = Date.parse('2026-10-22T14:00:00Z');

const person = (id: string, color: string, sort = 0): Person => ({ id, name: id, initial: id[0]!.toUpperCase(), color, sort });
const alex = person('alex', '#4fb3a9', 0);
const sam = person('sam', '#f08a6c', 1);
const robin = person('robin', '#e8b85c', 2);
const kit = person('kit', '#7aa2f7', 3);
const lee = person('lee', '#bb9af7', 4);
const people = [alex, sam, robin, kit, lee];

let seq = 0;
const timed = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `t${++seq}`, title: 'Event', start, end, allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const allDay = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `a${++seq}`, title: 'All day', start, end, allDay: true,
  location: null, people: [], busy: false, pending: false, ...extra,
});
/** An event on `date` (local) from `from` to `to`, as wall-clock times in Los Angeles. */
const local = (date: string, from: string, to: string, extra: Partial<AgendaEvent> = {}): AgendaEvent =>
  timed(zonedToUtc(date, from, LA), zonedToUtc(date, to, LA), extra);

const week = { tz: LA, filter: null };
const month = { tz: LA, filter: null, people };
const cells = (grid: { weeks: MonthCell[][] }): MonthCell[] => grid.weeks.flat();
const cellOn = (grid: { weeks: MonthCell[][] }, date: string): MonthCell => {
  const cell = cells(grid).find((c) => c.date === date);
  if (!cell) throw new Error(`no cell for ${date}`);
  return cell;
};
const weekday = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();
const plusDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

describe('weekGrid', () => {
  it('week has 7 columns from today', () => {
    const columns = weekGrid([], { ...week, nowMs: MORNING });

    expect(columns).toHaveLength(7);
    expect(columns.map((c) => c.date)).toEqual([
      '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28',
    ]);
    expect(columns.map((c) => c.label)).toEqual(['Today', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
  });

  it('keeps at most 5 events in a column and counts the rest', () => {
    const eight = Array.from({ length: 8 }, (_, i) => local('2026-10-24', `${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:30`, { id: `h${i}` }));

    const saturday = weekGrid(eight, { ...week, nowMs: MORNING })[2]!;

    expect(saturday.timed.map((e) => e.id)).toEqual(['h0', 'h1', 'h2', 'h3', 'h4']);
    expect(saturday.more).toBe(3);
  });

  it('counts across the end of a month and the 25-hour day when the clocks go back', () => {
    const now = Date.parse('2026-10-30T19:00:00Z'); // Friday 12:00 PDT
    const events = [
      timed('2026-11-01T08:30:00Z', '2026-11-01T09:00:00Z', { id: 'first0130' }), // 01:30 PDT on Sunday
      timed('2026-11-01T09:30:00Z', '2026-11-01T10:00:00Z', { id: 'second0130' }), // 01:30 PST, the same Sunday
      timed('2026-11-02T08:30:00Z', '2026-11-02T09:00:00Z', { id: 'mon0030' }), // 00:30 PST on Monday
    ];

    const columns = weekGrid(events, { ...week, nowMs: now });

    expect(columns.map((c) => c.date)).toEqual([
      '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05',
    ]);
    expect(columns[2]!.timed.map((e) => e.id)).toEqual(['first0130', 'second0130']);
    expect(columns[3]!.timed.map((e) => e.id)).toEqual(['mon0030']);
  });

  it('keeps only the events of the chosen people', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { id: 'a', people: ['alex'] }),
      local('2026-10-23', '11:00', '12:00', { id: 's', people: ['sam'] }),
      local('2026-10-23', '13:00', '14:00', { id: 'none', people: [] }),
    ];

    const friday = weekGrid(events, { ...week, filter: new Set(['sam']), nowMs: MORNING })[1]!;

    expect(friday.timed.map((e) => e.id)).toEqual(['s']);
  });
});

describe('monthGrid', () => {
  it('month grid is 6x7 starting Sunday', () => {
    const grid = monthGrid([], { ...month, nowMs: MORNING });

    expect(grid.weeks).toHaveLength(6);
    expect(grid.weeks.every((w) => w.length === 7)).toBe(true);
    // October 2026 begins on a Thursday, so the grid begins on Sunday 27 September.
    expect(grid.weeks[0]![0]!.date).toBe('2026-09-27');
    expect(grid.weeks[5]![6]!.date).toBe('2026-11-07');
    expect(grid.weeks.map((w) => weekday(w[0]!.date))).toEqual([0, 0, 0, 0, 0, 0]);
    // 42 days in a row, none missing or repeated.
    const dates = cells(grid).map((c) => c.date);
    expect(new Set(dates).size).toBe(42);
    dates.slice(1).forEach((date, i) => expect(Date.parse(`${date}T00:00:00Z`) - Date.parse(`${dates[i]}T00:00:00Z`)).toBe(86_400_000));
  });

  it('marks the days of the current month, and today', () => {
    const grid = monthGrid([], { ...month, nowMs: MORNING });

    const inMonth = cells(grid).filter((c) => c.inMonth).map((c) => c.date);
    expect(inMonth).toHaveLength(31);
    expect(inMonth[0]).toBe('2026-10-01');
    expect(inMonth.at(-1)).toBe('2026-10-31');
    expect(cells(grid).filter((c) => c.isToday).map((c) => c.date)).toEqual(['2026-10-22']);
  });

  it('starts on the 1st itself when the month begins on a Sunday', () => {
    const grid = monthGrid([], { ...month, nowMs: Date.parse('2026-11-10T20:00:00Z') });

    expect(grid.weeks[0]![0]!.date).toBe('2026-11-01');
    expect(grid.weeks[0]![0]!.inMonth).toBe(true);
    expect(grid.weeks[5]![6]!.date).toBe('2026-12-12');
  });

  it('runs back over a year end, and over a February of 28 days', () => {
    const january = monthGrid([], { ...month, nowMs: Date.parse('2027-01-15T20:00:00Z') });
    expect(january.weeks[0]![0]!.date).toBe('2026-12-27'); // 1 January 2027 is a Friday
    expect(january.weeks[0]![5]!.date).toBe('2027-01-01');
    expect(january.weeks[0]![5]!.inMonth).toBe(true);

    const february = monthGrid([], { ...month, nowMs: Date.parse('2027-02-10T20:00:00Z') });
    expect(february.weeks[0]![0]!.date).toBe('2027-01-31'); // 1 February 2027 is a Monday
    expect(cells(february).filter((c) => c.inMonth)).toHaveLength(28);
    expect(february.weeks[5]![6]!.date).toBe('2027-03-13');
  });

  it('takes the month from the household’s calendar, not from UTC', () => {
    // 05:00Z on 1 October is still 22:00 on 30 September in Los Angeles; 03:00Z on 1 November is 20:00 on 31 October.
    const september = monthGrid([], { ...month, nowMs: Date.parse('2026-10-01T05:00:00Z') });
    expect(september.weeks[0]![0]!.date).toBe('2026-08-30');
    expect(cells(september).find((c) => c.isToday)!.date).toBe('2026-09-30');
    expect(cells(september).filter((c) => c.inMonth)).toHaveLength(30);

    const october = monthGrid([], { ...month, nowMs: Date.parse('2026-11-01T03:00:00Z') });
    expect(october.weeks[0]![0]!.date).toBe('2026-09-27');
    expect(cells(october).find((c) => c.isToday)!.date).toBe('2026-10-31');
  });

  it('month dots dedupe person colors and cap at 4', () => {
    const friday = [
      local('2026-10-23', '09:00', '10:00', { people: ['alex'] }),
      local('2026-10-23', '10:00', '11:00', { people: ['alex', 'sam'] }), // Alex again: one dot
      local('2026-10-23', '11:00', '12:00', { people: ['robin'] }),
      local('2026-10-23', '12:00', '13:00', { people: ['kit'] }),
      local('2026-10-23', '13:00', '14:00', { people: ['lee'] }), // the fifth person: no room
    ];
    const saturday = [
      local('2026-10-24', '09:00', '10:00', { people: ['sam'] }),
      local('2026-10-24', '10:00', '11:00', { people: ['sam'] }),
    ];

    const grid = monthGrid([...friday, ...saturday], { ...month, nowMs: MORNING });

    expect(cellOn(grid, '2026-10-23').dots).toEqual([alex.color, sam.color, robin.color, kit.color]);
    expect(cellOn(grid, '2026-10-24').dots).toEqual([sam.color]);
  });

  it('puts the dots in the order of the people, not of the events', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { people: ['sam'] }),
      local('2026-10-23', '10:00', '11:00', { people: ['alex'] }),
    ];

    const grid = monthGrid(events, { ...month, nowMs: MORNING });

    expect(cellOn(grid, '2026-10-23').dots).toEqual([alex.color, sam.color]);
  });

  it('shows one dot for two people who chose the same color', () => {
    const twin = person('twin', alex.color, 9);
    const events = [local('2026-10-23', '09:00', '10:00', { people: ['alex', 'twin'] })];

    const grid = monthGrid(events, { ...month, people: [alex, twin], nowMs: MORNING });

    expect(cellOn(grid, '2026-10-23').dots).toEqual([alex.color]);
  });

  it('gives no dot to an event for nobody the screen knows', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { people: [] }),
      local('2026-10-23', '10:00', '11:00', { people: ['someone-else'] }),
    ];

    const cell = cellOn(monthGrid(events, { ...month, nowMs: MORNING }), '2026-10-23');

    expect(cell.dots).toEqual([]);
    expect(cell.titles).toEqual(['Event', 'Event']); // still a thing that day
  });

  it('titles cap at 2', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { title: 'Haircut' }),
      allDay('2026-10-23', '2026-10-24', { title: 'Trash day' }),
      local('2026-10-23', '11:00', '12:00', { title: 'Lunch' }),
    ];

    const cell = cellOn(monthGrid(events, { ...month, nowMs: MORNING }), '2026-10-23');

    // All-day first, then by the time they start, as in a column.
    expect(cell.titles).toEqual(['Trash day', 'Haircut']);
  });

  it('calls a busy event Busy, and one with no title too', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { title: 'Private', busy: true }),
      local('2026-10-23', '10:00', '11:00', { title: null }),
    ];

    const cell = cellOn(monthGrid(events, { ...month, nowMs: MORNING }), '2026-10-23');

    expect(cell.titles).toEqual(['Busy', 'Busy']);
  });

  it('puts a multi-day event on each of its days', () => {
    const trip = allDay('2026-10-24', '2026-10-27', { title: 'Camping', people: ['alex', 'sam'] }); // Sat to Mon

    const grid = monthGrid([trip], { ...month, nowMs: MORNING });

    for (const date of ['2026-10-24', '2026-10-25', '2026-10-26']) expect(cellOn(grid, date).titles, date).toEqual(['Camping']);
    expect(cellOn(grid, '2026-10-23').titles).toEqual([]);
    expect(cellOn(grid, '2026-10-27').titles).toEqual([]); // the end date is exclusive
  });

  it('keeps only the events of the chosen people', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { title: 'Alex only', people: ['alex'] }),
      local('2026-10-23', '10:00', '11:00', { title: 'Sam only', people: ['sam'] }),
    ];

    const cell = cellOn(monthGrid(events, { ...month, filter: new Set(['sam']), nowMs: MORNING }), '2026-10-23');

    expect(cell.titles).toEqual(['Sam only']);
    expect(cell.dots).toEqual([sam.color]);
  });

  it('shows nothing on the days before today, where the state has no events', () => {
    // A trip that began on Tuesday and runs to Saturday is in the state, and is on every day of the grid it covers.
    const trip = allDay('2026-10-20', '2026-10-25', { title: 'Away', people: ['alex'] });
    const grid = monthGrid([trip], { ...month, nowMs: MORNING });

    for (const date of ['2026-10-01', '2026-10-20', '2026-10-21']) {
      const cell = cellOn(grid, date);
      expect(cell.known, date).toBe(false);
      expect(cell.dots, date).toEqual([]);
      expect(cell.titles, date).toEqual([]);
    }
    expect(cellOn(grid, '2026-10-22')).toMatchObject({ known: true, dots: [alex.color], titles: ['Away'] });
    expect(cellOn(grid, '2026-10-24')).toMatchObject({ known: true, dots: [alex.color], titles: ['Away'] });
  });

  it('knows the days from today through WINDOW_DAYS on, the window the Worker sends, and no others', () => {
    const today = '2026-10-01'; // a Thursday: the grid runs to 7 November, 37 days on
    const grid = monthGrid([], { ...month, nowMs: Date.parse(`${today}T19:00:00Z`) });

    expect(cellOn(grid, plusDays(today, -1)).known).toBe(false);
    expect(cellOn(grid, today).known).toBe(true);
    expect(cellOn(grid, plusDays(today, WINDOW_DAYS)).known).toBe(true);
    expect(cellOn(grid, plusDays(today, WINDOW_DAYS + 1)).known).toBe(false);
    expect(cells(grid).filter((c) => c.known)).toHaveLength(WINDOW_DAYS + 1);
  });

  it('shows the events of the days after the month ends, when the state has them', () => {
    const events = [local('2026-11-03', '09:00', '10:00', { title: 'Dentist', people: ['alex'] })];

    const cell = cellOn(monthGrid(events, { ...month, nowMs: MORNING }), '2026-11-03');

    expect(cell).toMatchObject({ inMonth: false, known: true, titles: ['Dentist'], dots: [alex.color] });
  });

  it('puts events on the right day around the clocks going back on 2026-11-01', () => {
    const now = Date.parse('2026-10-30T19:00:00Z'); // Friday: the October grid runs on to 7 November
    const events = [
      timed('2026-11-01T06:30:00Z', '2026-11-01T06:45:00Z', { title: 'Sat late', people: ['alex'] }), // 23:30 PDT Saturday
      timed('2026-11-01T08:30:00Z', '2026-11-01T09:00:00Z', { title: 'Sun first', people: ['sam'] }), // 01:30 PDT
      timed('2026-11-01T09:30:00Z', '2026-11-01T10:00:00Z', { title: 'Sun second', people: ['sam'] }), // 01:30 PST
      timed('2026-11-02T07:30:00Z', '2026-11-02T07:45:00Z', { title: 'Sun late', people: ['sam'] }), // 23:30 PST, still Sunday
      timed('2026-11-02T08:30:00Z', '2026-11-02T09:00:00Z', { title: 'Mon early', people: ['robin'] }), // 00:30 PST Monday
    ];

    const grid = monthGrid(events, { ...month, nowMs: now });

    expect(cellOn(grid, '2026-10-31').titles).toEqual(['Sat late']);
    expect(cellOn(grid, '2026-11-01').titles).toEqual(['Sun first', 'Sun second']);
    expect(cellOn(grid, '2026-11-01').dots).toEqual([sam.color]);
    expect(cellOn(grid, '2026-11-02').titles).toEqual(['Mon early']);
  });
});

describe('dayColumn', () => {
  it('has every event of the day, with no limit', () => {
    const fifteen = Array.from({ length: 15 }, (_, i) => local('2026-10-23', `${String(7 + i).padStart(2, '0')}:00`, `${String(7 + i).padStart(2, '0')}:30`, { id: `e${i}` }));
    const banners = [allDay('2026-10-23', '2026-10-24', { id: 'b1' }), allDay('2026-10-23', '2026-10-24', { id: 'b2' })];

    const column = dayColumn([...fifteen, ...banners], { ...week, nowMs: MORNING, date: '2026-10-23' })!;

    expect(column.date).toBe('2026-10-23');
    expect(column.allDay).toHaveLength(2);
    expect(column.timed).toHaveLength(15);
    expect(column.more).toBe(0);
  });

  it('is the column Home would draw for that day, but whole', () => {
    const events = [local('2026-10-24', '09:00', '10:00', { id: 'x' }), local('2026-10-25', '09:00', '10:00', { id: 'y' })];

    const column = dayColumn(events, { ...week, nowMs: MORNING, date: '2026-10-24' })!;

    expect(column).toEqual(layoutDays(events, { ...week, nowMs: MORNING, days: 3, maxPerDay: 1000 })[2]);
  });

  it('carries the NOW line on today, with what is over and what is next', () => {
    const now = Date.parse(zonedToUtc('2026-10-22', '12:30', LA));
    const events = [
      local('2026-10-22', '09:00', '10:00', { id: 'over' }),
      local('2026-10-22', '15:00', '16:00', { id: 'next' }),
    ];

    const column = dayColumn(events, { ...week, nowMs: now, date: '2026-10-22' })!;

    expect(column.label).toBe('Today');
    expect(column.nowIndex).toBe(1);
    expect(column.nextId).toBe('next');
  });

  it('keeps only the events of the chosen people', () => {
    const events = [
      local('2026-10-23', '09:00', '10:00', { id: 'a', people: ['alex'] }),
      local('2026-10-23', '10:00', '11:00', { id: 's', people: ['sam'] }),
    ];

    const column = dayColumn(events, { ...week, filter: new Set(['alex']), nowMs: MORNING, date: '2026-10-23' })!;

    expect(column.timed.map((e) => e.id)).toEqual(['a']);
  });

  it('is nothing for a day before today: the state has no events for it', () => {
    expect(dayColumn([], { ...week, nowMs: MORNING, date: '2026-10-21' })).toBeNull();
  });

  it('counts days from the household’s today across the clocks going back', () => {
    const now = Date.parse('2026-10-30T19:00:00Z');
    const events = [timed('2026-11-01T09:30:00Z', '2026-11-01T10:00:00Z', { id: 'second0130' })]; // 01:30 PST on Sunday

    expect(dayColumn(events, { ...week, nowMs: now, date: '2026-11-01' })!.timed.map((e) => e.id)).toEqual(['second0130']);
    expect(dayColumn(events, { ...week, nowMs: now, date: '2026-11-02' })!.timed).toEqual([]);
  });
});
