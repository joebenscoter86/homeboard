// Google Calendar API v3 client: only the calls Homeboard needs (list, insert, delete). It uses
// plain `fetch`, so the same code runs in Cloudflare Workers and in Node. Callers get the access
// token from makeTokenSource (./auth) and pass it in.

const API_BASE = 'https://www.googleapis.com/calendar/v3';
/** Longest piece of Google's error text kept in an error message. */
const MAX_DETAIL_CHARS = 200;
/**
 * Most pages `listEvents` reads before giving up. A page holds up to 2500 events, so a family
 * calendar needs one; hitting this means a runaway list, not a big calendar.
 */
export const MAX_LIST_PAGES = 10;

export interface GEvent {
  id: string;
  status: 'confirmed' | 'tentative' | 'cancelled';
  summary?: string;
  location?: string;
  visibility?: 'default' | 'public' | 'private' | 'confidential';
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  extendedProperties?: { private?: Record<string, string> };
  /**
   * Who is invited, as Google's list returns it (the list sends attendees unless a `fields` filter
   * leaves them out, and this client sets none). Only `self` (the entry for the calendar's own
   * owner) and its `responseStatus` are read, and no address is ever stored.
   */
  attendees?: { self?: boolean; responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted' }[];
}

/**
 * A Google Calendar API call that came back non-2xx. `status` is the HTTP status; callers branch
 * on it (401/403/404/410/429/5xx mean "keep cached events, mark the calendar failing"). The
 * message is short and holds no token, calendar id or event id.
 */
export class GoogleApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GoogleApiError';
    this.status = status;
  }
}

/**
 * `listEvents` was still being handed a `nextPageToken` after its page cap. The message names
 * nothing from the calendar.
 */
export class PageLimitError extends Error {
  constructor(maxPages: number) {
    super(`Google Calendar list events did not finish within ${maxPages} pages`);
    this.name = 'PageLimitError';
  }
}

// Wrapped so `fetch` is looked up and called as a plain function. Passing the bare global around
// ("const f = fetch; f(...)") throws "Illegal invocation" in Workers.
const defaultFetch: typeof fetch = (input, init) => fetch(input, init);

const eventsUrl = (calendarId: string): string =>
  `${API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`;

/** "reason: message" from Google's JSON error body, token masked and truncated; '' if there is none. */
async function errorDetail(res: Response, token: string): Promise<string> {
  let detail = '';
  try {
    const { error } = (await res.json()) as {
      error?: { message?: unknown; errors?: Array<{ reason?: unknown }> };
    };
    detail = [error?.errors?.[0]?.reason, error?.message]
      .filter((part): part is string => typeof part === 'string' && part !== '')
      .join(': ');
  } catch {
    // The body is not JSON (a proxy error page, say). The status alone is the signal.
  }
  // Mask before truncating, so a cut can never leave a piece of the token behind.
  if (token) detail = detail.split(token).join('[redacted]');
  return detail.slice(0, MAX_DETAIL_CHARS);
}

async function call(
  fetchImpl: typeof fetch,
  token: string,
  operation: string,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetchImpl(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await errorDetail(res, token);
    throw new GoogleApiError(
      res.status,
      `Google Calendar ${operation} failed: HTTP ${res.status}${detail ? ` ${detail}` : ''}`,
    );
  }
  return res;
}

/**
 * All events between timeMin and timeMax (RFC 3339), recurring events expanded into single
 * instances and ordered by start time. Follows `nextPageToken` until the last page, and throws
 * PageLimitError if that takes more than `maxPages` pages.
 */
export async function listEvents(
  token: string,
  calendarId: string,
  timeMin: string,
  timeMax: string,
  fetchImpl: typeof fetch = defaultFetch,
  maxPages: number = MAX_LIST_PAGES,
): Promise<GEvent[]> {
  const events: GEvent[] = [];
  let pageToken: string | undefined;
  let pages = 0;
  do {
    if (pages === maxPages) throw new PageLimitError(maxPages);
    pages++;
    const query = new URLSearchParams({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '2500',
      timeMin,
      timeMax,
    });
    if (pageToken) query.set('pageToken', pageToken);
    const res = await call(fetchImpl, token, 'list events', 'GET', `${eventsUrl(calendarId)}?${query}`);
    const page = (await res.json()) as { items?: GEvent[]; nextPageToken?: string };
    events.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return events;
}

/** Creates an event and returns it as Google stored it. */
export async function insertEvent(
  token: string,
  calendarId: string,
  body: Partial<GEvent>,
  fetchImpl: typeof fetch = defaultFetch,
): Promise<GEvent> {
  const res = await call(fetchImpl, token, 'insert event', 'POST', eventsUrl(calendarId), body);
  return (await res.json()) as GEvent;
}

/** Deletes an event. Used only to clean up after the Phase 0 spike. */
export async function deleteEvent(
  token: string,
  calendarId: string,
  eventId: string,
  fetchImpl: typeof fetch = defaultFetch,
): Promise<void> {
  await call(fetchImpl, token, 'delete event', 'DELETE', `${eventsUrl(calendarId)}/${encodeURIComponent(eventId)}`);
}
