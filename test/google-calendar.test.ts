import { describe, expect, it, vi } from 'vitest';
import {
  deleteEvent,
  GoogleApiError,
  insertEvent,
  listEvents,
  MAX_LIST_PAGES,
  PageLimitError,
  type GEvent,
} from '../src/google/calendar';

const TOKEN = 'tok-secret-123';
// A holiday group calendar id has both '@' and '#', which must be percent-encoded in the path.
const CALENDAR_ID = 'en.usa#holiday@group.v.calendar.google.com';
const EVENTS_PATH = '/calendar/v3/calendars/en.usa%23holiday%40group.v.calendar.google.com/events';
// The '+' in the offset only survives if the query string is encoded properly.
const TIME_MIN = '2026-10-22T00:00:00+02:00';
const TIME_MAX = '2026-10-29T00:00:00+02:00';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fetch stub that answers each call with the next response, in order. */
function stubFetch(...responses: Response[]) {
  const queue = [...responses];
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const next = queue.shift();
    if (!next) throw new Error('unexpected extra fetch call');
    return next;
  });
}

function requestOf(fetchImpl: ReturnType<typeof stubFetch>, call = 0) {
  const [input, init = {}] = fetchImpl.mock.calls[call]!;
  return { url: new URL(String(input)), init, headers: new Headers(init.headers) };
}

const event = (id: string): GEvent => ({
  id,
  status: 'confirmed',
  summary: `Event ${id}`,
  start: { dateTime: '2026-10-22T09:00:00-06:00' },
  end: { dateTime: '2026-10-22T10:00:00-06:00' },
});

describe('listEvents', () => {
  it('list query', async () => {
    const fetchImpl = stubFetch(jsonResponse({ items: [event('a')] }));

    const events = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl);

    expect(events).toEqual([event('a')]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const { url, init, headers } = requestOf(fetchImpl);
    expect(url.origin + url.pathname).toBe(`https://www.googleapis.com${EVENTS_PATH}`);
    expect(url.searchParams.get('singleEvents')).toBe('true');
    expect(url.searchParams.get('orderBy')).toBe('startTime');
    expect(url.searchParams.get('maxResults')).toBe('2500');
    expect(url.searchParams.get('timeMin')).toBe(TIME_MIN);
    expect(url.searchParams.get('timeMax')).toBe(TIME_MAX);
    expect(url.searchParams.has('pageToken')).toBe(false);
    expect(init.method).toBe('GET');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('asks for the whole event, so each one carries its attendees (the owner\'s answer to an invitation)', async () => {
    const invited = { ...event('a'), attendees: [{ self: true, responseStatus: 'declined' as const }] };
    const fetchImpl = stubFetch(jsonResponse({ items: [invited] }));

    const events = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl);

    // No `fields` filter that could leave `attendees` out, and nothing that limits them.
    const { url } = requestOf(fetchImpl);
    expect(url.searchParams.has('fields')).toBe(false);
    expect(url.searchParams.has('maxAttendees')).toBe(false);
    expect(events[0]!.attendees).toEqual([{ self: true, responseStatus: 'declined' }]);
  });

  it('follows nextPageToken', async () => {
    const fetchImpl = stubFetch(
      jsonResponse({ items: [event('a'), event('b')], nextPageToken: 'page-2' }),
      jsonResponse({ items: [event('c')] }),
    );

    const events = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl);

    expect(events.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const second = requestOf(fetchImpl, 1).url;
    expect(second.pathname).toBe(EVENTS_PATH);
    expect(second.searchParams.get('pageToken')).toBe('page-2');
    expect(second.searchParams.get('timeMin')).toBe(TIME_MIN);
    expect(second.searchParams.get('singleEvents')).toBe('true');
  });

  it('returns an empty list when the calendar has no events', async () => {
    const fetchImpl = stubFetch(jsonResponse({ kind: 'calendar#events' })); // no `items` key at all

    expect(await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl)).toEqual([]);
  });
});

describe('listEvents page cap', () => {
  const pageWithMore = (n: number) => jsonResponse({ items: [event(`e${n}`)], nextPageToken: `page-${n + 1}` });

  it('reads exactly maxPages pages when the last one is the end of the list', async () => {
    const fetchImpl = stubFetch(pageWithMore(1), jsonResponse({ items: [event('last')] }));

    const events = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl, 2);

    expect(events.map((e) => e.id)).toEqual(['e1', 'last']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('throws PageLimitError instead of fetching page maxPages + 1', async () => {
    const fetchImpl = stubFetch(pageWithMore(1), pageWithMore(2), pageWithMore(3));

    const err = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl, 2).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(PageLimitError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // The message says what happened, with no calendar id, event or token.
    const message = (err as PageLimitError).message;
    expect(message).toContain('2 pages');
    expect(message).not.toContain('holiday');
    expect(message).not.toContain(TOKEN);
  });

  it('has a default cap, so a list that never ends cannot loop forever', async () => {
    let calls = 0;
    const endless = vi.fn(async () => {
      if (++calls > 50) throw new Error('listEvents kept paging');
      return pageWithMore(1);
    });

    await expect(listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, endless)).rejects.toBeInstanceOf(PageLimitError);

    expect(endless).toHaveBeenCalledTimes(MAX_LIST_PAGES);
  });
});

describe('insertEvent', () => {
  it('insert posts json', async () => {
    const body: Partial<GEvent> = {
      summary: 'Homeboard spike',
      start: { dateTime: '2026-10-22T09:00:00-06:00' },
      end: { dateTime: '2026-10-22T09:30:00-06:00' },
      extendedProperties: { private: { homeboard: '1' } },
    };
    const fetchImpl = stubFetch(jsonResponse({ ...body, id: 'new-1', status: 'confirmed' }));

    const created = await insertEvent(TOKEN, CALENDAR_ID, body, fetchImpl);

    expect(created.id).toBe('new-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const { url, init, headers } = requestOf(fetchImpl);
    expect(url.origin + url.pathname).toBe(`https://www.googleapis.com${EVENTS_PATH}`);
    expect(init.method).toBe('POST');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(init.body))).toEqual(body);
  });
});

describe('deleteEvent', () => {
  it('sends DELETE to the encoded event path and accepts 204', async () => {
    const fetchImpl = stubFetch(new Response(null, { status: 204 }));

    await expect(deleteEvent(TOKEN, CALENDAR_ID, 'ev/1', fetchImpl)).resolves.toBeUndefined();

    const { url, init, headers } = requestOf(fetchImpl);
    expect(url.pathname).toBe(`${EVENTS_PATH}/ev%2F1`);
    expect(init.method).toBe('DELETE');
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });
});

describe('errors', () => {
  it('non-2xx throws GoogleApiError', async () => {
    const fetchImpl = stubFetch(
      jsonResponse({ error: { code: 403, message: 'Forbidden', errors: [{ reason: 'forbidden' }] } }, 403),
    );

    const err = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(GoogleApiError);
    expect(err).toBeInstanceOf(Error);
    expect((err as GoogleApiError).status).toBe(403);
    expect((err as GoogleApiError).message).toContain('403');
    expect((err as GoogleApiError).message).toContain('forbidden');
  });

  it.each([401, 404, 410, 429, 500, 503])('keeps status %i when the body is not json', async (status) => {
    const fetchImpl = stubFetch(new Response('<html>Bad gateway</html>', { status }));

    const err = await listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, fetchImpl).then(
      () => null,
      (e: unknown) => e as GoogleApiError,
    );

    expect(err).toBeInstanceOf(GoogleApiError);
    expect(err!.status).toBe(status);
    expect(err!.message).toContain(String(status));
  });

  it('never puts the token, calendar id or event id in an error message', async () => {
    const echo = { error: { message: `Invalid credentials for ${TOKEN}`, errors: [{ reason: 'authError' }] } };
    const failing = () => stubFetch(jsonResponse(echo, 401));

    const errors = await Promise.all([
      listEvents(TOKEN, CALENDAR_ID, TIME_MIN, TIME_MAX, failing()).catch((e: Error) => e),
      insertEvent(TOKEN, CALENDAR_ID, {}, failing()).catch((e: Error) => e),
      deleteEvent(TOKEN, CALENDAR_ID, 'ev-secret', failing()).catch((e: Error) => e),
    ]);

    for (const err of errors) {
      expect(err).toBeInstanceOf(GoogleApiError);
      expect((err as GoogleApiError).status).toBe(401);
      expect((err as Error).message).not.toContain(TOKEN);
      expect((err as Error).message).not.toContain('holiday');
      expect((err as Error).message).not.toContain('ev-secret');
    }
  });
});
