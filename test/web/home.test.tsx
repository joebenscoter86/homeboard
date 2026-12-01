// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, DisplayState, Note, Person, Weather } from '@shared/types';
import { DisplayContext } from '../../web/display/context';
import css from '../../web/display/styles.css?raw';
import { Home, type HomeProps } from '../../web/display/views/Home';
import { makeState } from './display-fixtures';

// Thursday 2026-10-22, 07:05 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:05:00Z');
const MIN = 60_000;

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };

let nowMs = NOW;
const clock = { now: () => nowMs, update() {}, isLive: () => true };
const pokeNow = vi.fn();
const poller = { start() {}, stop() {}, pokeNow, lastGoodAt: () => null };

let seq = 0;
const event = (extra: Partial<AgendaEvent>): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event', start: '2026-10-22T20:00:00Z', end: '2026-10-22T21:00:00Z', allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});
const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState =>
  makeState({ people: [alex, sam], lastSyncOkAt: new Date(NOW - MIN).toISOString(), ...overrides });

function renderHome(state: DisplayState, props: HomeProps = {}) {
  const tree = (s: DisplayState) => (
    <DisplayContext.Provider value={{ state: s, clock, poller }}>
      <Home {...props} />
    </DisplayContext.Provider>
  );
  const view = render(tree(state));
  return { ...view, setState: (next: DisplayState) => view.rerender(tree(next)) };
}

/** Moves the server clock on and runs the timers that fall in that time. */
const advance = (ms: number) => act(async () => {
  nowMs += ms;
  await vi.advanceTimersByTimeAsync(ms);
});

/** Lets a request that is already under way finish. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

const stamp = () => document.querySelector('.stamp')!;
/** The first rule in the stylesheet for exactly this selector. */
const rule = (selector: string): string => {
  const sheet = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(sheet)?.[1] ?? '';
};
const px = (block: string, property: string): number => Number(new RegExp(`(?:^|[\\s;])${property}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(block)?.[1] ?? 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: Home must not read it
  nowMs = NOW;
  pokeNow.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Home', () => {
  it('renders Nothing planned for an empty day', () => {
    const tomorrow = event({ title: 'Haircut', start: '2026-10-23T19:00:00Z', end: '2026-10-23T20:00:00Z' });
    renderHome(stateWith({ events: [tomorrow] }));

    // Today and Saturday are empty; Friday has the haircut.
    expect(screen.getAllByText('Nothing planned')).toHaveLength(2);
    expect(screen.getByText('Haircut')).toBeTruthy();
  });

  it('shows Nothing planned in all three columns when there are no events', () => {
    renderHome(stateWith());

    expect(screen.getAllByText('Nothing planned')).toHaveLength(3);
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('Fri')).toBeTruthy();
    expect(screen.getByText('Sat')).toBeTruthy();
    expect(screen.getByText('Thu 22')).toBeTruthy();
    expect(screen.getByText('Oct 23')).toBeTruthy();
  });

  it('busy event shows Busy without location', () => {
    // The state already strips a busy event's title and location; a location that slipped through stays off.
    const busy = event({ title: null, busy: true, location: null, people: ['p2'], start: '2026-10-23T21:00:00Z', end: '2026-10-23T22:00:00Z' });
    const leaky = event({ title: 'Private', busy: true, location: 'Hidden Clinic', people: ['p1'] });
    renderHome(stateWith({ events: [busy, leaky] }));

    expect(screen.getAllByText('Busy')).toHaveLength(2);
    expect(screen.queryByText(/Hidden Clinic/)).toBeNull();
    expect(screen.queryByText('Private')).toBeNull();
    expect(screen.getAllByText('Sam')).toHaveLength(2); // the chip, and who it is for
  });

  it('stale stamp turns amber after 10 min', async () => {
    renderHome(stateWith({ lastSyncOkAt: new Date(NOW - 9 * MIN).toISOString() }));

    expect(stamp().textContent).toBe('Updated 9 min ago');
    expect(stamp().classList.contains('stale')).toBe(false);

    await advance(2 * MIN); // 11 min since the last good sync, with no new state
    expect(stamp().textContent).toBe('Updated 11 min ago');
    expect(stamp().classList.contains('stale')).toBe(true);
  });

  it('turns the stamp amber when no sync has succeeded yet', () => {
    renderHome(stateWith({ lastSyncOkAt: null }));

    expect(stamp().textContent).toBe('Not updated yet');
    expect(stamp().classList.contains('stale')).toBe(true);
  });

  it('keeps the stamp green up to 10 minutes and says just now for a fresh sync', () => {
    renderHome(stateWith({ lastSyncOkAt: new Date(NOW - 10 * MIN).toISOString() }));
    expect(stamp().classList.contains('stale')).toBe(false);

    cleanup();
    renderHome(stateWith({ lastSyncOkAt: new Date(NOW - 5_000).toISOString() }));
    expect(stamp().textContent).toBe('Updated just now');
  });

  it('200-char title has the clamp class', () => {
    const long = 'Q'.repeat(200);
    renderHome(stateWith({ events: [event({ title: long })] }));

    const title = screen.getByText(long);
    expect(title.classList.contains('clamp')).toBe(true);
    expect(rule('.clamp')).toMatch(/-webkit-line-clamp:\s*2\b/);
    expect(rule('.clamp')).toMatch(/overflow:\s*hidden/);
  });

  it('takes the clock and the date from the server clock, in the household zone', () => {
    renderHome(stateWith());

    expect(document.querySelector('.clock')!.textContent).toBe('7:05am');
    expect(screen.getByText('Thursday, October 22')).toBeTruthy();
  });

  it('keeps the clock moving, and the day too, on the server clock', async () => {
    renderHome(stateWith());

    await advance(MIN);
    expect(document.querySelector('.clock')!.textContent).toBe('7:06am');

    await advance(17 * 3_600_000 + 54 * MIN); // to 01:00 the next morning
    expect(document.querySelector('.clock')!.textContent).toBe('1:00am');
    expect(screen.getByText('Friday, October 23')).toBeTruthy();
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('Sun')).toBeTruthy(); // the columns have moved on with it
  });

  it('shows who the events are for, with the person’s color on the bar', () => {
    const dentist = event({ title: 'Dentist', people: ['p1'], location: 'Main Street' });
    renderHome(stateWith({ events: [dentist] }));

    const row = screen.getByText('Dentist').closest('.ev') as HTMLElement;
    expect(row.querySelector('.who')!.textContent).toBe('Alex · Main Street');
    expect((row.querySelector('.bar') as HTMLElement).style.backgroundColor).toBe('rgb(79, 179, 169)');
  });

  it('marks what is over, where now is, and which is next', () => {
    const over = event({ title: 'Pilates', start: '2026-10-22T13:30:00Z', end: '2026-10-22T14:00:00Z' }); // 06:30 to 07:00
    const next = event({ title: 'Car in for service', start: '2026-10-22T16:00:00Z', end: '2026-10-22T17:00:00Z' });
    const later = event({ title: 'Dentist', start: '2026-10-22T22:00:00Z', end: '2026-10-22T23:00:00Z' });
    renderHome(stateWith({ events: [over, next, later] }));

    const today = document.querySelector('.day.today')!;
    const order = [...today.querySelectorAll('.ev, .nowline')].map((el) => (el.classList.contains('nowline') ? 'NOW' : el.querySelector('.title')!.textContent));
    expect(order).toEqual(['Pilates', 'NOW', 'Car in for service', 'Dentist']);
    expect(screen.getByText('Pilates').closest('.ev')!.classList.contains('past')).toBe(true);
    expect(screen.getByText('Dentist').closest('.ev')!.classList.contains('past')).toBe(false);
    const nextRow = screen.getByText('Car in for service').closest('.ev')!;
    expect(nextRow.classList.contains('next')).toBe(true);
    expect(nextRow.querySelector('.time')!.textContent).toBe('9:00 – 10:00am · next');
    expect(screen.getByText('Pilates').closest('.ev')!.querySelector('.time')!.textContent).toBe('6:30 – 7:00am');
  });

  it('puts all-day events on top as a banner in the person’s color', () => {
    const trash = event({ title: 'Trash out tonight', allDay: true, start: '2026-10-22', end: '2026-10-23', people: ['p2'] });
    const dentist = event({ title: 'Dentist' });
    renderHome(stateWith({ events: [dentist, trash] }));

    const banner = screen.getByText('Trash out tonight');
    expect(banner.classList.contains('allday')).toBe(true);
    expect(banner.style.backgroundColor).toBe('rgb(240, 138, 108)');
    const column = document.querySelector('.day.today')!;
    expect(column.querySelector('.allday')).toBe(banner);
    expect(column.querySelector('.nowline')).not.toBeNull(); // the timed event beneath it
  });

  it('says how many more there are beyond six', () => {
    const nine = Array.from({ length: 9 }, (_, i) =>
      event({ title: `Chore ${i}`, start: `2026-10-23T${String(15 + i).padStart(2, '0')}:00:00Z`, end: `2026-10-23T${String(15 + i).padStart(2, '0')}:30:00Z` }),
    );
    renderHome(stateWith({ events: nine }));

    expect(screen.getByText('+3 more')).toBeTruthy();
    expect(screen.getByText('Chore 5')).toBeTruthy();
    expect(screen.queryByText('Chore 6')).toBeNull();
  });

  it('marks an event that is still being saved', () => {
    renderHome(stateWith({ events: [event({ title: 'Plumber', pending: true })] }));

    expect(screen.getByText('Plumber').closest('.ev')!.classList.contains('pending')).toBe(true);
  });
});

describe('Home people chips', () => {
  const events = () => [
    event({ title: 'Dentist', people: ['p1'] }),
    event({ title: 'Soccer', people: ['p2'], start: '2026-10-22T21:00:00Z', end: '2026-10-22T22:00:00Z' }),
  ];
  const chip = (name: string) => screen.getByRole('button', { name });

  it('shows a chip per person, in their color', () => {
    renderHome(stateWith());

    expect(chip('Alex').textContent).toBe('AAlex');
    expect((chip('Alex').querySelector('.dot') as HTMLElement).style.backgroundColor).toBe('rgb(79, 179, 169)');
    expect((chip('Sam').querySelector('.dot') as HTMLElement).style.backgroundColor).toBe('rgb(240, 138, 108)');
  });

  it('filters to one person on a tap, and clears on a second tap', () => {
    renderHome(stateWith({ events: events() }));
    expect(screen.getByText('Dentist')).toBeTruthy();
    expect(screen.getByText('Soccer')).toBeTruthy();

    fireEvent.click(chip('Alex'));
    expect(screen.getByText('Dentist')).toBeTruthy();
    expect(screen.queryByText('Soccer')).toBeNull();
    expect(chip('Alex').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Sam').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(chip('Alex'));
    expect(screen.getByText('Soccer')).toBeTruthy();
    expect(chip('Alex').getAttribute('aria-pressed')).toBe('false');
  });

  it('switches to another person on a tap of their chip', () => {
    renderHome(stateWith({ events: events() }));

    fireEvent.click(chip('Alex'));
    fireEvent.click(chip('Sam'));

    expect(screen.queryByText('Dentist')).toBeNull();
    expect(screen.getByText('Soccer')).toBeTruthy();
  });

  it('keeps the filter across a new state, and drops it if that person is gone', () => {
    const view = renderHome(stateWith({ events: events() }));
    fireEvent.click(chip('Alex'));

    view.setState(stateWith({ events: events(), serverTime: '2026-10-22T14:06:00.000Z' }));
    expect(screen.queryByText('Soccer')).toBeNull();

    view.setState(stateWith({ events: events(), people: [sam] }));
    expect(screen.getByText('Dentist')).toBeTruthy(); // nobody to filter by: everything shows
    expect(screen.getByText('Soccer')).toBeTruthy();
  });

  it('shows no chips when there is nobody', () => {
    renderHome(stateWith({ people: [] }));

    expect(document.querySelector('.chips')?.children.length ?? 0).toBe(0);
  });
});

describe('Home weather', () => {
  const weather = (extra: Partial<Weather> = {}): Weather => ({
    tempF: 58, code: 61, label: 'Rain', icon: 'rain', highF: 63, lowF: 51,
    precipNote: 'Rain after 3pm', fetchedAt: new Date(NOW - 5 * MIN).toISOString(), ...extra,
  });

  it('shows the temperature, the note and the high and low', () => {
    renderHome(stateWith({ weather: weather() }));

    expect(screen.getByText('58°')).toBeTruthy();
    expect(screen.getByText('Rain after 3pm · H 63 · L 51')).toBeTruthy();
    expect(document.querySelector('.weather svg')).not.toBeNull();
  });

  it('says what it is like when there is no rain note', () => {
    renderHome(stateWith({ weather: weather({ icon: 'partly', label: 'Partly cloudy', precipNote: null }) }));

    expect(screen.getByText('Partly cloudy · H 63 · L 51')).toBeTruthy();
  });

  it('is left out when there is none', () => {
    renderHome(stateWith({ weather: null }));

    expect(document.querySelector('.weather')).toBeNull();
    expect(screen.getByText('Thursday, October 22')).toBeTruthy(); // the rest is unaffected
  });

  it('is left out when the forecast is hours old, because the server could not refresh it', async () => {
    renderHome(stateWith({ weather: weather({ fetchedAt: new Date(NOW - 2 * 3_600_000).toISOString() }) }));
    expect(document.querySelector('.weather')).not.toBeNull();

    await advance(2 * 3_600_000); // the same forecast, now four hours old
    expect(document.querySelector('.weather')).toBeNull();
  });
});

describe('Home notes', () => {
  const note = (extra: Partial<Note> = {}): Note => ({
    id: 'n1', text: 'Dinner is in the oven', author: 'Sam', createdAt: '2026-10-22T13:48:00Z', doneAt: null, doneBy: null, ...extra,
  });

  it('shows a note with who wrote it and when', () => {
    renderHome(stateWith({ notes: [note()] }));

    expect(screen.getByText('Dinner is in the oven')).toBeTruthy();
    expect(document.querySelector('.byline')!.textContent).toBe('Sam · 6:48am');
  });

  it('adds the weekday to a note from an earlier day', () => {
    renderHome(stateWith({ notes: [note({ createdAt: '2026-10-21T16:30:00Z' })] }));

    expect(document.querySelector('.byline')!.textContent).toBe('Sam · Wed 9:30am');
  });

  it('shows no byline when the author is empty, as in Filming mode', () => {
    renderHome(stateWith({ notes: [note({ author: '' })] }));

    expect(screen.getByText('Dinner is in the oven')).toBeTruthy();
    expect(document.querySelector('.byline')).toBeNull();
  });

  it('sticks a note that arrives while the page runs, but not the ones already there', () => {
    const view = renderHome(stateWith({ notes: [note()] }));
    expect(document.querySelector('.sticky-arrived')).toBeNull();
    view.setState(stateWith({ notes: [note({ id: 'n2', text: 'New one' }), note()] }));
    expect(screen.getByText('New one').closest('.sticky')!.classList.contains('sticky-arrived')).toBe(true);
    expect(screen.getByText('Dinner is in the oven').closest('.sticky')!.classList.contains('sticky-arrived')).toBe(false);
  });

  it('shows the two newest notes and counts the rest', () => {
    const notes = [1, 2, 3, 4].map((n) => note({ id: `n${n}`, text: `Note ${n}` }));
    renderHome(stateWith({ notes }));

    expect(screen.getByText('Note 1')).toBeTruthy();
    expect(screen.getByText('Note 2')).toBeTruthy();
    expect(screen.queryByText('Note 3')).toBeNull();
    expect(screen.getByText('+2 more notes')).toBeTruthy();
  });

  it('fills the two slots with new notes before done ones', () => {
    const done = { doneAt: '2026-10-22T13:00:00Z', doneBy: 'alex' };
    const notes = [
      note({ id: 'n1', text: 'Done newest', createdAt: '2026-10-22T14:00:00Z', ...done }),
      note({ id: 'n2', text: 'Done older', createdAt: '2026-10-22T12:00:00Z', ...done }),
      note({ id: 'n3', text: 'Still to do', createdAt: '2026-10-22T10:00:00Z' }),
    ];
    renderHome(stateWith({ notes }));

    expect([...document.querySelectorAll('.sticky .sticky-text')].map((el) => el.textContent)).toEqual(['Still to do', 'Done newest']);
    expect(screen.getByText('+1 more notes')).toBeTruthy();
  });

  /** Stands in for the Worker: each request waits until the test answers it. */
  function deferredFetch() {
    const calls: { url: string; method?: string; answer(res: Response | Error): void }[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        calls.push({ url, method: init.method, answer: (res) => (res instanceof Error ? reject(res) : resolve(res)) });
      }));
    return calls;
  }
  const isDone = (text: string) => screen.getByText(text).closest('.sticky')!.classList.contains('sticky-done');

  it('checks a note off at once, tells the Worker, and asks for a new state', async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });
    renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    expect(isDone('Dinner is in the oven')).toBe(true); // at once, before the Worker has answered
    expect(document.querySelector('.byline')!.textContent).toBe('✓ Done · 7:05am');
    await settle();

    expect(isDone('Dinner is in the oven')).toBe(true);
    expect(calls).toEqual([{ url: '/api/display/notes/n1/done', method: 'POST' }]);
    expect(pokeNow).toHaveBeenCalledTimes(1);
  });

  it('unchecks a done note through /undone', async () => {
    const calls: { url: string; method?: string }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method });
      return new Response(null, { status: 204 });
    });
    renderHome(stateWith({ notes: [note({ doneAt: '2026-10-22T13:50:00Z', doneBy: 'alex' })] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark not done' }));
    expect(isDone('Dinner is in the oven')).toBe(false);
    expect(document.querySelector('.byline')!.textContent).toBe('Sam · 6:48am');
    await settle();

    expect(calls).toEqual([{ url: '/api/display/notes/n1/undone', method: 'POST' }]);
    expect(pokeNow).toHaveBeenCalledTimes(1);
  });

  it('holds the tap through a poll while the request is out, then goes by the state', async () => {
    const calls = deferredFetch();
    const view = renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    view.setState(stateWith({ notes: [note()] })); // a poll from before the Worker had it
    expect(isDone('Dinner is in the oven')).toBe(true);
    calls[0].answer(new Response(null, { status: 204 }));
    await settle();

    view.setState(stateWith({ notes: [note({ doneAt: '2026-10-22T14:04:00Z', doneBy: null })] }));
    expect(isDone('Dinner is in the oven')).toBe(true);
    view.setState(stateWith({ notes: [note()] })); // undone on the phone since: the tap no longer holds it
    expect(isDone('Dinner is in the oven')).toBe(false);
  });

  it('goes by the first state after the Worker has taken the tap, even when that state disagrees', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    const view = renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await settle();
    expect(isDone('Dinner is in the oven')).toBe(true);

    view.setState(stateWith({ notes: [note()] })); // undone on the phone before this poll
    expect(isDone('Dinner is in the oven')).toBe(false);
  });

  it('undoes the check if the Worker could not be told (an unhandled rejection would fail the run)', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await settle();

    expect(isDone('Dinner is in the oven')).toBe(false);
    expect(pokeNow).toHaveBeenCalledTimes(1); // a look at what the server has, either way
  });

  it('undoes the check on a server error too, and takes the note off when it is gone already', async () => {
    let status = 500;
    vi.stubGlobal('fetch', async () => new Response(null, { status }));
    const view = renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await settle();
    expect(isDone('Dinner is in the oven')).toBe(false);

    status = 404;
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await settle();
    expect(screen.queryByText('Dinner is in the oven')).toBeNull();
    view.setState(stateWith({ notes: [note()] })); // a poll that still had it
    expect(screen.queryByText('Dinner is in the oven')).toBeNull();
  });

  it('holds a second tap against the poll the first one asked for, and past the first one\'s time limit', async () => {
    const calls = deferredFetch();
    const view = renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    calls[0].answer(new Response(null, { status: 204 }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Mark not done' }));
    view.setState(stateWith({ notes: [note({ doneAt: '2026-10-22T14:05:00Z', doneBy: null })] })); // the first tap's poll
    expect(isDone('Dinner is in the oven')).toBe(false);

    await advance(5_000); // the second request is still out
    expect(isDone('Dinner is in the oven')).toBe(false);
  });

  it('goes back to the state 5 s after the Worker took the tap if no new state comes', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    await settle(); // the poll it asks for finds nothing new (a 304), so no state comes
    await advance(4_999);
    expect(isDone('Dinner is in the oven')).toBe(true);
    await advance(1);
    expect(isDone('Dinner is in the oven')).toBe(false); // the state, which someone changed back on the phone
  });

  const slots = () => [...document.querySelectorAll('.sticky .sticky-text')].map((el) => el.textContent);
  const checkOf = (text: string) => screen.getByText(text).closest('.sticky')!.querySelector('button')!;

  it('keeps a note ticked on Home in its slot, so the tick can be undone in place, until Home is left', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    const notes = [1, 2, 3].map((n) => note({ id: `n${n}`, text: `Note ${n}`, createdAt: `2026-10-22T1${4 - n}:00:00Z` }));
    const view = renderHome(stateWith({ notes }));
    expect(slots()).toEqual(['Note 1', 'Note 2']);

    fireEvent.click(checkOf('Note 1'));
    expect(slots()).toEqual(['Note 1', 'Note 2']); // not behind the open notes, in "+1 more notes"
    expect(isDone('Note 1')).toBe(true);
    await settle();
    const ticked = [{ ...notes[0], doneAt: '2026-10-22T14:05:00Z' }, notes[1], notes[2]];
    view.setState(stateWith({ notes: ticked })); // the server agrees, and orders it last
    expect(slots()).toEqual(['Note 1', 'Note 2']);

    fireEvent.click(checkOf('Note 1'));
    expect(isDone('Note 1')).toBe(false);
    expect(slots()).toEqual(['Note 1', 'Note 2']);
    await settle();

    cleanup();
    renderHome(stateWith({ notes: ticked })); // the next visit: open notes first
    expect(slots()).toEqual(['Note 2', 'Note 3']);
  });

  it('does not swap two open notes when the first is ticked', async () => {
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    const notes = [note({ id: 'n1', text: 'Note 1' }), note({ id: 'n2', text: 'Note 2', createdAt: '2026-10-22T12:00:00Z' })];
    renderHome(stateWith({ notes }));

    fireEvent.click(checkOf('Note 1'));
    expect(slots()).toEqual(['Note 1', 'Note 2']);
    expect(isDone('Note 1')).toBe(true);
    expect(isDone('Note 2')).toBe(false);
    await settle();
  });

  it('ends in the state of the last tap when an earlier request answers late', async () => {
    const calls = deferredFetch();
    const view = renderHome(stateWith({ notes: [note()] }));

    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    // The Worker has it done, though its answer to the first tap has not come back yet.
    view.setState(stateWith({ notes: [note({ doneAt: '2026-10-22T14:05:00Z', doneBy: null })] }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark not done' }));
    expect(isDone('Dinner is in the oven')).toBe(false);

    calls[0].answer(new TypeError('Failed to fetch'));
    await settle();
    expect(isDone('Dinner is in the oven')).toBe(false); // the first tap's failure does not bring "done" back

    calls[1].answer(new Response(null, { status: 204 }));
    await settle();
    expect(isDone('Dinner is in the oven')).toBe(false);
    expect(calls.map((c) => c.url)).toEqual(['/api/display/notes/n1/done', '/api/display/notes/n1/undone']);
    expect(pokeNow).toHaveBeenCalledTimes(2);
  });
});

describe('Home bottom bar', () => {
  it('has Add, Days, Week, Month and Photos as buttons', () => {
    renderHome(stateWith());

    const names = [...document.querySelectorAll('.bottom button')].map((b) => b.textContent);
    expect(names).toEqual(['+ Add', 'Days', 'Week', 'Month', 'Photos']);
    expect(screen.getByRole('button', { name: 'Days' }).getAttribute('aria-current')).toBe('page');
  });

  it('calls the handler it is given for each button, and is inert without them', () => {
    const handlers = { onAdd: vi.fn(), onDays: vi.fn(), onWeek: vi.fn(), onMonth: vi.fn(), onPhotos: vi.fn() };
    renderHome(stateWith(), handlers);

    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    fireEvent.click(screen.getByRole('button', { name: 'Month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Photos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Days' }));

    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledTimes(1);

    cleanup();
    renderHome(stateWith());
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Week' }))).not.toThrow();
  });
});

describe('Home sizes', () => {
  it('keeps event titles at 22px or more', () => {
    expect(px(rule('.ev .title'), 'font-size')).toBeGreaterThanOrEqual(22);
  });

  it('keeps every touch target at 56px or more', () => {
    for (const selector of ['.chip', '.btn']) {
      const block = rule(selector);
      const size = Math.max(px(block, 'height'), px(block, 'min-height'));
      expect(size, selector).toBeGreaterThanOrEqual(56);
    }
    // A sticky's check box is a 48px target (spec section 2).
    const check = rule('.sticky-check');
    expect(Math.max(px(check, 'width'), px(check, 'min-width'))).toBeGreaterThanOrEqual(48);
    expect(Math.max(px(check, 'height'), px(check, 'min-height'))).toBeGreaterThanOrEqual(48);
  });
});
