// Shown when the Worker answers 401: this frame has no (or a revoked) device cookie. It asks for a
// pairing code, shows it large, and polls until the owner approves it on their phone (Devices page); the
// status poll that sees the approval also sets the cookie, and then the page reloads into the display.
// The Worker hands out a code only after a parent taps "Pair a frame" on the phone (routes/pair.ts);
// until then this says so and asks again every 10 s.
import { useEffect, useState } from 'preact/hooks';
import { defaultFetch, resolveTimers, withTimeout, type FetchImpl, type Timers } from '../http';

const STATUS_EVERY_MS = 3_000;
const REQUEST_TIMEOUT_MS = 20_000;
/** Waits before asking again after a 429 or a failed start: 10, 20, 40, then 60 s. */
const RETRY_STEPS_MS = [10_000, 20_000, 40_000, 60_000];
/** Asks again this often while pairing is not armed on the phone: a parent is likely tapping it right now. */
const NOT_ARMED_RETRY_MS = 10_000;

type View =
  | { kind: 'starting' }
  | { kind: 'notArmed' }
  | { kind: 'code'; code: string }
  | { kind: 'approved' }
  | { kind: 'busy' }
  | { kind: 'offline' };

interface Run {
  fetchImpl: FetchImpl;
  timers: Timers;
  reload(): void;
  show(view: View): void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** One pairing, from asking for a code to the reload; returns the function that cancels it. */
function runPairing({ fetchImpl, timers, reload, show }: Run): () => void {
  let cancelled = false;
  let timer: unknown = null;
  let retries = 0;

  const later = (ms: number, then: () => void) => {
    timer = timers.setTimeout(() => {
      timer = null;
      if (!cancelled) then();
    }, ms);
  };
  const call = (url: string, init: RequestInit) =>
    withTimeout(timers, REQUEST_TIMEOUT_MS, async (signal) => {
      const res = await fetchImpl(url, { ...init, cache: 'no-store', credentials: 'same-origin', signal });
      // A refusal's body says why (`pairing not armed`); a body that is not JSON reads as null.
      return { status: res.status, ok: res.ok, body: (await res.json().catch(() => null)) as unknown };
    });

  function retryStart(kind: 'busy' | 'offline'): void {
    show({ kind });
    later(RETRY_STEPS_MS[Math.min(retries++, RETRY_STEPS_MS.length - 1)]!, start);
  }

  /** Asks for a code. `quiet` keeps the "tap Pair a frame" screen up while it asks again. */
  async function start(quiet = false): Promise<void> {
    if (!quiet) show({ kind: 'starting' });
    let answer;
    try {
      answer = await call('/api/pair/start', { method: 'POST' });
    } catch {
      if (!cancelled) retryStart('offline');
      return;
    }
    if (cancelled) return;
    if (answer.status === 429) return retryStart('busy');
    if (answer.status === 403 && isRecord(answer.body) && answer.body.error === 'pairing not armed') {
      retries = 0;
      show({ kind: 'notArmed' });
      return later(NOT_ARMED_RETRY_MS, () => void start(true));
    }
    const body = answer.body;
    if (!isRecord(body) || typeof body.pairId !== 'string' || typeof body.code !== 'string') return retryStart('offline');
    retries = 0;
    show({ kind: 'code', code: body.code });
    const pairId = body.pairId;
    later(STATUS_EVERY_MS, () => void poll(pairId));
  }

  async function poll(pairId: string): Promise<void> {
    try {
      const answer = await call(`/api/pair/status?pairId=${encodeURIComponent(pairId)}`, {});
      if (cancelled) return;
      const status = isRecord(answer.body) ? answer.body.status : undefined;
      if (answer.status === 404 || status === 'expired') return void start(); // forgotten or out of time: a new code
      if (status === 'approved') {
        show({ kind: 'approved' });
        reload();
        return;
      }
    } catch {
      // A blip on the way: the code on screen is still good, so ask again in 3 s.
    }
    if (!cancelled) later(STATUS_EVERY_MS, () => void poll(pairId));
  }

  void start();
  return () => {
    cancelled = true;
    if (timer !== null) timers.clearTimeout(timer);
  };
}

const MESSAGES: Partial<Record<View['kind'], string>> = {
  starting: 'Getting a code…',
  notArmed: 'Waiting for the phone. Checking again every 10 seconds.',
  approved: 'Paired. Loading the calendar…',
  busy: 'Pairing is busy right now. Trying again in a moment.',
  offline: 'Can’t reach Homeboard. Trying again in a moment.',
};

export interface PairingProps {
  fetchImpl?: FetchImpl;
  timers?: Partial<Timers>;
  reload?: () => void;
}

export function Pairing({ fetchImpl, timers, reload }: PairingProps) {
  const [view, setView] = useState<View>({ kind: 'starting' });
  const [attempt, setAttempt] = useState(0);

  // Each `attempt` is a fresh pairing; unmounting (or tapping New code) cancels the one in progress.
  useEffect(
    () =>
      runPairing({
        fetchImpl: fetchImpl ?? defaultFetch,
        timers: resolveTimers(timers),
        reload: reload ?? (() => location.reload()),
        show: setView,
      }),
    [attempt],
  );

  return (
    <main class="pairing">
      <h1 class="pair-title">Pair this frame</h1>
      <p class="pair-steps">
        {view.kind === 'notArmed'
          ? 'On your phone, open Devices and tap Pair a frame.'
          : 'On your phone, open Homeboard, go to Devices and enter this code.'}
      </p>
      {view.kind === 'code' ? (
        <div class="pair-code">{view.code}</div>
      ) : (
        <div class="pair-code pair-code-blank" aria-hidden="true">······</div>
      )}
      <p class="pair-note" role="status">{MESSAGES[view.kind]}</p>
      <button type="button" class="pair-new" onClick={() => setAttempt((n) => n + 1)}>New code</button>
    </main>
  );
}
