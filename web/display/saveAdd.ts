// Sends one add from the fridge's Add sheet to the Worker (POST /api/display/events) and turns the
// answer into what the sheet shows. Never throws. A request cannot hang for ever on flaky Wi-Fi, and
// the one retry the Worker asks for is made here: it answers 409 "in progress" while another request
// holds the same idempotency key (the first of a double tap, or one the frame gave up on).
import { resolveTimers, withTimeout, type Timers } from './http';

export interface AddRequest {
  /** One per opening of the sheet, and the same for every retry of it: the Worker makes one event per key. */
  idempotencyKey: string;
  title: string;
  /** `YYYY-MM-DD`. */
  date: string;
  allDay: boolean;
  /** `HH:MM`, for a timed event. The length is the Worker's default. */
  startTime?: string;
  people: string[];
}

export type AddResult = { ok: true } | { ok: false; message: string };

const ADD_URL = '/api/display/events';
/** Past this a request is given up on. The Worker may still be at work on it, and the next try of the same key finds it so (409 "in progress"). */
const REQUEST_TIMEOUT_MS = 20_000;
const IN_PROGRESS_RETRY_MS = 2_000;

export const NETWORK_MESSAGE = 'Could not reach Homeboard. Check the Wi-Fi and tap Save again.';
export const STILL_SAVING_MESSAGE = 'Still saving. Tap Save to check again.';

interface Answer { ok: boolean; status: number; error: string | null }

/** The whole exchange, body included, so the time limit covers it. `error` is the Worker's `{ error }`, if it sent one. */
async function post(request: AddRequest, timers: Timers): Promise<Answer> {
  return withTimeout(timers, REQUEST_TIMEOUT_MS, async (signal) => {
    const res = await fetch(ADD_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      cache: 'no-store',
      credentials: 'same-origin',
      signal,
    });
    if (res.ok) return { ok: true, status: res.status, error: null };
    const body: unknown = await res.json().catch(() => null);
    const error = typeof body === 'object' && body !== null && 'error' in body ? (body as { error: unknown }).error : null;
    return { ok: false, status: res.status, error: typeof error === 'string' && error !== '' ? error : null };
  });
}

export async function saveAdd(request: AddRequest, timers: Timers = resolveTimers()): Promise<AddResult> {
  for (let attempt = 0; ; attempt++) {
    let answer: Answer;
    try {
      answer = await post(request, timers);
    } catch {
      return { ok: false, message: NETWORK_MESSAGE };
    }
    // 201 is a new event, 200 a key that was done before: either way it is there.
    if (answer.ok) return { ok: true };
    if (answer.status === 409 && answer.error === 'in progress') {
      if (attempt > 0) return { ok: false, message: STILL_SAVING_MESSAGE };
      await new Promise<void>((resolve) => timers.setTimeout(resolve, IN_PROGRESS_RETRY_MS));
      continue;
    }
    return { ok: false, message: answer.error ?? `Could not save (error ${answer.status}). Tap Save to try again.` };
  }
}
