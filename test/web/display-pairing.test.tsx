// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pairing } from '../../web/display/views/Pairing';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Pairs { codes: string[]; statuses: Record<string, (() => Response | Promise<Response>)[]> }

/** A fake pairing API. `start` answers come from `starts`, status polls from the list for that pairId. */
function fakeApi(starts: (() => Response | Promise<Response>)[], statuses: Record<string, (() => Response)[]> = {}) {
  let started = 0;
  const polled: Record<string, number> = {};
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/pair/start') {
      expect(init?.method).toBe('POST');
      const reply = starts[Math.min(started++, starts.length - 1)]!;
      return reply();
    }
    const match = /^\/api\/pair\/status\?pairId=(.+)$/.exec(url);
    if (match) {
      const id = decodeURIComponent(match[1]!);
      const list = statuses[id] ?? [() => json({ status: 'pending' })];
      const n = polled[id] ?? 0;
      polled[id] = n + 1;
      return list[Math.min(n, list.length - 1)]!();
    }
    return json({ error: 'no fake' }, 404);
  });
  return { fetchImpl, startCount: () => started };
}

const started = (pairId: string, code: string) => () => json({ pairId, code, expiresAt: '2026-10-22T14:10:00.000Z' });
const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const statusCalls = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls.filter(([url]) => String(url).startsWith('/api/pair/status')).length;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Pairing', () => {
  it('starts a pairing and shows the code with an instruction', async () => {
    const { fetchImpl } = fakeApi([started('p1', 'K7M2QX')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);

    expect(screen.getByText(/Getting a code/)).toBeTruthy();
    await flush();

    expect(screen.getByText('K7M2QX')).toBeTruthy();
    expect(screen.getByText(/enter this code/i)).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledWith('/api/pair/start', expect.objectContaining({ method: 'POST', cache: 'no-store' }));
  });

  it('polls the status every 3 s and reloads once it is approved', async () => {
    const reload = vi.fn();
    const { fetchImpl } = fakeApi([started('p1', 'K7M2QX')], {
      p1: [() => json({ status: 'pending' }), () => json({ status: 'pending' }), () => json({ status: 'approved' })],
    });
    render(<Pairing fetchImpl={fetchImpl} reload={reload} />);
    await flush();
    expect(statusCalls(fetchImpl)).toBe(0);

    await flush(2_999);
    expect(statusCalls(fetchImpl)).toBe(0);
    await flush(1);
    expect(statusCalls(fetchImpl)).toBe(1);
    expect(fetchImpl).toHaveBeenLastCalledWith('/api/pair/status?pairId=p1', expect.objectContaining({ cache: 'no-store' }));

    await flush(3_000);
    expect(statusCalls(fetchImpl)).toBe(2);
    expect(reload).not.toHaveBeenCalled();

    await flush(3_000);
    expect(reload).toHaveBeenCalledTimes(1);

    await flush(30_000); // and that is the end of it
    expect(statusCalls(fetchImpl)).toBe(3);
  });

  it('asks for a new code when the pairing expires or is forgotten', async () => {
    const { fetchImpl, startCount } = fakeApi(
      [started('p1', 'AAAAAA'), started('p2', 'BBBBBB'), started('p3', 'CCCCCC')],
      { p1: [() => json({ status: 'expired' })], p2: [() => json({ error: 'unknown pairing' }, 404)] },
    );
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);
    await flush();
    expect(screen.getByText('AAAAAA')).toBeTruthy();

    await flush(3_000);
    expect(screen.getByText('BBBBBB')).toBeTruthy();
    expect(startCount()).toBe(2);

    await flush(3_000);
    expect(screen.getByText('CCCCCC')).toBeTruthy();
    expect(startCount()).toBe(3);
  });

  it('keeps polling through a failed status request', async () => {
    const reload = vi.fn();
    const { fetchImpl } = fakeApi([started('p1', 'K7M2QX')], {
      p1: [() => { throw new TypeError('Failed to fetch'); }, () => json({ status: 'approved' })],
    });
    render(<Pairing fetchImpl={fetchImpl} reload={reload} />);

    await flush(3_000);
    expect(screen.getByText('K7M2QX')).toBeTruthy();
    await flush(3_000);

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('backs off with a short message while 5 pairings are open (429), then shows the code', async () => {
    const busy = () => json({ error: 'too many open pairings' }, 429);
    const { fetchImpl, startCount } = fakeApi([busy, busy, started('p1', 'K7M2QX')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);

    await flush();
    expect(screen.getByRole('status').textContent).toMatch(/busy|try again/i);
    expect(startCount()).toBe(1);

    await flush(9_999);
    expect(startCount()).toBe(1);
    await flush(1); // 10 s
    expect(startCount()).toBe(2);
    expect(screen.getByRole('status').textContent).toMatch(/busy|try again/i);

    await flush(19_999);
    expect(startCount()).toBe(2);
    await flush(1); // then 20 s
    expect(startCount()).toBe(3);
    expect(screen.getByText('K7M2QX')).toBeTruthy();
  });

  it('until pairing is armed on the phone (403), says to tap Pair a frame and asks again every 10 s', async () => {
    const notArmed = () => json({ error: 'pairing not armed' }, 403);
    const { fetchImpl, startCount } = fakeApi([notArmed, notArmed, notArmed, started('p1', 'K7M2QX')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);

    await flush();
    expect(screen.getByText('On your phone, open Devices and tap Pair a frame.')).toBeTruthy();
    expect(screen.queryByText(/enter this code/i)).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/every 10 seconds/);
    expect(startCount()).toBe(1);

    // Every 10 s, not the 10, 20, 40 s backoff, and the instruction stays up while it asks.
    await flush(9_999);
    expect(startCount()).toBe(1);
    await flush(1);
    expect(startCount()).toBe(2);
    expect(screen.getByText('On your phone, open Devices and tap Pair a frame.')).toBeTruthy();
    await flush(10_000);
    expect(startCount()).toBe(3);
    await flush(10_000);
    expect(startCount()).toBe(4);

    expect(screen.getByText('K7M2QX')).toBeTruthy();
    expect(screen.getByText(/enter this code/i)).toBeTruthy();
    expect(statusCalls(fetchImpl)).toBe(0);
    await flush(3_000);
    expect(statusCalls(fetchImpl)).toBe(1);
  });

  it('goes back to waiting for the phone when its code is dropped and pairing is no longer armed', async () => {
    const { fetchImpl } = fakeApi(
      [started('p1', 'AAAAAA'), () => json({ error: 'pairing not armed' }, 403)],
      { p1: [() => json({ error: 'unknown pairing' }, 404)] },
    );
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);
    await flush();
    expect(screen.getByText('AAAAAA')).toBeTruthy();

    await flush(3_000);

    expect(screen.queryByText('AAAAAA')).toBeNull();
    expect(screen.getByText('On your phone, open Devices and tap Pair a frame.')).toBeTruthy();
  });

  it('treats another 403 as a failure, with the usual backoff', async () => {
    const { fetchImpl, startCount } = fakeApi([() => json({ error: 'blocked' }, 403), started('p1', 'K7M2QX')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);

    await flush();
    expect(screen.queryByText(/tap Pair a frame/)).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/reach/i);
    await flush(10_000);
    expect(startCount()).toBe(2);
    expect(screen.getByText('K7M2QX')).toBeTruthy();
  });

  it('says so when it cannot reach Homeboard, and tries again', async () => {
    const down = () => { throw new TypeError('Failed to fetch'); };
    const { fetchImpl } = fakeApi([down, started('p1', 'K7M2QX')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);

    await flush();
    expect(screen.getByRole('status').textContent).toMatch(/reach/i);

    await flush(10_000);
    expect(screen.getByText('K7M2QX')).toBeTruthy();
  });

  it('gets a new code when the button is tapped', async () => {
    const { fetchImpl } = fakeApi([started('p1', 'AAAAAA'), started('p2', 'BBBBBB')]);
    render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);
    await flush();

    fireEvent.click(screen.getByRole('button', { name: /new code/i }));
    await flush();

    expect(screen.getByText('BBBBBB')).toBeTruthy();
    expect(screen.queryByText('AAAAAA')).toBeNull();
  });

  it('stops polling when it is taken off the screen', async () => {
    const { fetchImpl } = fakeApi([started('p1', 'K7M2QX')]);
    const view = render(<Pairing fetchImpl={fetchImpl} reload={vi.fn()} />);
    await flush();

    view.unmount();
    await flush(60_000);

    expect(statusCalls(fetchImpl)).toBe(0);
  });
});
