import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPoller } from '../../web/display/poller';
import { makeState, stateResponse } from './display-fixtures';

const URL_ = '/api/display/state';
const notModified = (headers: Record<string, string> = {}) => new Response(null, { status: 304, headers });
const unpaired = () =>
  new Response(JSON.stringify({ error: 'unpaired' }), { status: 401, headers: { 'content-type': 'application/json' } });

/** A poller wired to mocks; `replies` is what each successive fetch does (the last one repeats). */
function setup(replies: (() => Response | Promise<Response>)[], extra: Record<string, unknown> = {}) {
  let i = 0;
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => replies[Math.min(i++, replies.length - 1)]!());
  // `canReload` is the probe that the page can be loaded again; most tests have it say yes.
  const hooks = { onState: vi.fn(), onUnpaired: vi.fn(), onError: vi.fn(), reload: vi.fn(), canReload: vi.fn(async () => true) };
  const poller = createPoller({ url: URL_, intervalMs: 30_000, fetchImpl, ...hooks, ...extra });
  return { poller, fetchImpl, ...hooks };
}

const headersOf = (call: unknown[]) => (call[1] as RequestInit).headers as Record<string, string>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('poller', () => {
  it('poller polls every 30 s', async () => {
    const { poller, fetchImpl, onState } = setup([() => stateResponse(makeState())]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]![0]).toBe(URL_);
    expect(onState).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    poller.stop();
  });

  it('asks for a fresh answer every time, never the browser cache', async () => {
    const { poller, fetchImpl } = setup([() => stateResponse(makeState())]);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
    poller.stop();
  });

  it('sends the ETag it was given back as If-None-Match', async () => {
    const { poller, fetchImpl } = setup([() => stateResponse(makeState(), '"abc"'), () => notModified()]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(headersOf(fetchImpl.mock.calls[0]!)['If-None-Match']).toBeUndefined();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(headersOf(fetchImpl.mock.calls[1]!)['If-None-Match']).toBe('"abc"');
    poller.stop();
  });

  it('304 counts as good', async () => {
    const { poller, fetchImpl, onState, onError, reload } = setup([() => stateResponse(makeState()), () => notModified()]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    const firstGood = poller.lastGoodAt();
    expect(firstGood).not.toBeNull();

    // 25 minutes of nothing but 304s: no state, no error, no watchdog reload, and the poll stays fresh.
    await vi.advanceTimersByTimeAsync(25 * 60_000);
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(40);
    expect(onState).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(poller.lastGoodAt()! - firstGood!).toBeGreaterThanOrEqual(24 * 60_000);
    poller.stop();
  });

  it('backoff then recover', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const { poller, fetchImpl, onError, onState } = setup([down, down, down, down, () => stateResponse(makeState())]);
    const calls = () => fetchImpl.mock.calls.length;

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toBe(1); // t = 0, fails
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls()).toBe(2); // 30 s later, fails
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls()).toBe(3); // 60 s later, fails
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls()).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls()).toBe(4); // 120 s later, fails
    await vi.advanceTimersByTimeAsync(299_999);
    expect(calls()).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls()).toBe(5); // 300 s later, works
    expect(onError).toHaveBeenCalledTimes(4);
    expect(onState).toHaveBeenCalledTimes(1);

    // Recovered: back to every 30 s.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls()).toBe(6);
    poller.stop();
  });

  it('caps the backoff at 300 s', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const { poller, fetchImpl } = setup([down], { timers: { now: () => 0 } }); // a frozen clock keeps the watchdog quiet

    poller.start();
    await vi.advanceTimersByTimeAsync(30_000 + 60_000 + 120_000); // calls 1 to 4 have been made
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    poller.stop();
  });

  it('treats a server error, a body that is not a state and a hung request as failures', async () => {
    const html = () => new Response('<html>Sign in to the Wi-Fi</html>', { status: 200, headers: { ETag: '"portal"' } });
    const broken = () => new Response('oops', { status: 503 });
    const hangs = () => new Promise<Response>(() => {});
    const { poller, onError, onState, fetchImpl } = setup([broken, html, hangs]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]![0])).toContain('503');

    await vi.advanceTimersByTimeAsync(30_000);
    expect(onError).toHaveBeenCalledTimes(2);

    // The third request never answers; after 20 s it is given up on, and the poller carries on.
    await vi.advanceTimersByTimeAsync(60_000 + 19_999);
    expect(onError).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(3);
    expect(String(onError.mock.calls[2]![0])).toContain('timed out');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    expect(onState).not.toHaveBeenCalled();
    // The portal's page never became the ETag we send.
    expect(headersOf(fetchImpl.mock.calls[3]!)['If-None-Match']).toBeUndefined();
    poller.stop();
  });

  it('does not take JSON that is not an object for a state', async () => {
    const { poller, onError, onState } = setup([() => new Response('null', { status: 200 }), () => new Response('[1]', { status: 200 })]);

    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(onState).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('watchdog reloads after 10 min without good poll', async () => {
    const { poller, reload } = setup([() => Promise.reject(new TypeError('Failed to fetch'))]);

    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);

    // It reloads once; the poller does not go on polling behind a page that is going away.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('counts the 10 minutes from the last good poll', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const { poller, reload, fetchImpl } = setup([() => stateResponse(makeState()), down]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('measures the watchdog on the monotonic clock, so a wall clock that jumps back years changes nothing', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const { poller, reload } = setup([() => stateResponse(makeState()), down]);

    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z')); // a clock that was wrong all along, or an NTP step
    await vi.advanceTimersByTimeAsync(9 * 60_000 - 1);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('by default reloads through location, after fetching the page to see that it can be loaded', async () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { reload, pathname: '/display/' });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/display/') return new Response('<html></html>', { status: 200 });
      throw new TypeError('Failed to fetch'); // the state API is down; the page itself still loads (from the worker's cache, say)
    });
    const poller = createPoller({
      url: URL_, intervalMs: 30_000, fetchImpl, onState: vi.fn(), onUnpaired: vi.fn(), onError: vi.fn(),
    });

    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(reload).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith('/display/', expect.objectContaining({ cache: 'no-store' }));
  });

  it('does not reload while the page cannot be loaded, and tries again every minute until it can', async () => {
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const canReload = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const { poller, reload } = setup([down], { canReload });

    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000); // due: the first probe says no
    expect(canReload).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(59_999);
    expect(canReload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(canReload).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000); // the third probe says yes
    expect(canReload).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps polling while it cannot reload, and a good poll then ends the matter', async () => {
    let up = false;
    const replies = () => (up ? stateResponse(makeState()) : Promise.reject(new TypeError('Failed to fetch')));
    const { poller, reload, fetchImpl } = setup([replies], { canReload: vi.fn(async () => false) });

    poller.start();
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    const callsWhileDown = fetchImpl.mock.calls.length;
    expect(callsWhileDown).toBeGreaterThan(4); // the page stayed alive and went on trying

    up = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(reload).not.toHaveBeenCalled();
    poller.stop();
  });

  it('does not reload if a good poll came in while the page was being probed', async () => {
    let up = false;
    let answerProbe!: (ok: boolean) => void;
    const canReload = vi.fn(() => new Promise<boolean>((resolve) => { answerProbe = resolve; }));
    const replies = () => (up ? stateResponse(makeState()) : Promise.reject(new TypeError('Failed to fetch')));
    const { poller, reload } = setup([replies], { canReload });

    poller.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(canReload).toHaveBeenCalledTimes(1);

    up = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000); // a poll gets through while the probe is out
    answerProbe(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(reload).not.toHaveBeenCalled();
    poller.stop();
  });

  it('401 calls onUnpaired', async () => {
    const { poller, fetchImpl, onUnpaired, onState, onError, reload } = setup([unpaired]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onUnpaired).toHaveBeenCalledTimes(1);
    expect(onState).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    // The pairing screen takes over: no more polls, and no watchdog reload that would wipe its code.
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('hands the clock the server time: from the body on a 200, from the Date header on a 304', async () => {
    const onServerTime = vi.fn();
    const { poller } = setup(
      [
        () => stateResponse(makeState({ serverTime: '2026-10-22T14:00:00.250Z' })),
        () => notModified({ Date: 'Thu, 22 Oct 2026 14:00:30 GMT' }),
        () => notModified(),
      ],
      { onServerTime },
    );
    vi.setSystemTime(new Date('2021-01-01T00:00:00Z'));

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onServerTime).toHaveBeenLastCalledWith('2026-10-22T14:00:00.250Z', Date.parse('2021-01-01T00:00:00Z'));

    await vi.advanceTimersByTimeAsync(30_000);
    expect(onServerTime).toHaveBeenCalledTimes(2);
    expect(onServerTime).toHaveBeenLastCalledWith('2026-10-22T14:00:30.000Z', Date.parse('2021-01-01T00:00:30Z'));

    // A 304 with no Date header has nothing to say about the time.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onServerTime).toHaveBeenCalledTimes(2);
    poller.stop();
  });

  it('pokeNow polls at once and starts the 30 s count again', async () => {
    const { poller, fetchImpl } = setup([() => stateResponse(makeState()), () => notModified()]);

    poller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    poller.pokeNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    poller.stop();
  });

  it('pokeNow during a poll polls again as soon as it ends, since its answer may predate the change', async () => {
    let answer!: (r: Response) => void;
    const slow = () => new Promise<Response>((resolve) => { answer = resolve; });
    const { poller, fetchImpl } = setup([slow, () => stateResponse(makeState())]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    poller.pokeNow();
    poller.pokeNow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    answer(stateResponse(makeState(), '"old"'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // once, however many pokes
    poller.stop();
  });

  it('stop ends the polling, and pokeNow does nothing while stopped', async () => {
    const { poller, fetchImpl } = setup([() => stateResponse(makeState())]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    poller.stop();
    poller.pokeNow();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('ignores an answer that arrives after stop', async () => {
    let answer!: (r: Response) => void;
    const { poller, onState } = setup([() => new Promise<Response>((resolve) => { answer = resolve; })]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    poller.stop();
    answer(stateResponse(makeState()));
    await vi.advanceTimersByTimeAsync(0);
    expect(onState).not.toHaveBeenCalled();
  });

  it('runs on timers it is given', async () => {
    const scheduled: number[] = [];
    const timers = {
      setTimeout: (_fn: () => void, ms: number) => scheduled.push(ms),
      clearTimeout: () => {},
      now: () => 1_000,
      wallNow: () => 5,
    };
    const { poller, fetchImpl } = setup([() => stateResponse(makeState())], { timers });

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(poller.lastGoodAt()).toBe(1_000);
    expect(scheduled).toContain(30_000); // the next poll
    expect(scheduled).toContain(10 * 60_000); // the watchdog
  });
});
