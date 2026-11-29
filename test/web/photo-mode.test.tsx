// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { render as preactRender } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, DisplayState, PhotoRef, Person, Weather } from '@shared/types';
import { DisplayContext } from '../../web/display/context';
import { PhotoMode } from '../../web/display/views/PhotoMode';
import { makeState } from './display-fixtures';

// Thursday 2026-10-22, 07:42 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:42:00Z');
const SLIDE_MS = 30_000;

const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const sam: Person = { id: 'p2', name: 'Sam', initial: 'S', color: '#f08a6c', sort: 1 };

const photo = (id: string, extra: Partial<PhotoRef> = {}): PhotoRef => ({
  id, url: `/api/display/photos/${id}`, caption: null, width: 1280, height: 800, ...extra,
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
const weather = (extra: Partial<Weather> = {}): Weather => ({
  tempF: 58, code: 61, label: 'Rain', icon: 'rain', highF: 61, lowF: 49, precipNote: 'Rain after 3pm',
  fetchedAt: new Date(NOW - 10 * 60_000).toISOString(), ...extra,
});

const stateWith = (overrides: Partial<DisplayState> = {}): DisplayState =>
  makeState({ people: [alex, sam], photos: [a, b, c], ...overrides });

function renderPhotoMode(state: DisplayState) {
  const tree = (s: DisplayState) => (
    <DisplayContext.Provider value={{ state: s, clock, poller }}>
      <PhotoMode />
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

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // the frame's own clock, wrong: nothing may read it
  nowMs = NOW;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PhotoMode slideshow', () => {
  it('shows the first photo at once', () => {
    renderPhotoMode(stateWith());
    expect(srcs()).toEqual(['/api/display/photos/a']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
  });

  it('crossfades every 30 s', async () => {
    renderPhotoMode(stateWith());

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
    renderPhotoMode(stateWith({ photos: [a, b] }));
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
    renderPhotoMode(stateWith({ photos: [a] }));
    await advance(5 * SLIDE_MS);
    expect(srcs()).toEqual(['/api/display/photos/a']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']);
  });

  it('skips a photo that fails to load', async () => {
    renderPhotoMode(stateWith());
    await advance(SLIDE_MS);
    await failLoading(slides()[1]!); // b is broken

    expect(srcs()).toEqual(['/api/display/photos/a', '/api/display/photos/c']);
    expect(shownSrcs()).toEqual(['/api/display/photos/a']); // a stays until c is there
    await finishLoading(slides()[1]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/c']);
  });

  it('shows no broken image when the photo on screen fails: it is taken off and the next one is tried', async () => {
    renderPhotoMode(stateWith());
    await failLoading(slides()[0]!); // a, on screen from the start, is broken

    expect(shownSrcs()).toEqual([]);
    expect(srcs()).toEqual(['/api/display/photos/b']); // a is gone from its image, so nothing can show as broken
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/b']);
  });

  it('carries on from the photo on screen when a new state brings the playlist in another order', async () => {
    const view = renderPhotoMode(stateWith({ photos: [a, b, c] }));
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
    const view = renderPhotoMode(stateWith({ photos: [a, b, c] }));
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
    const view = renderPhotoMode(stateWith({ photos: family }));
    await advance(SLIDE_MS);
    await finishLoading(slides()[1]!); // f2 is showing, f1 behind it
    expect(text('.photo-credit')).toBe('Sam · added today');

    // Filming turns on: the next state has the demo photos, whose loads have not happened (or never will).
    view.setState(stateWith({ photos: demo }));
    expect(document.querySelector('.photo-credit')).toBeNull();
    expect(srcs().some((src) => src!.includes('/f1') || src!.includes('/f2'))).toBe(false);
    expect(shownSrcs()).toEqual([]);

    // The demo photo that is loading shows when it has, and is not captioned.
    await finishLoading(slides()[0]!);
    expect(shownSrcs()).toEqual(['/api/display/photos/d1']);
    expect(document.querySelector('.photo-credit')).toBeNull();
  });

  it('keeps the family photos off the screen for good when the demo ones never load', async () => {
    const family = [photo('f1', { caption: 'From Mom' }), photo('f2')];
    const view = renderPhotoMode(stateWith({ photos: family }));
    view.setState(stateWith({ photos: [photo('d1'), photo('d2')] }));
    await advance(5 * SLIDE_MS); // nothing loads
    expect(srcs().some((src) => /\/f[12]$/.test(src!))).toBe(false);
    expect(document.querySelector('.photo-credit')).toBeNull();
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
          <PhotoMode />
        </DisplayContext.Provider>,
        container,
      );
    try {
      draw(stateWith({ photos: [photo('f1', { caption: 'From Mom' })] }));
      await vi.advanceTimersByTimeAsync(1000); // the effects of the first render
      expect(container.querySelector('.photo-credit')?.textContent).toBe('From Mom');

      draw(stateWith({ photos: [photo('d1')] })); // and no time for its effects
      expect(container.querySelector('.photo-credit')).toBeNull();
      expect(container.querySelectorAll('img')).toHaveLength(0);
    } finally {
      preactRender(null, container);
      container.remove();
    }
  });

  it('shows the strip over black, and does not fail, when there are no photos', () => {
    renderPhotoMode(stateWith({ photos: [] }));
    expect(slides()).toEqual([]);
    expect(text('.photo-time')).toBe('7:42');
  });
});

describe('PhotoMode fit', () => {
  it('landscape photos cover the screen', () => {
    renderPhotoMode(stateWith({ photos: [photo('wide', { width: 1280, height: 800 })] }));
    expect(slides()[0]!.classList.contains('cover')).toBe(true);
    expect(slides()[0]!.classList.contains('contain')).toBe(false);
  });

  it('portrait uses contain', () => {
    renderPhotoMode(stateWith({ photos: [photo('tall', { width: 600, height: 800 })] }));
    expect(slides()[0]!.classList.contains('contain')).toBe(true);
    expect(slides()[0]!.classList.contains('cover')).toBe(false);
  });

  it('decides for each photo as it comes', async () => {
    renderPhotoMode(stateWith({ photos: [photo('tall', { width: 600, height: 800 }), photo('wide')] }));
    await advance(SLIDE_MS);
    const [first, second] = slides();
    expect([first!.className, second!.className].map((c) => c.includes('contain'))).toEqual([true, false]);
  });

  it('does not crop a photo whose size it does not know', () => {
    renderPhotoMode(stateWith({ photos: [photo('odd', { width: 0, height: 0 })] }));
    expect(slides()[0]!.classList.contains('contain')).toBe(true);
  });

  it('has no alt text, so a failed image cannot show a broken-image icon', () => {
    renderPhotoMode(stateWith());
    expect(slides()[0]!.getAttribute('alt')).toBe('');
  });
});

describe('PhotoMode caption', () => {
  it('shows the caption at the top right', () => {
    renderPhotoMode(stateWith({ photos: [photo('a', { caption: 'From Mom · added yesterday' })] }));
    expect(text('.photo-credit')).toBe('From Mom · added yesterday');
  });

  it('shows none when the photo has none, as in Filming mode', () => {
    renderPhotoMode(stateWith({ photos: [photo('a', { caption: null })] }));
    expect(document.querySelector('.photo-credit')).toBeNull();
  });

  it('changes with the photo, when the new one has loaded', async () => {
    renderPhotoMode(stateWith({ photos: [photo('a', { caption: 'First' }), photo('b', { caption: 'Second' })] }));
    await advance(SLIDE_MS);
    expect(text('.photo-credit')).toBe('First');
    await finishLoading(slides()[1]!);
    expect(text('.photo-credit')).toBe('Second');
  });
});

describe('PhotoMode strip', () => {
  const events = () => [
    today(6, { title: 'Pilates', people: ['p2'] }), // over
    today(15, { title: 'Dentist', people: ['p2'] }),
    today(9, { title: 'Car in for service', people: ['p1'] }),
    today(17, { title: 'Dinner' }),
  ];

  it('shows the time on the server clock', () => {
    renderPhotoMode(stateWith());
    expect(text('.photo-time')).toBe('7:42');
  });

  it('strip shows next two events', () => {
    renderPhotoMode(stateWith({ events: events() }));

    const next = document.querySelector('.photo-next')!;
    expect([...next.children].map((item) => item.textContent)).toEqual(['9:00am Car in for service', '3:00pm Dentist']);
    expect(next.textContent).not.toContain('Pilates');
    expect(next.textContent).not.toContain('Dinner');
  });

  it('marks each with the color of its person', () => {
    renderPhotoMode(stateWith({ events: events() }));
    const dots = [...document.querySelectorAll<HTMLElement>('.photo-next i')];
    expect(dots.map((dot) => dot.style.background)).toEqual(['rgb(79, 179, 169)', 'rgb(240, 138, 108)']);
  });

  it('says Busy for an event whose title the server hid', () => {
    renderPhotoMode(stateWith({ events: [today(9, { title: null, busy: true, people: ['p1'] })] }));
    expect(text('.photo-next')).toBe('9:00am Busy');
  });

  it('names tomorrow when the next event is not today', () => {
    const market = today(0, { title: 'Market', start: '2026-10-23T15:00:00Z', end: '2026-10-23T16:00:00Z' });
    renderPhotoMode(stateWith({ events: [today(6), today(9, { title: 'Car' }), market] }));
    expect([...document.querySelector('.photo-next')!.children].map((i) => i.textContent)).toEqual([
      '9:00am Car', 'Tomorrow 8:00am Market',
    ]);
  });

  it('moves on as the clock does: an event that has begun is no longer next', async () => {
    renderPhotoMode(stateWith({ events: events() }));
    await advance(90 * 60_000); // 09:12: the car is at the garage, so the dinner takes its place
    expect([...document.querySelector('.photo-next')!.children].map((i) => i.textContent)).toEqual(['3:00pm Dentist', '5:00pm Dinner']);
    expect(text('.photo-time')).toBe('9:12');
  });

  it('shows the temperature and the rain note, or what it is like', () => {
    renderPhotoMode(stateWith({ weather: weather() }));
    expect(text('.photo-weather')).toBe('58° · Rain after 3pm');
    cleanup();
    renderPhotoMode(stateWith({ weather: weather({ precipNote: null, label: 'Partly cloudy' }) }));
    expect(text('.photo-weather')).toBe('58° · Partly cloudy');
  });

  it('leaves out weather that is too old to be believed, or missing', () => {
    renderPhotoMode(stateWith({ weather: weather({ fetchedAt: new Date(NOW - 4 * 3_600_000).toISOString() }) }));
    expect(document.querySelector('.photo-weather')).toBeNull();
    cleanup();
    renderPhotoMode(stateWith({ weather: null }));
    expect(document.querySelector('.photo-weather')).toBeNull();
  });
});
