// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/preact';
import { useEffect } from 'preact/hooks';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AgendaEvent } from '@shared/types';
import { App } from '../../web/display/App';
import { useDisplay } from '../../web/display/context';
import css from '../../web/display/styles.css?raw';
import { scheduleDailyReload } from '../../web/display/dailyReload';
import { clearState, loadState, saveState } from '../../web/display/stateCache';
import { prunePhotos, registerServiceWorker } from '../../web/display/swClient';
import { createServerClock } from '../../web/display/serverClock';
import { makeState, stateResponse } from './display-fixtures';

const CACHE_KEY = 'hb:lastState';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const event = (id: string): AgendaEvent => ({
  id, title: `Event ${id}`, start: '2026-10-22T16:00:00Z', end: '2026-10-22T17:00:00Z', allDay: false,
  location: null, people: [], busy: false, pending: false,
});

interface Call { method: string; url: string; body: unknown }

/** What the page's own URL answers: the reload probe asks for it (see reload.ts). */
let pageStatus = 200;

/** Routes the display's requests; `state` is called for each state poll. */
function fakeApi(state: (n: number, call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let polls = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call: Call = { method: init.method ?? 'GET', url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (url === '/api/display/state') return state(polls++, call);
    if (url === '/api/display/heartbeat') return new Response(null, { status: 204 });
    if (url === '/display/') return pageStatus === 200 ? new Response('<html></html>', { status: 200 }) : new Response('down', { status: pageStatus });
    if (url === '/api/pair/start') return json({ pairId: 'p1', code: 'K7M2QX', expiresAt: '2026-10-22T14:10:00.000Z' });
    if (url.startsWith('/api/pair/status')) return json({ status: 'pending' });
    return json({ error: 'no fake' }, 404);
  });
  return { calls, count: (url: string) => calls.filter((c) => c.url === url).length };
}

let reload: Mock<() => void>;
let postMessage: Mock<(message: unknown) => void>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-22T14:00:00Z'));
  localStorage.clear();
  pageStatus = 200;
  reload = vi.fn<() => void>();
  postMessage = vi.fn<(message: unknown) => void>();
  vi.stubGlobal('location', {
    reload, href: 'http://localhost:3000/display/', origin: 'http://localhost:3000', pathname: '/display/', search: '',
  });
  Object.defineProperty(navigator, 'serviceWorker', { value: { controller: { postMessage } }, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

/** Stands in for Home in the tests of the shell: it shows that the state arrives. */
function Probe() {
  const { state } = useDisplay();
  return <p>{state.events.length} events loaded</p>;
}

describe('App', () => {
  it('shows the last state at once, before the first poll answers', () => {
    saveState(makeState({ events: [] }));
    fakeApi(() => new Promise<Response>(() => {}));

    render(<App Home={Probe} />);

    expect(screen.getByText(/0 events/)).toBeTruthy();
    expect(screen.queryByText(/Connecting/)).toBeNull();
  });

  it('says it is connecting when there is nothing cached, then shows the first state', async () => {
    fakeApi(() => stateResponse(makeState({ version: '9.9.9' })));

    render(<App Home={Probe} />);
    expect(screen.getByText(/Connecting/)).toBeTruthy();
    await flush();

    expect(screen.queryByText(/Connecting/)).toBeNull();
    expect(screen.getByText(/0 events/)).toBeTruthy();
    expect(loadState()?.version).toBe('9.9.9'); // kept for the next boot
  });

  it('shows the Home view for a paired frame', async () => {
    fakeApi(() => stateResponse(makeState()));

    render(<App />);
    await flush();

    expect(document.querySelector('.home .clock')).not.toBeNull();
    expect(screen.getAllByText('Nothing planned')).toHaveLength(3);
  });

  it('says it cannot reach Homeboard while there is nothing to show and the network is down', async () => {
    fakeApi(() => Promise.reject(new TypeError('Failed to fetch')));

    render(<App />);
    await flush();

    expect(screen.getByText(/Can.t reach Homeboard/)).toBeTruthy();
  });

  it('keeps showing the last state when the network goes away', async () => {
    saveState(makeState());
    fakeApi(() => Promise.reject(new TypeError('Failed to fetch')));

    render(<App Home={Probe} />);
    await flush(4 * 60_000); // four failed polls (0, 30, 90 and 210 s), and short of the 5 min to the board

    expect(screen.getByText(/0 events/)).toBeTruthy();
  });

  it('shows a newer state when a poll brings one', async () => {
    fakeApi((n) => stateResponse(makeState({ events: n === 0 ? [event('a')] : [event('a'), event('b')] }), `"v${n}"`));

    render(<App Home={Probe} />);
    await flush();
    expect(screen.getByText(/1 events/)).toBeTruthy();

    await flush(30_000);
    expect(screen.getByText(/2 events/)).toBeTruthy();
    expect(loadState()?.events).toHaveLength(2);
  });

  it('sends the heartbeat with the app version the state carries', async () => {
    const api = fakeApi(() => stateResponse(makeState({ version: '1.2.3' })));

    render(<App />);
    await flush();

    const beat = api.calls.find((c) => c.url === '/api/display/heartbeat');
    expect(beat?.method).toBe('POST');
    expect(beat?.body).toEqual({ appVersion: '1.2.3', kiosk: null });
  });

  it('tells the service worker which photos to keep after each state', async () => {
    const photos = [
      { id: 'a', url: '/api/display/photos/a', caption: null, width: 1280, height: 800 },
      { id: 'b', url: '/api/display/photos/b', caption: null, width: 600, height: 800 },
    ];
    fakeApi(() => stateResponse(makeState({ photos })));

    render(<App />);
    await flush();

    expect(postMessage).toHaveBeenCalledWith({ type: 'keep-photos', urls: ['/api/display/photos/a', '/api/display/photos/b'] });
  });

  it('shows the pairing screen on a 401, and forgets the state and the photos', async () => {
    saveState(makeState());
    const api = fakeApi(() => json({ error: 'unpaired' }, 401));

    render(<App />);
    await flush(); // the 401
    await flush(); // the pairing screen asking for its code

    expect(screen.getByText('K7M2QX')).toBeTruthy();
    expect(loadState()).toBeNull();
    expect(postMessage).toHaveBeenCalledWith({ type: 'keep-photos', urls: [] });
    // Nothing else goes to the Worker as the paired frame: no polls, no heartbeats.
    await flush(5 * 60_000);
    expect(api.count('/api/display/state')).toBe(1);
    expect(api.count('/api/display/heartbeat')).toBe(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it('polls at once when the network comes back', async () => {
    const api = fakeApi((n) => (n === 0 ? stateResponse(makeState()) : new Response(null, { status: 304 })));
    render(<App />);
    await flush();
    expect(api.count('/api/display/state')).toBe(1);

    await act(async () => { window.dispatchEvent(new Event('online')); });
    await flush();

    expect(api.count('/api/display/state')).toBe(2);
  });

  it('reloads at 03:00 by the server clock, though the device says 2021', async () => {
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));
    // 02:59:30 in Los Angeles: PDT is UTC-7 until 2026-11-01.
    fakeApi((n) => (n === 0 ? stateResponse(makeState({ serverTime: '2026-10-22T09:59:30.000Z' })) : new Response(null, { status: 304 })));

    render(<App />);
    await flush(20_000);
    expect(reload).not.toHaveBeenCalled();
    await flush(40_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await flush(60 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('App and its view', () => {
  it('keeps the view mounted across new states, so what it holds (an open sheet, a filter) survives a poll', async () => {
    let mounts = 0;
    function Counting() {
      useEffect(() => { mounts += 1; }, []);
      const { state } = useDisplay();
      return <p>events: {state.events.length}</p>;
    }
    fakeApi((n) => stateResponse(makeState({ events: n === 0 ? [] : [event('a')] }), `"v${n}"`));

    render(<App Home={Counting} />);
    await flush();
    expect(screen.getByText('events: 0')).toBeTruthy();
    await flush(30_000);

    expect(screen.getByText('events: 1')).toBeTruthy();
    expect(mounts).toBe(1);
  });
});

describe('App when a view throws', () => {
  // The view throws for any state whose version starts with "bad": a stand-in for a bug that one
  // household's data (an odd title, a missing field) sets off.
  function Fragile() {
    const { state } = useDisplay();
    if (state.version.startsWith('bad')) throw new Error('boom');
    return <p>fine: {state.version}</p>;
  }
  const bad = (n = 1) => makeState({ version: `bad${n}` });
  it('keeps the shell running, forgets the state that did it, and shows a calm message', async () => {
    const api = fakeApi((n) => (n === 0 ? stateResponse(bad(), '"v0"') : new Response(null, { status: 304 })));

    render(<App Home={Fragile} />);
    await flush();

    expect(screen.getByText(/Something went wrong/)).toBeTruthy();
    expect(loadState()).toBeNull(); // not kept for the next boot

    // The poller, the heartbeat and the daily reload are all still alive behind the message.
    await flush(2 * 60_000);
    expect(api.count('/api/display/state')).toBeGreaterThan(3);
    expect(api.count('/api/display/heartbeat')).toBeGreaterThan(1);
  });

  it('does not throw out of render() when the state in the cache is the one that does it', async () => {
    saveState(bad());
    const api = fakeApi(() => new Promise<Response>(() => {}));

    expect(() => render(<App Home={Fragile} />)).not.toThrow();
    await flush();

    expect(screen.getByText(/Something went wrong/)).toBeTruthy();
    expect(loadState()).toBeNull();
    expect(api.count('/api/display/state')).toBe(1); // the poller started all the same
  });

  it('reloads half a minute later, to pick up a fixed build, if the page can be loaded', async () => {
    fakeApi((n) => (n === 0 ? stateResponse(bad(), '"v0"') : new Response(null, { status: 304 })));

    render(<App Home={Fragile} />);
    await flush(); // the poll answers and the view crashes, at t = 0
    await flush(29_999);
    expect(reload).not.toHaveBeenCalled();
    await flush(1);
    await flush(); // the probe's fetch settles

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload while the page cannot be loaded', async () => {
    pageStatus = 502;
    fakeApi((n) => (n === 0 ? stateResponse(bad(), '"v0"') : new Response(null, { status: 304 })));

    render(<App Home={Fragile} />);
    await flush(5 * 60_000);

    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(/Something went wrong/)).toBeTruthy();
  });

  it('tries a newer state, and a good one replaces the message', async () => {
    fakeApi((n) => (n === 0 ? stateResponse(bad(), '"v0"') : stateResponse(makeState({ version: 'good' }), '"v1"')));

    render(<App Home={Fragile} />);
    await flush();
    expect(screen.getByText(/Something went wrong/)).toBeTruthy();

    await flush(30_000); // the next poll
    expect(screen.getByText(/fine: good/)).toBeTruthy();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(loadState()?.version).toBe('good');
  });

  it('reloads at most once in ten minutes, however often a new state crashes it', async () => {
    // Every poll brings a new state that crashes, stamped with the server's (here the fake) time.
    fakeApi((n) => stateResponse({ ...bad(n + 1), serverTime: new Date().toISOString() }, `"v${n}"`));

    render(<App Home={Fragile} />);
    await flush();
    await flush(9 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await flush(2 * 60_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

describe('stateCache', () => {
  it('keeps and returns the last state', () => {
    const state = makeState({ version: '4.5.6' });
    saveState(state);
    expect(loadState()).toEqual(state);
    clearState();
    expect(loadState()).toBeNull();
  });

  it('ignores a cache that is not JSON or not a state', () => {
    localStorage.setItem(CACHE_KEY, '{oops');
    expect(loadState()).toBeNull();
    localStorage.setItem(CACHE_KEY, JSON.stringify({ serverTime: 5 }));
    expect(loadState()).toBeNull();
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...makeState(), events: 'none' }));
    expect(loadState()).toBeNull();
  });

  it('reads notes cached before notes could be done as not done', () => {
    const old = { id: 'n1', text: 'Dinner is in the oven', author: 'Sam', createdAt: '2026-10-22T13:48:00Z' };
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...makeState(), notes: [old] }));
    expect(loadState()?.notes).toEqual([{ ...old, doneAt: null, doneBy: null }]);
  });

  it('copes with storage that throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });

    expect(loadState()).toBeNull();
    expect(() => saveState(makeState())).not.toThrow();
    expect(() => clearState()).not.toThrow();
    vi.restoreAllMocks();
  });
});

describe('scheduleDailyReload', () => {
  const LA = 'America/Los_Angeles';
  const start = (
    clock: { now(): number } = { now: () => Date.now() },
    tz: string | null = LA,
    canReload: () => Promise<boolean> = async () => true,
  ) => scheduleDailyReload({ clock, timezone: () => tz, reload, canReload });

  it('reloads once when the local clock reaches 03:00, and not again that day', async () => {
    vi.setSystemTime(new Date('2026-10-22T09:55:00Z')); // 02:55 PDT
    const stop = start();

    await flush(4 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    await flush(2 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await flush(30 * 60_000); // 03:31 on: well past the window
    expect(reload).toHaveBeenCalledTimes(1);
    stop();
  });

  it('reloads again the next night', async () => {
    vi.setSystemTime(new Date('2026-10-22T09:59:00Z'));
    start();
    await flush(2 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await flush(24 * 60 * 60_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does not reload in a loop when the page boots inside the 03:00 window', async () => {
    vi.setSystemTime(new Date('2026-10-22T10:02:00Z')); // 03:02 PDT, as a page that has just reloaded sees it
    start();
    await flush(60_000);
    expect(reload).toHaveBeenCalledTimes(1);

    // The reloaded page boots: same storage, a new scheduler.
    start();
    await flush(5 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('never reloads at other hours of the local day', async () => {
    vi.setSystemTime(new Date('2026-10-22T11:00:00Z')); // 04:00 PDT
    start();
    await flush(22 * 60 * 60_000 + 50 * 60_000); // up to 02:50 the next day
    expect(reload).not.toHaveBeenCalled();
  });

  it('reads the hour off the server clock, not the device clock', async () => {
    vi.setSystemTime(new Date('2021-01-01T12:00:00Z'));
    const clock = createServerClock();
    clock.update('2026-10-22T10:00:00Z', Date.now()); // the server says 03:00 PDT
    start(clock);

    await flush(30_000);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits while the timezone is unknown', async () => {
    vi.setSystemTime(new Date('2026-10-22T10:00:00Z'));
    start(undefined, null);
    await flush(5 * 60_000);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload if the date stamp cannot be kept, since it could then reload for the whole window', async () => {
    vi.setSystemTime(new Date('2026-10-22T10:00:00Z'));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    start();
    await flush(5 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('does not reload while the page cannot be loaded, and goes on trying through the window without using up the night', async () => {
    vi.setSystemTime(new Date('2026-10-22T10:00:00Z'));
    let loads = false;
    const canReload = vi.fn(async () => loads);
    start(undefined, LA, canReload);

    await flush(3 * 60_000);
    expect(canReload.mock.calls.length).toBeGreaterThan(3);
    expect(reload).not.toHaveBeenCalled();

    loads = true; // the Wi-Fi is back before 03:10
    await flush(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('asks whether the page loads once at a time', async () => {
    vi.setSystemTime(new Date('2026-10-22T10:00:00Z'));
    let answer!: (ok: boolean) => void;
    const canReload = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    start(undefined, LA, canReload);

    await flush(2 * 60_000);
    expect(canReload).toHaveBeenCalledTimes(1);
    answer(true);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stops when told to', async () => {
    vi.setSystemTime(new Date('2026-10-22T09:59:00Z'));
    start()();
    await flush(5 * 60_000);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('swClient', () => {
  it('asks the worker to keep only the given photos', () => {
    prunePhotos(['/api/display/photos/a']);
    expect(postMessage).toHaveBeenCalledWith({ type: 'keep-photos', urls: ['/api/display/photos/a'] });
  });

  it('does nothing where there is no worker, or none in control yet', () => {
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: null }, configurable: true });
    expect(() => prunePhotos([])).not.toThrow();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    expect(() => prunePhotos([])).not.toThrow();
  });

  it('registers /display/sw.js with the /display/ scope, and survives a failed registration', async () => {
    const register = vi.fn(() => Promise.reject(new Error('blocked')));
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { controller: {}, register, addEventListener: vi.fn() }, configurable: true,
    });

    registerServiceWorker({ enabled: true });
    window.dispatchEvent(new Event('load'));
    await flush();

    expect(register).toHaveBeenCalledWith('/display/sw.js', { scope: '/display/' });
  });

  it('after the first install, fetches the page and its files once so the worker has them cached', async () => {
    const listeners: Record<string, () => void> = {};
    const register = vi.fn(async () => ({}));
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { controller: null, register, addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; } },
      configurable: true,
    });
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { name: 'http://localhost:3000/assets/display-1.js' },
      { name: 'http://localhost:3000/assets/figtree-latin-400-normal-1.woff2' },
      { name: 'http://localhost:3000/api/display/state' },
      { name: 'https://cdn.example.net/x.js' },
    ] as PerformanceEntry[]);
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => { fetched.push(url); return new Response('x'); });

    registerServiceWorker({ enabled: true });
    window.dispatchEvent(new Event('load'));
    await flush();
    expect(fetched).toEqual([]); // not before the worker is in control

    listeners.controllerchange!();
    await flush();

    expect(fetched.sort()).toEqual(['/assets/display-1.js', '/assets/figtree-latin-400-normal-1.woff2', '/display/']);
    vi.restoreAllMocks();
  });

  it('registers nothing unless enabled (the dev server has no worker file)', async () => {
    const register = vi.fn(async () => ({}));
    Object.defineProperty(navigator, 'serviceWorker', { value: { register }, configurable: true });

    registerServiceWorker();
    window.dispatchEvent(new Event('load'));
    await flush();

    expect(register).not.toHaveBeenCalled();
  });
});

describe('display CSS', () => {
  it('stays inside what the frame WebView takes', () => {
    expect(css).not.toMatch(/oklch\(/);
    expect(css).not.toMatch(/color-mix\(/);
    expect(css).not.toMatch(/:has\(/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{8}\b/);
    expect(css).not.toMatch(/^\s*&/m); // nesting
  });
});
