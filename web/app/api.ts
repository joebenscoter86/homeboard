// The phone page's one way to reach the Worker. Same-origin, so the Access cookie goes along. A 204
// is a success with no body, and a failure becomes an ApiError carrying the server's `{ error }` message.
import { capitalize } from './format';

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

const RELOAD_KEY = 'hb:reloaded-at';
/** A second session-expired answer inside this time is shown as an error instead of reloading again. */
const RELOAD_GAP_MS = 10_000;

/**
 * Access ended the session: reload, so Access sends the phone through its login and back here. The
 * time of the last reload is kept, so a page that is somehow not behind Access cannot reload for ever.
 */
function reloadForLogin(): void {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOAD_KEY)) < RELOAD_GAP_MS) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage is blocked, so there is nothing to compare with: reload and hope.
  }
  location.reload();
}

/** The `{ error }` message of a failed response, or its status if it has none. */
async function failureMessage(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json();
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') return body.error;
  } catch {
    // Not JSON (a proxy's error page, say).
  }
  return `Request failed (${res.status}).`;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // `manual`: Access answers an expired session with a cross-origin redirect to its login page, which
  // fetch would follow into a CORS failure. Not following it makes that case recognizable (below).
  // `no-store`: a list read straight after an edit must be the new list, never one the browser kept.
  const init: RequestInit = { method, credentials: 'same-origin', redirect: 'manual', cache: 'no-store' };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }

  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError('Could not reach Homeboard. Check the connection and try again.', 0);
  }
  if (res.status === 401 || res.type === 'opaqueredirect') {
    reloadForLogin();
    throw new ApiError('Your session has ended. Reloading to sign in again.', 401);
  }
  if (!res.ok) throw new ApiError(await failureMessage(res), res.status);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T = void>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: (path: string) => request<void>('DELETE', path),
};

/** The text to show for a failure: an error's own message, capitalized, or a general one. */
export function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? capitalize(err.message) : 'Something went wrong.';
}
