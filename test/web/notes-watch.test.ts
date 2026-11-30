import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNotesWatch } from '../../web/display/notesWatch';

const URL_ = '/api/display/notes-rev';
const rev = (n: number) =>
  new Response(JSON.stringify({ rev: n }), { status: 200, headers: { 'content-type': 'application/json' } });
const status = (code: number) => new Response('{}', { status: code });

function setup(replies: (() => Response | Promise<Response>)[], extra: Record<string, unknown> = {}) {
  let i = 0;
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => replies[Math.min(i++, replies.length - 1)]!());
  const onChange = vi.fn();
  const isActive = vi.fn(() => true);
  const watch = createNotesWatch({ url: URL_, fetchImpl, onChange, isActive, ...extra });
  return { watch, fetchImpl, onChange, isActive };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('notes watch', () => {
  it('treats the first answer as a baseline, then calls onChange once when the rev moves', async () => {
    const { watch, onChange, fetchImpl } = setup([() => rev(4), () => rev(4), () => rev(5), () => rev(5)]);
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('checks every 3 000 ms, asking for a fresh answer', async () => {
    const { watch, fetchImpl } = setup([() => rev(1)]);
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl.mock.calls[0]![0]).toBe(URL_);
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    watch.stop();
  });

  it('does not fetch while inactive, and resumes when active again', async () => {
    const { watch, fetchImpl, isActive } = setup([() => rev(1)]);
    isActive.mockReturnValue(false);
    watch.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchImpl).not.toHaveBeenCalled();
    isActive.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('backs off 3, 6, 12 then 30 s on failures, and a success resets it', async () => {
    const fail = () => status(500);
    const { watch, fetchImpl } = setup([fail, fail, fail, fail, fail, () => rev(1), () => rev(1)]);
    watch.start();
    await vi.advanceTimersByTimeAsync(0); // failure 1
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000); // failure 2
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // failure 3 after 6 s
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); // failure 4 after 12 s
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1); // failure 5 after 30 s
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(30_000); // success
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(3_000); // back to 3 s
    expect(fetchImpl).toHaveBeenCalledTimes(7);
    watch.stop();
  });

  it('a 401 stops the watch without calling onChange', async () => {
    const { watch, fetchImpl, onChange } = setup([() => rev(1), () => status(401)]);
    watch.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('times a request out after 5 s and never overlaps a slow answer', async () => {
    let signal: AbortSignal | undefined;
    const hang = (_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    };
    const fetchImpl = vi.fn(hang);
    const watch = createNotesWatch({ url: URL_, fetchImpl, onChange: vi.fn(), isActive: () => true });
    watch.start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // no second request while the first is open
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // failure 1: next after 3 s
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    watch.stop();
  });

  it('stop() ends it, and an answer arriving after stop() is ignored', async () => {
    let release!: (r: Response) => void;
    const replies = [() => rev(1), () => new Promise<Response>((resolve) => (release = resolve))];
    const { watch, fetchImpl, onChange } = setup(replies);
    watch.start();
    await vi.advanceTimersByTimeAsync(3_000); // second request is open
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    watch.stop();
    release(rev(9));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onChange).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
