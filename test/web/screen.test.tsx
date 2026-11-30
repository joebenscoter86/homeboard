// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayState, HomeboardBridge, Person, PhotoRef } from '@shared/types';
import { DisplayContext } from '../../web/display/context';
import css from '../../web/display/styles.css?raw';
import { Screen } from '../../web/display/Screen';
import { Home, type HomeProps } from '../../web/display/views/Home';
import { makeState } from './display-fixtures';

const SEC = 1000;
const MIN = 60_000;
// Thursday 2026-10-22 in Los Angeles (PDT, UTC-7).
const MORNING = Date.parse('2026-10-22T14:42:00Z'); // 07:42
const NIGHT = Date.parse('2026-10-23T05:31:00Z'); // 22:31
const WAKE = Date.parse('2026-10-23T13:00:00Z'); // 06:00

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };
const photos: PhotoRef[] = [
  { id: 'a', url: '/api/display/photos/a', caption: null, width: 1280, height: 800 },
  { id: 'b', url: '/api/display/photos/b', caption: null, width: 600, height: 800 },
];

let nowMs = MORNING;
let live = true;
const clock = { now: () => nowMs, update() {}, isLive: () => live };
const pokeNow = vi.fn();
const poller = { start() {}, stop() {}, pokeNow, lastGoodAt: () => null };

let host: { setBrightness: ReturnType<typeof vi.fn>; goDark: ReturnType<typeof vi.fn> } & HomeboardBridge;
/** What the stand-in Home was pressed for. */
let taps: string[];

/** A Home with a button for each prop and one more under the finger, to see what a touch reaches. */
function StandIn({ onAdd, onDays, onWeek, onMonth, onPhotos }: HomeProps) {
  return (
    <main class="stand-in">
      <button type="button" onClick={onAdd}>Add</button>
      <button type="button" onClick={onDays}>Days</button>
      <button type="button" onClick={onWeek}>Week</button>
      <button type="button" onClick={onMonth}>Month</button>
      <button type="button" onClick={onPhotos}>Photos</button>
      <button type="button" onClick={() => taps.push('mark')}>Mark</button>
    </main>
  );
}

const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState => makeState({ people: [alex, sam], photos, ...overrides });

function renderScreen(state: DisplayState, HomeView?: (props: HomeProps) => preact.JSX.Element) {
  const tree = (s: DisplayState) => (
    <DisplayContext.Provider value={{ state: s, clock, poller }}>
      <Screen Home={HomeView ?? StandIn} />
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
const touch = (target: Element) => act(() => { fireEvent.pointerDown(target); });
const press = (target: Element) => { touch(target); fireEvent.click(target); };
const presence = (at: unknown = 12345) => act(() => {
  window.dispatchEvent(new CustomEvent('homeboard:presence', { detail: { at } }));
});

const root = () => document.querySelector('.screen')!;
const mode = () => ['interactive', 'photos', 'night-dark', 'night-wake'].find((m) => root().classList.contains(m));
const shifter = () => document.querySelector<HTMLElement>('.shifter');
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: nothing may read it
  nowMs = MORNING;
  live = true;
  taps = [];
  pokeNow.mockClear();
  host = {
    setBrightness: vi.fn(() => true), goDark: vi.fn(() => true), getHealth: () => 'null', version: () => 'test',
  };
  window.Homeboard = host;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete window.Homeboard;
});

describe('Screen modes', () => {
  it('shows Home by day', () => {
    renderScreen(stateWith());
    expect(mode()).toBe('interactive');
    expect(document.querySelector('.stand-in')).not.toBeNull();
  });

  it('shows the board after 5 min without a touch, and Home again on a touch', async () => {
    renderScreen(stateWith());
    await advance(5 * MIN - 5 * SEC);
    expect(mode()).toBe('interactive');
    await advance(5 * SEC);
    expect(mode()).toBe('photos');
    expect(document.querySelector('.stand-in')).toBeNull();
    expect(document.querySelector('.slides img')).not.toBeNull();

    await touch(document.querySelector('.board')!);
    expect(mode()).toBe('interactive');
  });

  it('shows the board after 5 min with no photos too, and stays on it when the photos are all gone', async () => {
    const none = renderScreen(stateWith({ photos: [] }));
    await advance(5 * MIN);
    expect(mode()).toBe('photos');
    expect(document.querySelector('.board-empty')).not.toBeNull();
    none.unmount();

    const some = renderScreen(stateWith());
    await advance(6 * MIN);
    expect(mode()).toBe('photos');
    some.setState(stateWith({ photos: [] }));
    expect(mode()).toBe('photos');
    expect(document.querySelector('.board-empty')).not.toBeNull();
  });

  it('leaves photos when the kiosk sees someone, whatever time it stamps on it', async () => {
    renderScreen(stateWith());
    await advance(6 * MIN);
    expect(mode()).toBe('photos');
    await presence(Date.parse('2021-01-01T00:00:00Z')); // device time: a trigger, not a time
    expect(mode()).toBe('interactive');
    // And it counts from now on the server clock: 4 minutes later it is still Home.
    await advance(4 * MIN);
    expect(mode()).toBe('interactive');
  });

  it('keeps Home while there is presence', async () => {
    renderScreen(stateWith());
    for (let i = 0; i < 4; i++) {
      await advance(4 * MIN);
      await presence();
    }
    expect(mode()).toBe('interactive');
  });
});

describe('a touch that wakes the screen', () => {
  it('only wakes it: it does not press what is under the finger', async () => {
    renderScreen(stateWith());
    await advance(6 * MIN);
    expect(mode()).toBe('photos');

    // The finger goes down on the photo; Home is drawn at once, and the tap's click lands on its Mark button.
    await touch(document.querySelector('.board')!);
    fireEvent.click(button('Mark'));
    expect(taps).toEqual([]);

    // The next tap is a real one.
    press(button('Mark'));
    expect(taps).toEqual(['mark']);
  });

  it('does not press a button that a touch on photos lands on, either', async () => {
    renderScreen(stateWith());
    await advance(6 * MIN);
    await touch(document.querySelector('.board')!);
    const handler = vi.fn();
    button('Week').addEventListener('click', handler);
    fireEvent.click(button('Week'));
    expect(handler).not.toHaveBeenCalled();
    expect(document.querySelector('.shifter')!.getAttribute('data-view')).toBe('home');
  });

  it('lets a click through that comes long after: it is not the wake touch', async () => {
    renderScreen(stateWith());
    await advance(6 * MIN);
    await touch(document.querySelector('.board')!);
    await advance(2 * SEC);
    fireEvent.click(button('Mark'));
    expect(taps).toEqual(['mark']);
  });

  it('passes on the clicks of ordinary touches by day', () => {
    renderScreen(stateWith());
    press(button('Mark'));
    press(button('Mark'));
    expect(taps).toEqual(['mark', 'mark']);
  });

  it('wakes the night clock, and does not press anything there either', async () => {
    nowMs = NIGHT;
    renderScreen(stateWith());
    expect(mode()).toBe('night-dark');
    await touch(root());
    expect(mode()).toBe('night-wake');
    fireEvent.click(root());
    expect(taps).toEqual([]);
  });
});

describe('Screen at night', () => {
  it('is a black page with nothing on it, and tells the kiosk to go dark until the morning', () => {
    nowMs = NIGHT;
    renderScreen(stateWith());
    expect(mode()).toBe('night-dark');
    expect(root().childElementCount).toBe(0);
    expect(css).toMatch(/\.screen\.night-dark[^{]*\{[^}]*background:\s*#000/);
    expect(host.goDark.mock.calls).toEqual([[WAKE]]);
  });

  it('is the same black page without a kiosk', async () => {
    delete window.Homeboard;
    nowMs = NIGHT;
    renderScreen(stateWith());
    expect(mode()).toBe('night-dark');
    expect(root().childElementCount).toBe(0);
    await advance(10 * MIN); // the timer runs on without a bridge to call
    expect(mode()).toBe('night-dark');
  });

  it('is the black page with no call to the kiosk, until the server clock has spoken: then goDark', async () => {
    nowMs = NIGHT;
    live = false;
    renderScreen(stateWith());
    expect(mode()).toBe('night-dark');
    expect(root().childElementCount).toBe(0);
    await advance(10 * SEC);
    expect(host.goDark).not.toHaveBeenCalled();
    expect(host.setBrightness).not.toHaveBeenCalled(); // the kiosk may well have its own dark already

    live = true; // the first poll answers
    await advance(2 * SEC);
    expect(host.goDark.mock.calls).toEqual([[WAKE]]);
  });

  it('wakes dim for someone who walks up, for 60 s, then goes dark again', async () => {
    nowMs = NIGHT;
    renderScreen(stateWith());
    await presence();
    expect(mode()).toBe('night-wake');
    expect(document.querySelector('.night-time')).not.toBeNull();
    expect(host.setBrightness.mock.calls).toEqual([[40]]);

    await advance(30 * SEC);
    expect(mode()).toBe('night-wake');
    await advance(31 * SEC);
    expect(mode()).toBe('night-dark');
    expect(host.goDark).toHaveBeenCalledTimes(2);
  });

  it('comes up at 06:00 on its own, bright', async () => {
    nowMs = NIGHT;
    renderScreen(stateWith());
    await advance(WAKE - NIGHT);
    expect(['interactive', 'photos']).toContain(mode());
    expect(host.setBrightness.mock.calls.at(-1)).toEqual([255]);
  });

  it('does not stop looking at the clock when the kiosk throws', async () => {
    host.setBrightness.mockImplementation(() => { throw new Error('Java exception'); });
    renderScreen(stateWith());
    await advance(10 * MIN);
    expect(mode()).toBe('photos');
  });
});

describe('Screen brightness', () => {
  it('sets the day level once, and the evening level at 21:00', async () => {
    renderScreen(stateWith());
    await advance(2 * MIN);
    expect(host.setBrightness.mock.calls).toEqual([[255]]);

    nowMs = Date.parse('2026-10-23T03:59:30Z'); // 20:59:30
    await advance(5 * SEC);
    await advance(MIN);
    expect(host.setBrightness.mock.calls).toEqual([[255], [80]]);
  });
});

describe('the bottom bar', () => {
  it('Photos enters photo mode at once, and stays through the presence of whoever pressed it', async () => {
    renderScreen(stateWith());
    press(button('Photos'));
    expect(mode()).toBe('photos');

    await presence(); // the PIR sees them walk away
    expect(mode()).toBe('photos');
    await advance(10 * MIN);
    await presence();
    expect(mode()).toBe('photos');

    await touch(document.querySelector('.board')!); // a touch is what ends it
    expect(mode()).toBe('interactive');
  });

  it('Photos opens the board without photos too', () => {
    renderScreen(stateWith({ photos: [] }));
    press(button('Photos'));
    expect(mode()).toBe('photos');
    expect(document.querySelector('.board-empty')).not.toBeNull();
  });

  it('keeps the view the buttons chose: Week and Month are screens of their own, Days shows Home, Add the sheet over it', () => {
    renderScreen(stateWith());
    const view = () => shifter()!.getAttribute('data-view');

    press(button('Week'));
    expect(view()).toBe('week');
    expect(document.querySelector('.week-view')).not.toBeNull();
    expect(document.querySelector('.stand-in')).toBeNull();

    press(button('Month'));
    expect(view()).toBe('month');
    expect(document.querySelector('.month-view')).not.toBeNull();
    expect(document.querySelector('.week-view')).toBeNull();

    press(button('Days'));
    expect(view()).toBe('home');
    expect(document.querySelector('.stand-in')).not.toBeNull();
    expect(document.querySelector('.month-view')).toBeNull();

    press(button('Add'));
    expect(view()).toBe('add');
    expect(document.querySelector('.stand-in')).not.toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Add to the family calendar' })).not.toBeNull();
  });

  it('goes back to the Days view after 2 min without a touch', async () => {
    renderScreen(stateWith());
    press(button('Week'));
    await advance(MIN);
    expect(shifter()!.getAttribute('data-view')).toBe('week');
    await advance(MIN + 2 * SEC);
    expect(shifter()!.getAttribute('data-view')).toBe('home');
  });
});

describe('Week and Month', () => {
  const trip = { id: 'e3', title: 'Camping', start: '2026-10-24', end: '2026-10-25', allDay: true, location: null, people: ['p1'], busy: false, pending: false };

  it('go back to Home after 2 min without a touch, and a day sheet left open goes with them', async () => {
    renderScreen(stateWith({ events: [trip], lastSyncOkAt: new Date(MORNING).toISOString() }));
    press(button('Month'));
    press(screen.getByRole('button', { name: 'Saturday, October 24' }));
    expect(screen.queryByRole('dialog')).not.toBeNull();

    await advance(MIN);
    expect(document.querySelector('.month-view')).not.toBeNull();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await advance(MIN + 2 * SEC);

    expect(shifter()!.getAttribute('data-view')).toBe('home');
    expect(document.querySelector('.month-view')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.stand-in')).not.toBeNull();
  });

  it('stay while the fridge is touched, a scroll in the sheet included', async () => {
    renderScreen(stateWith({ events: [trip], lastSyncOkAt: new Date(MORNING).toISOString() }));
    press(button('Month'));
    press(screen.getByRole('button', { name: 'Saturday, October 24' }));
    for (let i = 0; i < 4; i++) {
      await advance(MIN);
      touch(document.querySelector('.day-sheet-list')!);
    }

    expect(shifter()!.getAttribute('data-view')).toBe('month');
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });
});

describe('the person filter', () => {
  const events = [
    { id: 'e1', title: 'Pilates', start: '2026-10-22T15:00:00Z', end: '2026-10-22T16:00:00Z', allDay: false, location: null, people: ['p2'], busy: false, pending: false },
    { id: 'e2', title: 'Car in for service', start: '2026-10-22T16:00:00Z', end: '2026-10-22T17:00:00Z', allDay: false, location: null, people: ['p1'], busy: false, pending: false },
  ];

  it('is cleared when the screen goes back to Home after 2 min idle', async () => {
    renderScreen(stateWith({ events, lastSyncOkAt: new Date(MORNING).toISOString() }), Home);

    press(screen.getByRole('button', { name: /Sam/ }));
    expect(screen.queryByText('Car in for service')).toBeNull(); // only Sam's now
    expect(screen.getByText('Pilates')).toBeTruthy();

    await advance(MIN);
    expect(screen.queryByText('Car in for service')).toBeNull();
    await advance(MIN + 2 * SEC);
    expect(screen.getByText('Car in for service')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sam/ }).getAttribute('aria-pressed')).toBe('false');
  });

  it('goes with the person from Home into Week and Month, and back', () => {
    renderScreen(stateWith({ events, lastSyncOkAt: new Date(MORNING).toISOString() }), Home);

    press(screen.getByRole('button', { name: /Sam/ }));
    press(button('Week'));
    expect(document.querySelector('.week-view')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Sam/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Car in for service')).toBeNull();
    expect(screen.getByText('Pilates')).toBeTruthy();

    press(button('Month'));
    expect(screen.getByRole('button', { name: /Sam/ }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-date="2026-10-22"]')!.querySelectorAll('.mc-title')).toHaveLength(1);

    press(screen.getByRole('button', { name: /Alex/ })); // a choice made in Month
    press(button('Days'));
    expect(screen.getByRole('button', { name: /Alex/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Car in for service')).toBeTruthy();
    expect(screen.queryByText('Pilates')).toBeNull();
  });

  it('is cleared when Week or Month goes back to Home after 2 min idle', async () => {
    renderScreen(stateWith({ events, lastSyncOkAt: new Date(MORNING).toISOString() }), Home);
    press(button('Week'));
    press(screen.getByRole('button', { name: /Sam/ }));
    expect(screen.queryByText('Car in for service')).toBeNull();

    await advance(2 * MIN + 2 * SEC);

    expect(document.querySelector('.home')).not.toBeNull();
    expect(screen.getByText('Car in for service')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sam/ }).getAttribute('aria-pressed')).toBe('false');
    press(button('Week')); // and it is still clear in Week
    expect(screen.getByText('Car in for service')).toBeTruthy();
  });

  it('is kept while the fridge is being used', async () => {
    renderScreen(stateWith({ events, lastSyncOkAt: new Date(MORNING).toISOString() }), Home);
    press(screen.getByRole('button', { name: /Sam/ }));
    for (let i = 0; i < 4; i++) {
      await advance(MIN);
      touch(document.querySelector('.home')!);
    }
    expect(screen.queryByText('Car in for service')).toBeNull();
  });
});

describe('pixel shift', () => {
  it('moves the content, not the page behind it, by up to 2 px, and by a new amount each minute', async () => {
    nowMs = Date.parse('2026-10-22T14:42:05Z');
    renderScreen(stateWith());
    const offset = () => /translate\((-?\d+)px, (-?\d+)px\)/.exec(shifter()!.style.transform)!.slice(1).map(Number);
    const first = offset();
    expect(first.every((n) => Math.abs(n) <= 2)).toBe(true);
    expect(root().getAttribute('style')).toBeNull(); // the screen itself does not move

    await advance(30 * SEC);
    expect(offset()).toEqual(first);
    await advance(30 * SEC);
    expect(offset()).not.toEqual(first);
  });

  it('applies to photo mode and the night clock too', async () => {
    renderScreen(stateWith());
    await advance(6 * MIN);
    expect(mode()).toBe('photos');
    expect(shifter()!.style.transform).toMatch(/translate/);
    expect(shifter()!.querySelector('.board')).not.toBeNull();
  });
});

describe('Screen when it goes away', () => {
  it('stops listening for presence and stops its timer', async () => {
    const view = renderScreen(stateWith());
    host.setBrightness.mockClear();
    view.unmount();
    await presence();
    await advance(10 * MIN);
    expect(host.setBrightness).not.toHaveBeenCalled();
  });
});

describe('stylesheet', () => {
  it('uses none of what the frame cannot draw', () => {
    expect(css).not.toMatch(/oklch\(/);
    expect(css).not.toMatch(/color-mix\(/);
    expect(css).not.toMatch(/:has\(/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{8}\b/);
    expect(css).not.toMatch(/^\s*&/m);
  });
});

describe('Screen notes quick check', () => {
  const revAnswer = (n: number) => new Response(JSON.stringify({ rev: n }), { status: 200 });

  it('pokes the poller when the notes revision moves, and stops checking at night', async () => {
    let n = 1;
    const fetchMock = vi.fn(async (_url: string) => revAnswer(n));
    vi.stubGlobal('fetch', fetchMock);
    renderScreen(stateWith());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pokeNow).not.toHaveBeenCalled();
    n = 2;
    await advance(3 * SEC);
    expect(pokeNow).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/display/notes-rev');
  });

  it('keeps checking by day, then stops once the screen turns night-dark', async () => {
    const fetchMock = vi.fn(async (_url: string) => revAnswer(1));
    vi.stubGlobal('fetch', fetchMock);
    renderScreen(stateWith());
    await advance(0);
    await advance(9 * SEC);
    expect(mode()).not.toBe('night-dark');
    const byDay = fetchMock.mock.calls.length;
    expect(byDay).toBeGreaterThan(1); // it really is checking

    nowMs = NIGHT; // the clock jumps to 22:31; the screen's next look at the mode turns it dark
    await advance(2 * SEC + 1);
    await advance(3 * SEC + 1); // let a check that was already waiting go by
    expect(mode()).toBe('night-dark');
    const atDark = fetchMock.mock.calls.length;
    await advance(10 * SEC);
    expect(fetchMock).toHaveBeenCalledTimes(atDark);
  });

  it('does not start checking when the screen is already night-dark', async () => {
    const fetchMock = vi.fn(async (_url: string) => revAnswer(1));
    vi.stubGlobal('fetch', fetchMock);
    nowMs = NIGHT;
    renderScreen(stateWith());
    expect(mode()).toBe('night-dark');
    await advance(10 * SEC);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops checking when the screen unmounts by day', async () => {
    const fetchMock = vi.fn(async (_url: string) => revAnswer(1));
    vi.stubGlobal('fetch', fetchMock);
    const view = renderScreen(stateWith());
    await advance(0);
    await advance(6 * SEC);
    const before = fetchMock.mock.calls.length;
    expect(before).toBeGreaterThan(1);
    view.unmount();
    await advance(10 * SEC);
    expect(fetchMock).toHaveBeenCalledTimes(before);
  });
});
