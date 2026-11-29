// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, DisplayState, Person } from '@shared/types';
import { zonedToUtc } from '@time/tz';
import { DisplayContext } from '../../web/display/context';
import css from '../../web/display/styles.css?raw';
import { DaySheet } from '../../web/display/views/DaySheet';
import { Home } from '../../web/display/views/Home';
import { Month } from '../../web/display/views/Month';
import { Week } from '../../web/display/views/Week';
import type { ViewProps } from '../../web/display/viewProps';
import { makeState } from './display-fixtures';

const LA = 'America/Los_Angeles';
// Thursday 2026-10-22, 07:05 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:05:00Z');
const MIN = 60_000;

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };

let nowMs = NOW;
const clock = { now: () => nowMs, update() {}, isLive: () => true };
const poller = { start() {}, stop() {}, pokeNow() {}, lastGoodAt: () => null };

let seq = 0;
const timed = (date: string, from: string, to: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event', start: zonedToUtc(date, from, LA), end: zonedToUtc(date, to, LA), allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const allDay = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `e${++seq}`, title: 'All day', start, end, allDay: true,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState =>
  makeState({ people: [alex, sam], lastSyncOkAt: new Date(NOW - MIN).toISOString(), ...overrides });
const at = (hour: number, minute = 0) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
/** `count` half-hour events on `date`, from 08:00. */
const many = (date: string, count: number, extra: Partial<AgendaEvent> = {}) =>
  Array.from({ length: count }, (_, i) => timed(date, at(8 + i), at(8 + i, 30), { title: `Chore ${i + 1}`, ...extra }));

function renderWith(ui: (state: DisplayState) => preact.JSX.Element, state: DisplayState) {
  const tree = (s: DisplayState) => <DisplayContext.Provider value={{ state: s, clock, poller }}>{ui(s)}</DisplayContext.Provider>;
  const view = render(tree(state));
  return { ...view, setState: (next: DisplayState) => view.rerender(tree(next)) };
}
const renderWeek = (state: DisplayState, props: ViewProps = {}) => renderWith(() => <Week {...props} />, state);
const renderMonth = (state: DisplayState, props: ViewProps = {}) => renderWith(() => <Month {...props} />, state);

const cell = (date: string) => document.querySelector<HTMLElement>(`.month-cell[data-date="${date}"]`)!;
const dayButton = (name: string) => screen.getByRole('button', { name });
const sheet = () => screen.queryByRole('dialog');
const sheetTitles = () => [...document.querySelectorAll('.day-sheet-list .ev .title, .day-sheet-list .allday')].map((el) => el.textContent);
const columnNamed = (name: string) => screen.getAllByRole('heading', { level: 3 }).find((h) => h.textContent === name)!.closest('.day') as HTMLElement;

/** The first rule in the stylesheet for exactly this selector. */
const rule = (selector: string): string => {
  const sheetText = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(sheetText)?.[1] ?? '';
};
const px = (block: string, property: string): number => Number(new RegExp(`(?:^|[\\s;])${property}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block)?.[1] ?? 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: the views must not read it
  nowMs = NOW;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Week', () => {
  it('shows seven columns from today, with the date range beside the stamp', () => {
    renderWeek(stateWith());

    expect([...document.querySelectorAll('.day h3')].map((h) => h.textContent)).toEqual(['Today', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
    expect(screen.getByText('Thu 22')).toBeTruthy();
    expect(screen.getByText('Oct 28')).toBeTruthy();
    expect(document.querySelector('.view-title')!.textContent).toBe('Oct 22 – Oct 28');
    expect(document.querySelector('.stamp')!.textContent).toBe('Updated 1 min ago');
    expect(screen.getAllByText('Nothing planned')).toHaveLength(7);
  });

  it('puts each event in its day, in its person’s color', () => {
    const soccer = timed('2026-10-25', '09:30', '10:30', { title: 'Soccer practice', people: ['p1'], location: 'Field 3' });
    renderWeek(stateWith({ events: [soccer] }));

    const sunday = columnNamed('Sun');
    const row = within(sunday).getByText('Soccer practice').closest('.ev') as HTMLElement;
    expect(row.querySelector('.who')!.textContent).toBe('Alex · Field 3');
    expect((row.querySelector('.bar') as HTMLElement).style.backgroundColor).toBe('rgb(79, 179, 169)');
    expect(screen.getAllByText('Soccer practice')).toHaveLength(1);
  });

  it('shows a busy event as Busy, with no place', () => {
    const busy = timed('2026-10-26', '14:00', '15:00', { title: null, busy: true, location: 'Hidden Clinic', people: ['p2'] });
    renderWeek(stateWith({ events: [busy] }));

    expect(within(columnNamed('Mon')).getByText('Busy')).toBeTruthy();
    expect(screen.queryByText(/Hidden Clinic/)).toBeNull();
  });

  it('shows 5 of 8 events in a column and says +3 more', () => {
    renderWeek(stateWith({ events: many('2026-10-24', 8) }));

    const saturday = columnNamed('Sat');
    expect(within(saturday).getAllByText(/^Chore/)).toHaveLength(5);
    expect(within(saturday).getByRole('button', { name: '+3 more' })).toBeTruthy();
  });

  it('opens the whole day from +N more', () => {
    renderWeek(stateWith({ events: many('2026-10-24', 8) }));

    fireEvent.click(within(columnNamed('Sat')).getByRole('button', { name: '+3 more' }));

    expect(sheet()).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Saturday, October 24' })).toBeTruthy();
    expect(sheetTitles()).toEqual(Array.from({ length: 8 }, (_, i) => `Chore ${i + 1}`));
  });

  it('opens a sheet that follows the person Week is filtered to', () => {
    const events = [
      ...many('2026-10-24', 8, { people: ['p2'] }),
      timed('2026-10-24', '20:00', '21:00', { title: 'Alex’s late one', people: ['p1'] }),
    ];
    renderWeek(stateWith({ events }));

    fireEvent.click(screen.getByRole('button', { name: /Sam/ }));
    fireEvent.click(screen.getByRole('button', { name: /more$/ }));

    expect(screen.queryByText('Alex’s late one')).toBeNull();
    expect(screen.getByText('Sam only')).toBeTruthy();
    expect(sheetTitles()).toHaveLength(8);
  });

  it('filters to a person with the chips, and clears on a second tap', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Dentist', people: ['p1'] }),
      timed('2026-10-23', '11:00', '12:00', { title: 'Soccer', people: ['p2'] }),
    ];
    renderWeek(stateWith({ events }));

    fireEvent.click(screen.getByRole('button', { name: /Alex/ }));
    expect(screen.getByText('Dentist')).toBeTruthy();
    expect(screen.queryByText('Soccer')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Alex/ }));
    expect(screen.getByText('Soccer')).toBeTruthy();
  });

  it('follows the filter the shell gives it, and tells the shell what is tapped', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Dentist', people: ['p1'] }),
      timed('2026-10-23', '11:00', '12:00', { title: 'Soccer', people: ['p2'] }),
    ];
    const onSelect = vi.fn();
    renderWeek(stateWith({ events }), { personFilter: { selected: 'p2', onSelect } });

    expect(screen.queryByText('Dentist')).toBeNull();
    expect(screen.getByText('Soccer')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sam/ }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /Alex/ }));
    expect(onSelect).toHaveBeenCalledWith('p1');
    expect(screen.queryByText('Dentist')).toBeNull(); // the shell has not changed its mind yet
  });

  it('marks Week on the bottom bar and calls the handlers it is given', () => {
    const handlers = { onAdd: vi.fn(), onDays: vi.fn(), onWeek: vi.fn(), onMonth: vi.fn(), onPhotos: vi.fn() };
    renderWeek(stateWith(), handlers);

    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Days' }).getAttribute('aria-current')).toBeNull();
    for (const name of ['+ Add', 'Days', 'Month', 'Photos']) fireEvent.click(screen.getByRole('button', { name }));
    expect(handlers.onAdd).toHaveBeenCalledOnce();
    expect(handlers.onDays).toHaveBeenCalledOnce();
    expect(handlers.onMonth).toHaveBeenCalledOnce();
    expect(handlers.onPhotos).toHaveBeenCalledOnce();
    expect(handlers.onWeek).not.toHaveBeenCalled();
  });

  it('takes today from the server clock, not the frame’s', () => {
    nowMs = Date.parse('2026-10-24T14:00:00Z'); // Saturday
    renderWeek(stateWith());

    expect([...document.querySelectorAll('.day h3')].map((h) => h.textContent)).toEqual(['Today', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  });
});

describe('Month', () => {
  it('shows the month as six weeks of seven days from Sunday, headed with its name', () => {
    renderMonth(stateWith());

    expect(document.querySelector('.view-title')!.textContent).toBe('October 2026');
    expect([...document.querySelectorAll('.month-dow')].map((el) => el.textContent)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    const cells = [...document.querySelectorAll<HTMLElement>('.month-cell')];
    expect(cells).toHaveLength(42);
    expect(cells[0]!.dataset.date).toBe('2026-09-27');
    expect(cells[41]!.dataset.date).toBe('2026-11-07');
    expect(cell('2026-10-22').textContent).toBe('22');
  });

  it('names the first of a month by its month, so the grid says where one ends', () => {
    renderMonth(stateWith());

    expect(cell('2026-10-01').textContent).toBe('Oct 1');
    expect(cell('2026-11-01').textContent).toBe('Nov 1');
    expect(cell('2026-10-02').textContent).toBe('2');
  });

  it('marks today, and dims the days around the month', () => {
    renderMonth(stateWith());

    expect([...document.querySelectorAll('.month-cell.today')].map((el) => (el as HTMLElement).dataset.date)).toEqual(['2026-10-22']);
    expect(cell('2026-11-03').classList.contains('out')).toBe(true);
    expect(cell('2026-10-28').classList.contains('out')).toBe(false);
  });

  it('shows a dot in each person’s color, and the first two titles', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Dentist', people: ['p1'] }),
      timed('2026-10-23', '10:00', '11:00', { title: 'Soccer', people: ['p1', 'p2'] }),
      timed('2026-10-23', '11:00', '12:00', { title: 'Lunch', people: ['p2'] }),
    ];
    renderMonth(stateWith({ events }));

    const friday = cell('2026-10-23');
    const dots = [...friday.querySelectorAll<HTMLElement>('.mc-dots i')].map((i) => i.style.backgroundColor);
    expect(dots).toEqual(['rgb(79, 179, 169)', 'rgb(240, 138, 108)']);
    expect([...friday.querySelectorAll('.mc-title')].map((el) => el.textContent)).toEqual(['Dentist', 'Soccer']);
    expect(friday.textContent).not.toContain('Lunch');
  });

  it('calls a busy event Busy', () => {
    renderMonth(stateWith({ events: [timed('2026-10-23', '09:00', '10:00', { title: null, busy: true, location: 'Hidden Clinic', people: ['p1'] })] }));

    expect(cell('2026-10-23').querySelector('.mc-title')!.textContent).toBe('Busy');
    expect(screen.queryByText(/Hidden Clinic/)).toBeNull();
  });

  it('draws the days before today dimmed, blank and not to be tapped, even for a trip that began before', () => {
    const trip = allDay('2026-10-20', '2026-10-25', { title: 'Away', people: ['p1'] });
    renderMonth(stateWith({ events: [trip] }));

    for (const date of ['2026-10-01', '2026-10-20', '2026-10-21']) {
      const past = cell(date);
      expect(past.tagName, date).toBe('DIV');
      expect(past.classList.contains('unknown'), date).toBe(true);
      expect(past.querySelector('.mc-dots i'), date).toBeNull();
      expect(past.querySelector('.mc-title'), date).toBeNull();
    }
    expect(cell('2026-10-22').tagName).toBe('BUTTON');
    expect(cell('2026-10-22').querySelector('.mc-title')!.textContent).toBe('Away');
    fireEvent.click(cell('2026-10-21'));
    expect(sheet()).toBeNull();
  });

  it('opens the day on a tap, with every event of it', () => {
    const events = [
      allDay('2026-10-24', '2026-10-25', { title: 'Trash day', people: ['p2'] }),
      ...many('2026-10-24', 9, { people: ['p1'] }),
      timed('2026-10-24', '20:00', '21:00', { title: null, busy: true, location: 'Hidden Clinic', people: ['p2'] }),
    ];
    renderMonth(stateWith({ events }));

    fireEvent.click(dayButton('Saturday, October 24'));

    expect(sheet()).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Saturday, October 24' })).toBeTruthy();
    expect(sheetTitles()).toEqual(['Trash day', ...Array.from({ length: 9 }, (_, i) => `Chore ${i + 1}`), 'Busy']);
    expect(within(sheet()!).queryByText(/Hidden Clinic/)).toBeNull();
  });

  it('opens an empty day too, and says so', () => {
    renderMonth(stateWith());

    fireEvent.click(dayButton('Friday, October 23'));

    expect(within(sheet()!).getByText('Nothing planned')).toBeTruthy();
  });

  it('shows a multi-day trip on each of its days, and in the sheet of each', () => {
    renderMonth(stateWith({ events: [allDay('2026-10-24', '2026-10-27', { title: 'Camping', people: ['p1', 'p2'] })] }));

    for (const date of ['2026-10-24', '2026-10-25', '2026-10-26']) expect(cell(date).querySelector('.mc-title')!.textContent, date).toBe('Camping');
    expect(cell('2026-10-27').querySelector('.mc-title')).toBeNull();
    fireEvent.click(dayButton('Sunday, October 25'));
    expect(sheetTitles()).toEqual(['Camping']);
  });

  it('closes the sheet with its button, and with a tap outside it, but not with a tap on it', () => {
    renderMonth(stateWith({ events: many('2026-10-23', 2) }));

    fireEvent.click(dayButton('Friday, October 23'));
    fireEvent.click(within(sheet()!).getByText('Chore 1')); // a tap on the day itself
    expect(sheet()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(sheet()).toBeNull();

    fireEvent.click(dayButton('Friday, October 23'));
    fireEvent.click(document.querySelector('.day-sheet-scrim')!);
    expect(sheet()).toBeNull();
  });

  it('keeps the sheet open across a new state, and shows what the state changed', () => {
    const view = renderMonth(stateWith({ events: many('2026-10-23', 1) }));
    fireEvent.click(dayButton('Friday, October 23'));
    expect(sheetTitles()).toEqual(['Chore 1']);

    view.setState(stateWith({ events: many('2026-10-23', 2), serverTime: '2026-10-22T14:06:00.000Z' }));

    expect(sheet()).not.toBeNull();
    expect(sheetTitles()).toEqual(['Chore 1', 'Chore 2']);
  });

  it('filters to a person with the chips, in the grid and in the sheet', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Dentist', people: ['p1'] }),
      timed('2026-10-23', '11:00', '12:00', { title: 'Soccer', people: ['p2'] }),
    ];
    renderMonth(stateWith({ events }));

    fireEvent.click(screen.getByRole('button', { name: /Sam/ }));
    expect([...cell('2026-10-23').querySelectorAll('.mc-title')].map((el) => el.textContent)).toEqual(['Soccer']);
    expect(cell('2026-10-23').querySelectorAll('.mc-dots i')).toHaveLength(1);

    fireEvent.click(dayButton('Friday, October 23'));
    expect(sheetTitles()).toEqual(['Soccer']);
    expect(within(sheet()!).getByText('Sam only')).toBeTruthy();
  });

  it('marks Month on the bottom bar', () => {
    renderMonth(stateWith());

    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-current')).toBeNull();
  });

  it('takes the month from the server clock: it turns over at the household’s midnight', async () => {
    nowMs = Date.parse('2026-11-01T06:59:30Z'); // 23:59:30 PDT on Saturday 31 October
    renderMonth(stateWith());
    expect(document.querySelector('.view-title')!.textContent).toBe('October 2026');

    await act(async () => {
      nowMs += MIN;
      await vi.advanceTimersByTimeAsync(MIN);
    });

    expect(document.querySelector('.view-title')!.textContent).toBe('November 2026');
    expect([...document.querySelectorAll('.month-cell.today')].map((el) => (el as HTMLElement).dataset.date)).toEqual(['2026-11-01']);
  });
});

describe('DaySheet', () => {
  const renderSheet = (state: DisplayState, props: Partial<Parameters<typeof DaySheet>[0]> = {}) =>
    renderWith(() => <DaySheet date="2026-10-23" person={null} nowMs={NOW} onClose={() => {}} {...props} />, state);

  it('is a dialog named for the day', () => {
    renderSheet(stateWith());

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Friday, October 23');
  });

  it('lists all of a day: banners first, then timed events, busy ones as Busy with no place', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Haircut', people: ['p1'], location: 'Main Street' }),
      allDay('2026-10-23', '2026-10-24', { title: 'Trash day', people: ['p2'] }),
      timed('2026-10-23', '14:00', '15:00', { title: 'Private', busy: true, location: 'Hidden Clinic', people: ['p2'] }),
      ...Array.from({ length: 12 }, (_, i) => timed('2026-10-23', at(16 + Math.floor(i / 2), (i % 2) * 30), at(16 + Math.floor(i / 2), (i % 2) * 30 + 15), { title: `Errand ${i + 1}` })),
    ];
    renderSheet(stateWith({ events }));

    const titles = sheetTitles();
    expect(titles).toHaveLength(15);
    expect(titles.slice(0, 3)).toEqual(['Trash day', 'Haircut', 'Busy']);
    expect(screen.queryByText(/Hidden Clinic/)).toBeNull();
    expect(screen.getByText('Alex · Main Street')).toBeTruthy();
    expect(document.querySelector('.day-sheet .more')).toBeNull(); // nothing is left out
  });

  it('shows the NOW line and what is over on today', () => {
    nowMs = Date.parse('2026-10-22T19:30:00Z'); // 12:30
    const events = [
      timed('2026-10-22', '09:00', '10:00', { title: 'Pilates' }),
      timed('2026-10-22', '15:00', '16:00', { title: 'Dentist' }),
    ];
    renderSheet(stateWith({ events }), { date: '2026-10-22', nowMs });

    const order = [...document.querySelectorAll('.day-sheet-list .ev, .day-sheet-list .nowline')].map((el) => (el.classList.contains('nowline') ? 'NOW' : el.querySelector('.title')!.textContent));
    expect(order).toEqual(['Pilates', 'NOW', 'Dentist']);
    expect(screen.getByText('Pilates').closest('.ev')!.classList.contains('past')).toBe(true);
  });

  it('shows nothing for a day that has gone by under it', () => {
    renderSheet(stateWith(), { date: '2026-10-21' });

    expect(sheet()).toBeNull();
  });

  it('calls onClose from the button and from the dark around it, and not from a tap inside', () => {
    const onClose = vi.fn();
    renderSheet(stateWith({ events: many('2026-10-23', 1) }), { onClose });

    fireEvent.click(screen.getByText('Chore 1'));
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(document.querySelector('.day-sheet-scrim')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('logs a handler that throws instead of letting it escape into the page', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const escaped = vi.fn();
    window.addEventListener('error', escaped);
    const boom = new Error('close failed');
    renderSheet(stateWith(), { onClose: () => { throw boom; } });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(document.querySelector('.day-sheet-scrim')!);

    window.removeEventListener('error', escaped);
    expect(escaped).not.toHaveBeenCalled();
    expect(logged.mock.calls).toEqual([[boom], [boom]]);
  });

  it('says whose events it shows when it is filtered, and only theirs', () => {
    const events = [
      timed('2026-10-23', '09:00', '10:00', { title: 'Dentist', people: ['p1'] }),
      timed('2026-10-23', '11:00', '12:00', { title: 'Soccer', people: ['p2'] }),
    ];
    renderSheet(stateWith({ events }), { person: 'p1' });

    expect(sheetTitles()).toEqual(['Dentist']);
    expect(screen.getByText('Alex only')).toBeTruthy();
  });

  it('says nothing about a filter when it shows everyone', () => {
    renderSheet(stateWith());

    expect(document.querySelector('.day-sheet-only')).toBeNull();
  });
});

describe('Home’s +N more', () => {
  it('is a button that opens the day it counts, with all of it', () => {
    renderWith(() => <Home />, stateWith({ events: many('2026-10-23', 9) }));
    expect(screen.getAllByText(/^Chore/)).toHaveLength(6);

    fireEvent.click(screen.getByRole('button', { name: '+3 more' }));

    expect(screen.getByRole('heading', { name: 'Friday, October 23' })).toBeTruthy();
    expect(sheetTitles()).toEqual(Array.from({ length: 9 }, (_, i) => `Chore ${i + 1}`));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(sheet()).toBeNull();
    expect(screen.getAllByText(/^Chore/)).toHaveLength(6);
  });

  it('opens the day of the column it is in', () => {
    renderWith(() => <Home />, stateWith({ events: [...many('2026-10-22', 8), ...many('2026-10-24', 8, { title: 'Later' })] }));

    fireEvent.click(within(document.querySelectorAll<HTMLElement>('.day')[2]!).getByRole('button', { name: /more$/ }));

    expect(screen.getByRole('heading', { name: 'Saturday, October 24' })).toBeTruthy();
    expect(sheetTitles()[0]).toBe('Later'); // Chore 1... would be Thursday's
  });

  it('opens a sheet that follows the person Home is filtered to', () => {
    const events = [
      ...many('2026-10-23', 8, { people: ['p1'] }),
      timed('2026-10-23', '20:00', '21:00', { title: 'Sam’s late one', people: ['p2'] }),
    ];
    renderWith(() => <Home />, stateWith({ events }));

    fireEvent.click(screen.getByRole('button', { name: /Alex/ }));
    fireEvent.click(screen.getByRole('button', { name: /more$/ }));

    expect(screen.queryByText('Sam’s late one')).toBeNull();
    expect(screen.getByText('Alex only')).toBeTruthy();
  });

  it('is not there when everything fits', () => {
    renderWith(() => <Home />, stateWith({ events: many('2026-10-22', 2) }));

    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  });
});

describe('sizes', () => {
  it('keeps every new touch target at 56px or more', () => {
    expect(px(rule('.more'), 'height')).toBeGreaterThanOrEqual(56);
    const close = rule('.day-sheet-close');
    expect(px(close, 'height')).toBeGreaterThanOrEqual(56);
    expect(px(close, 'min-width')).toBeGreaterThanOrEqual(56);
    expect(px(rule('.month-cell'), 'min-height')).toBeGreaterThanOrEqual(56);
  });

  it('keeps event titles at 22px or more, in the month and in the sheet', () => {
    expect(px(rule('.mc-title'), 'font-size')).toBeGreaterThanOrEqual(22);
    expect(px(rule('.ev .title'), 'font-size')).toBeGreaterThanOrEqual(22); // the sheet's rows are the same
    expect(px(rule('.allday'), 'font-size')).toBeGreaterThanOrEqual(22);
  });

  it('dims the days around the month, and more the days with no events, so a blank one is not read as free', () => {
    const opacity = (selector: string) => Number(/opacity:\s*([\d.]+)/.exec(rule(selector))?.[1] ?? 1);
    expect(opacity('.month-cell.out')).toBeLessThan(1);
    expect(opacity('.month-cell.unknown')).toBeLessThan(opacity('.month-cell.out'));
  });

  it('lets the sheet’s list scroll, and the rest of the sheet stay put', () => {
    const list = rule('.day-sheet-list');
    expect(list).toMatch(/overflow-y:\s*auto/);
    expect(list).toMatch(/min-height:\s*0/);
    expect(rule('.day-sheet')).toMatch(/height:\s*7\d\dpx/); // inside the 800px page
  });

  it('keeps the month grid inside the page, between the top bar and the bottom bar', () => {
    const grid = rule('.month-grid');
    expect(px(grid, 'top')).toBe(64);
    expect(px(grid, 'bottom')).toBe(96);
    expect(grid).toMatch(/repeat\(7,/);
  });
});
