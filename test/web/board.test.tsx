// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { render as preactRender } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, DisplayState, Note, PhotoRef, Person, Weather } from '@shared/types';
import { AGENDA_LINES } from '../../web/display/components/AgendaColumn';
import { DisplayContext } from '../../web/display/context';
import { Board } from '../../web/display/views/Board';
import { makeState } from './display-fixtures';

// Thursday 2026-10-22, 07:42 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:42:00Z');
const SLIDE_MS = 30_000;

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };

const photo = (id: string, extra: Partial<PhotoRef> = {}): PhotoRef => ({
  id, url: `/api/display/photos/${id}`, caption: null, width: 1024, height: 768, ...extra,
});
const [a, b, c] = ['a', 'b', 'c'].map((id) => photo(id)) as [PhotoRef, PhotoRef, PhotoRef];

let nowMs = NOW;
const clock = { now: () => nowMs, update() {}, isLive: () => true };
const poller = { start() {}, stop() {}, pokeNow() {}, lastGoodAt: () => null };

let seq = 0;
/** An hour-long event today (Thursday) at `hour` o'clock in Los Angeles. */
const today = (hour: number, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event',
  start: new Date(Date.UTC(2026, 9, 22, hour + 7)).toISOString(), end: new Date(Date.UTC(2026, 9, 22, hour + 8)).toISOString(),
  allDay: false, location: null, people: [], busy: false, pending: false, ...extra,
});
/** The same, tomorrow (Friday). */
const tomorrow = (hour: number, extra: Partial<AgendaEvent> = {}): AgendaEvent => today(hour, {
  start: new Date(Date.UTC(2026, 9, 23, hour + 7)).toISOString(), end: new Date(Date.UTC(2026, 9, 23, hour + 8)).toISOString(), ...extra,
});
const weather = (extra: Partial<Weather> = {}): Weather => ({
  tempF: 58, code: 61, label: 'Rain', icon: 'rain', highF: 61, lowF: 49, precipNote: 'Rain after 3pm',
  fetchedAt: new Date(NOW - 10 * 60_000).toISOString(), ...extra,
});
/** A note Sam stuck up `minutesAgo` minutes ago. */
const note = (id: string, minutesAgo: number, extra: Partial<Note> = {}): Note => ({
  id, text: `Note ${id}`, author: 'Sam', createdAt: new Date(NOW - minutesAgo * 60_000).toISOString(), doneAt: null, doneBy: null, ...extra,
});

const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState =>
  makeState({ people: [alex, sam], photos: [a, b, c], ...overrides });

function renderBoard(state: DisplayState) {
  const tree = (s: DisplayState) => (
    <DisplayContext.Provider value={{ state: s, clock, poller }}>
      <Board />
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
const slides = () => [...document.querySelectorAll<HTMLImageElement>('.slides img')];
const srcs = () => slides().map((img) => img.getAttribute('src'));
const shownSrcs = () => slides().filter((img) => img.classList.contains('shown')).map((img) => img.getAttribute('src'));
const finishLoading = (img: HTMLImageElement) => act(() => { fireEvent.load(img); });
const failLoading = (img: HTMLImageElement) => act(() => { fireEvent.error(img); });
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent);
const stickies = () => [...document.querySelectorAll<HTMLElement>('.sticky')];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: nothing may read it
  nowMs = NOW;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Board slideshow', () => {
  it('shows the first photo at once', () => {
    renderBoard(stateWith());
    expect(srcs()).toEqual(['/api/display/photos/a']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
  });

  it('crossfades every 30 s', async () => {
    renderBoard(stateWith());

    await advance(SLIDE_MS - 1);
    expect(srcs()).toEqual(['/api/display/photos/a']);

    // At 30 s the next photo goes into the second image. It is not shown until it has loaded.
    await advance(1);
    expect(srcs()).toEqual(['/api/display/photos/a', '/api/display/photos/b']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);

    // Then the two swap, by opacity (the class the stylesheet fades).
    await finishLoading(slides()[1]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);

    // And 30 s on, the third goes into the image that has just faded out.
    await advance(SLIDE_MS);
    expect(srcs()).toEqual(['/api/display/photos/c', '/api/display/photos/b']);
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/c']);

    await advance(SLIDE_MS);
    await finishLoading(slides()[1]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
  });

  it('crossfades between two photos for good, though an image does not load again for the same address', async () => {
    renderBoard(stateWith({ photos: [a, b] }));
    await advance(SLIDE_MS);
    await finishLoading(slides()[1]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);

    // a is still in the first image, loaded: no load event will come, and none is needed.
    await advance(SLIDE_MS);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
    await advance(SLIDE_MS);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);
  });

  it('keeps one photo for good when there is only one', async () => {
    renderBoard(stateWith({ photos: [a] }));
    await advance(5 * SLIDE_MS);
    expect(srcs()).toEqual(['/api/display/photos/a']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
  });

  it('skips a photo that fails to load', async () => {
    renderBoard(stateWith());
    await advance(SLIDE_MS);
    await failLoading(slides()[1]!); // b is broken

    expect(srcs()).toEqual(['/api/display/photos/a', '/api/display/photos/c']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']); // a stays until c is there
    await finishLoading(slides()[1]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/c']);
  });

  it('shows no broken image when the photo on screen fails: it is taken off and the next one is tried', async () => {
    renderBoard(stateWith());
    await failLoading(slides()[0]!); // a, on screen from the start, is broken

    expect(shownSrcs()).toEqual([]);
    expect(srcs()).toEqual(['/api/display/photos/b']); // a is gone from its image, so nothing can show as broken
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);
  });

  it('carries on from the photo on screen when a new state brings the playlist in another order', async () => {
    const view = renderBoard(stateWith({ photos: [a, b, c] }));
    await advance(SLIDE_MS);
    await finishLoading(slides()[1]!); // b is showing

    // A midnight reshuffle: the same photos plus a new one, with b in a different place.
    const d = photo('d');
    view.setState(stateWith({ photos: [d, c, a, b] }));
    expect(shownSrcs()).toEqual(['/api/display/photos/b']); // not interrupted, not restarted at d

    await advance(SLIDE_MS);
    // After b in the new order comes d (round to the top), not c.
    expect(srcs()).toEqual(['/api/display/photos/d', '/api/display/photos/b']);
  });

  it('takes the photo on screen off at once when it is no longer in the playlist, and shows the next when it has loaded', async () => {
    const view = renderBoard(stateWith({ photos: [a, b, c] }));
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);

    view.setState(stateWith({ photos: [b, c] })); // a was hidden on the phone

    expect(srcs()).toEqual(['/api/display/photos/b']); // a is in no image, so it cannot show, not even for the time b takes
    expect(shownSrcs()).toEqual([]);
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);
  });

  it('shows nothing of the family photos, and no caption, the moment Filming mode replaces the playlist', async () => {
    const family = [photo('f1', { caption: 'From Mom · added yesterday' }), photo('f2', { caption: 'Sam · added today' })];
    const demo = [photo('d1'), photo('d2')];
    const view = renderBoard(stateWith({ photos: family }));
    await advance(SLIDE_MS);
    await finishLoading(slides()[1]!); // f2 is showing, f1 behind it
    expect(text('.board-caption')).toBe('Sam · added today');

    // Filming turns on: the next state has the demo photos, whose loads have not happened (or never will).
    view.setState(stateWith({ photos: demo }));
    expect(document.querySelector('.board-caption')).toBeNull();
    expect(srcs().some((src) => src!.includes('/f1') || src!.includes('/f2'))).toBe(false);
    expect(shownSrcs()).toEqual([]);

    // The demo photo that is loading shows when it has, and is not captioned.
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/d1']);
    expect(document.querySelector('.board-caption')).toBeNull();
  });

  it('keeps the family photos off the screen for good when the demo ones never load', async () => {
    const family = [photo('f1', { caption: 'From Mom' }), photo('f2')];
    const view = renderBoard(stateWith({ photos: family }));
    view.setState(stateWith({ photos: [photo('d1'), photo('d2')] }));
    await advance(5 * SLIDE_MS); // nothing loads
    expect(srcs().some((src) => /\/f[12]$/.test(src!))).toBe(false);
    expect(document.querySelector('.board-caption')).toBeNull();
    expect(shownSrcs()).toEqual([]);
  });

  it('draws no photo that the latest state does not list, even in the first pass, before the slideshow has caught up', async () => {
    // Preact runs an effect after the browser has painted, so the render for a new state is on screen
    // for a frame before the slideshow hears of it. Render by hand and look before any effect has run.
    const container = document.createElement('div');
    document.body.append(container);
    const draw = (s: DisplayState) =>
      preactRender(
        <DisplayContext.Provider value={{ state: s, clock, poller }}>
          <Board />
        </DisplayContext.Provider>,
        container,
      );
    try {
      draw(stateWith({ photos: [photo('f1', { caption: 'From Mom' })] }));
      await vi.advanceTimersByTimeAsync(1000); // the effects of the first render
      expect(container.querySelector('.board-caption')?.textContent).toBe('From Mom');

      draw(stateWith({ photos: [photo('d1')] })); // and no time for its effects
      expect(container.querySelector('.board-caption')).toBeNull();
      expect(container.querySelectorAll('img')).toHaveLength(0);
    } finally {
      preactRender(null, container);
      container.remove();
    }
  });
});

describe('Board photo area', () => {
  it('shows the current photo and its caption in the area on the left', () => {
    renderBoard(stateWith({ photos: [photo('a', { caption: 'From Mom · added yesterday' }), b] }));
    const area = document.querySelector('.board-photos')!;
    expect([...area.querySelectorAll('img.shown')].map((img) => img.getAttribute('src'))).toEqual(['/api/display/photos/a']);
    expect(area.querySelector('.board-caption')?.textContent).toBe('From Mom · added yesterday');
    expect(document.querySelector('.board-empty')).toBeNull();
  });

  it('is a plain board surface, with no image, when there are no photos', () => {
    renderBoard(stateWith({ photos: [], notes: [note('n1', 5)] }));
    expect(document.querySelector('.board-photos.board-empty')).not.toBeNull();
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(document.querySelector('.board-caption')).toBeNull();
    // The rest of the board is all there.
    expect(stickies()).toHaveLength(1);
    expect(text('.agenda-time')).toBe('7:42am');
  });

  it('goes back to the board surface when the last photo is hidden, and to photos when one comes', async () => {
    const view = renderBoard(stateWith({ photos: [a] }));
    view.setState(stateWith({ photos: [] }));
    expect(document.querySelector('.board-empty')).not.toBeNull();
    expect(slides()).toEqual([]);
    view.setState(stateWith({ photos: [b] }));
    expect(document.querySelector('.board-empty')).toBeNull();
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);
  });
});

describe('Board fit', () => {
  // The area is 860 x 800. A photo whose shape is within 35% of that fills it; any other is shown whole.
  const fitFor = (width: number, height: number) => {
    renderBoard(stateWith({ photos: [photo('p', { width, height })] }));
    const img = slides()[0]!;
    const fit = ['cover', 'contain'].filter((name) => img.classList.contains(name));
    cleanup();
    return fit;
  };

  it('fills the area with a photo near its shape: 4:3, 5:4, square', () => {
    expect(fitFor(1024, 768)).toEqual(['cover']);
    expect(fitFor(1000, 800)).toEqual(['cover']);
    expect(fitFor(800, 800)).toEqual(['cover']);
  });

  it('shows a wide photo whole, on a mat, rather than cut off its sides', () => {
    expect(fitFor(1280, 800)).toEqual(['contain']);
    expect(fitFor(1920, 1080)).toEqual(['contain']);
  });

  it('shows a tall photo whole too, rather than cut off its top and bottom (and faces with it)', () => {
    expect(fitFor(600, 800)).toEqual(['contain']);
    expect(fitFor(1080, 1920)).toEqual(['contain']);
  });

  it('draws the line at 35%', () => {
    expect(fitFor(1451, 1000)).toEqual(['cover']); // 1.451 is 1.075 x 1.35
    expect(fitFor(1460, 1000)).toEqual(['contain']);
  });

  it('decides for each photo as it comes', async () => {
    renderBoard(stateWith({ photos: [photo('tall', { width: 600, height: 800 }), photo('square', { width: 800, height: 800 })] }));
    await advance(SLIDE_MS);
    const [first, second] = slides();
    expect([first!.className, second!.className].map((name) => name.includes('contain'))).toEqual([true, false]);
  });

  it('does not crop a photo whose size it does not know', () => {
    expect(fitFor(0, 0)).toEqual(['contain']);
  });

  it('has no alt text, so a failed image cannot show a broken-image icon', () => {
    renderBoard(stateWith());
    expect(slides()[0]!.getAttribute('alt')).toBe('');
  });
});

describe('Board caption', () => {
  it('shows none when the photo has none, as in Filming mode', () => {
    renderBoard(stateWith({ photos: [photo('a', { caption: null })] }));
    expect(document.querySelector('.board-caption')).toBeNull();
  });

  it('changes with the photo, when the new one has loaded', async () => {
    renderBoard(stateWith({ photos: [photo('a', { caption: 'First' }), photo('b', { caption: 'Second' })] }));
    await advance(SLIDE_MS);
    expect(text('.board-caption')).toBe('First');
    await finishLoading(slides()[1]!);
    expect(text('.board-caption')).toBe('Second');
  });
});

describe('Board stickies', () => {
  it('shows none, and no count, when there are no notes', () => {
    renderBoard(stateWith());
    expect(stickies()).toEqual([]);
    expect(document.querySelector('.board-more')).toBeNull();
  });

  it('shows 3 notes, and no count, when there are 3', () => {
    renderBoard(stateWith({ notes: [note('n1', 10), note('n2', 20), note('n3', 30)] }));
    expect(stickies()).toHaveLength(3);
    expect(document.querySelector('.board-more')).toBeNull();
  });

  it('shows the newest 3 of 5, newest first, and "+2 more"', () => {
    const notes = [note('n3', 30), note('n1', 10), note('n5', 50), note('n2', 20), note('n4', 40)];
    renderBoard(stateWith({ notes }));
    expect(texts('.sticky .sticky-text')).toEqual(['Note n1', 'Note n2', 'Note n3']);
    expect(text('.board-more')).toBe('+2 more');
  });

  it('fills the slots with new notes before done ones', () => {
    const done = { doneAt: new Date(NOW - 5 * 60_000).toISOString(), doneBy: 'alex' };
    const notes = [note('d1', 10, done), note('d2', 20, done), note('d3', 30, done), note('n1', 40)];
    renderBoard(stateWith({ notes }));
    expect(texts('.sticky .sticky-text')).toEqual(['Note n1', 'Note d1', 'Note d2']);
    expect(text('.board-more')).toBe('+1 more');
  });

  it('shows a done note as done, with no check box to tap', () => {
    renderBoard(stateWith({ notes: [note('n1', 10, { doneAt: new Date(NOW - 5 * 60_000).toISOString(), doneBy: 'alex' })] }));
    expect(stickies().map((sticky) => sticky.classList.contains('sticky-done'))).toEqual([true]);
    expect(document.querySelector('.sticky-check')).toBeNull();
  });

  it('places them on the photo area as board-sized paper that cannot be dismissed from here', () => {
    renderBoard(stateWith({ notes: [note('n1', 10), note('n2', 20)] }));
    const area = document.querySelector('.board-photos')!;
    expect(stickies().every((sticky) => area.contains(sticky) && sticky.classList.contains('sticky-board'))).toBe(true);
    expect(document.querySelector('.sticky-check')).toBeNull();
    expect(document.querySelectorAll('button')).toHaveLength(0);
  });

  it('plays the stick animation for a note that arrives, and not for those there from the start', () => {
    const view = renderBoard(stateWith({ notes: [note('n1', 10)] }));
    expect(stickies().map((sticky) => sticky.classList.contains('sticky-arrived'))).toEqual([false]);

    view.setState(stateWith({ notes: [note('n2', 0), note('n1', 10)] }));
    expect(texts('.sticky .sticky-text')).toEqual(['Note n2', 'Note n1']);
    expect(stickies().map((sticky) => sticky.classList.contains('sticky-arrived'))).toEqual([true, false]);
  });

  it('does not animate a note that comes into view when a newer one is dismissed: it was on the fridge already', () => {
    const four = [note('n1', 10), note('n2', 20), note('n3', 30), note('n4', 40)];
    const view = renderBoard(stateWith({ notes: four }));
    view.setState(stateWith({ notes: four.slice(1) }));
    expect(texts('.sticky .sticky-text')).toEqual(['Note n2', 'Note n3', 'Note n4']);
    expect(stickies().some((sticky) => sticky.classList.contains('sticky-arrived'))).toBe(false);
  });

  it('shows the byline, and none in Filming mode, where the notes have no author', () => {
    renderBoard(stateWith({ notes: [note('n1', 10)] }));
    expect(texts('.sticky .byline')).toEqual(['Sam · 7:32am']);
    cleanup();

    renderBoard(stateWith({ notes: [note('d1', 10, { author: '' }), note('d2', 20, { author: '' })] }));
    expect(stickies()).toHaveLength(2);
    expect(document.querySelector('.byline')).toBeNull();
  });
});

describe('Board agenda column', () => {
  const events = () => [
    today(6, { title: 'Pilates', people: ['p2'] }), // over
    today(15, { title: 'Dentist', people: ['p2'] }),
    today(9, { title: 'Car in for service', people: ['p1'] }),
    today(0, { title: 'Book fair', allDay: true, start: '2026-10-22', end: '2026-10-23' }),
    tomorrow(8, { title: 'Market', people: ['p1', 'p2'] }),
  ];
  const lines = (day: number) => texts(`.agenda-day:nth-of-type(${day}) li`);

  it('shows the time on the server clock, and the date', () => {
    renderBoard(stateWith());
    expect(text('.agenda-time')).toBe('7:42am');
    expect(text('.agenda-date')).toBe('Thursday, October 22');
  });

  it('shows the temperature and the rain note, or what it is like', () => {
    renderBoard(stateWith({ weather: weather() }));
    expect(text('.agenda-weather')).toBe('58° · Rain after 3pm');
    cleanup();
    renderBoard(stateWith({ weather: weather({ precipNote: null, label: 'Partly cloudy' }) }));
    expect(text('.agenda-weather')).toBe('58° · Partly cloudy');
  });

  it('leaves out weather that is too old to be believed, or missing', () => {
    renderBoard(stateWith({ weather: weather({ fetchedAt: new Date(NOW - 4 * 3_600_000).toISOString() }) }));
    expect(document.querySelector('.agenda-weather')).toBeNull();
    cleanup();
    renderBoard(stateWith({ weather: null }));
    expect(document.querySelector('.agenda-weather')).toBeNull();
  });

  it('shows the rest of today and then tomorrow, all-day first, under their headings', () => {
    renderBoard(stateWith({ events: events() }));
    expect(texts('.agenda h3')).toEqual(['Today', 'Tomorrow']);
    expect(lines(1)).toEqual(['All day Book fair', '9:00am Car in for service', '3:00pm Dentist']);
    expect(lines(2)).toEqual(['8:00am Market']);
    expect(document.querySelector('.agenda-more')).toBeNull();
  });

  it('marks each event with the color of its first person', () => {
    renderBoard(stateWith({ events: events() }));
    const dots = [...document.querySelectorAll<HTMLElement>('.agenda li i')];
    expect(dots.map((dot) => dot.style.background)).toEqual(['', 'rgb(79, 179, 169)', 'rgb(240, 138, 108)', 'rgb(79, 179, 169)']);
  });

  it('says Busy for an event whose title the server hid', () => {
    renderBoard(stateWith({ events: [today(9, { title: null, busy: true, people: ['p1'] })] }));
    expect(lines(1)).toEqual(['9:00am Busy']);
  });

  it('says until when for an event that began yesterday', () => {
    const night = today(0, { title: 'Night shift', start: '2026-10-22T05:00:00Z', end: '2026-10-22T15:30:00Z' }); // 22:00 to 08:30
    renderBoard(stateWith({ events: [night] }));
    expect(lines(1)).toEqual(['until 8:30am Night shift']);
  });

  it('says so when a day has nothing (more) on it', () => {
    renderBoard(stateWith({ events: [today(6, { title: 'Pilates' })] })); // over
    expect(lines(1)).toEqual([]);
    expect(text('.agenda-day:nth-of-type(1) .agenda-none')).toBe('Nothing more today');
    expect(text('.agenda-day:nth-of-type(2) .agenda-none')).toBe('Nothing planned');
  });

  it('ends with "+N more" when the two days do not fit', () => {
    const many = Array.from({ length: AGENDA_LINES + 3 }, (_, i) => today(8 + (i % 12), { title: `Thing ${i}` }));
    renderBoard(stateWith({ events: [...many, tomorrow(9)] }));
    expect(document.querySelectorAll('.agenda li')).toHaveLength(AGENDA_LINES);
    expect(text('.agenda-more')).toBe('+4 more');
    // Tomorrow has no room left, which is not the same as nothing planned.
    expect(lines(2)).toEqual([]);
    expect(document.querySelector('.agenda-day:nth-of-type(2) .agenda-none')).toBeNull();
    // ...and it gets no heading of its own, so "+N more" is not read as tomorrow's.
    expect([...document.querySelectorAll('.agenda-day h3')].map((h) => h.textContent)).toEqual(['Today']);
  });

  it('moves on as the clock does: an event that has ended drops off', async () => {
    renderBoard(stateWith({ events: events() }));
    await advance(90 * 60_000); // 09:12: the car is still at the garage
    expect(lines(1)).toEqual(['All day Book fair', '9:00am Car in for service', '3:00pm Dentist']);
    await advance(60 * 60_000); // 10:12: it is back
    expect(lines(1)).toEqual(['All day Book fair', '3:00pm Dentist']);
    expect(text('.agenda-time')).toBe('10:12am');
  });
});
