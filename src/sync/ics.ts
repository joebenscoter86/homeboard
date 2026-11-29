// Read-only ICS feeds (a school calendar, say): fetches the feed and expands its recurring events
// for a window, returning the same GEvent shape Google's list does, so the sync and normalize
// steps treat both alike. Plain `fetch` and ical.js only, so it runs in Cloudflare Workers and Node.
import ICAL from 'ical.js';
import { DEFAULT_SETTINGS } from '../db/settings';
import type { GEvent } from '../google/calendar';
import { zonedToUtc } from '../time/tz';

/** Most bytes read from a feed. A family's calendar is tens of KB; a school's with years of history, a few hundred. */
export const MAX_FEED_BYTES = 5 * 1024 * 1024;

/** Most occurrences that fall in the window, over the whole feed (expanded from rules or listed one by one). Past it the feed fails. */
export const MAX_OCCURRENCES_PER_FEED = 2000;

/**
 * Most iterator steps one event's recurrence rule may take, counting those before the window (the
 * walk starts at the event's first date). Reached only by a runaway rule (every second) or a daily
 * one that began over 50 years ago; that one event is then cut short (and one line is logged), not
 * the feed.
 */
export const MAX_OCCURRENCES_PER_EVENT = 20_000;

/**
 * Most iterator steps all of a feed's events may take together, before or inside the window. Past
 * it the feed fails like one with too many occurrences, so a feed of many runaway rules costs a
 * bounded amount of CPU (about a second) and the sync goes on to the next calendar.
 */
export const MAX_STEPS_PER_FEED = 300_000;

/**
 * A feed that is bigger or busier than the limits allow, or that is not served over https. Like
 * `IcsHttpError`, the message holds no part of the feed URL. `code` is what the sync records as the
 * calendar's `last_error`.
 */
export class IcsLimitError extends Error {
  readonly code: 'scheme' | 'too-large' | 'too-many-occurrences';

  constructor(code: IcsLimitError['code']) {
    super(
      code === 'scheme'
        ? 'ICS feeds must be fetched over https'
        : code === 'too-large'
          ? `The ICS feed is larger than ${MAX_FEED_BYTES} bytes`
          : 'The ICS feed has too many occurrences',
    );
    this.name = 'IcsLimitError';
    this.code = code;
  }
}

/**
 * The https URL for an ICS feed source as a person types it, or null when it cannot be one. A
 * `webcal://` (or `webcals://`) address, which is what a calendar app's "subscribe" link gives, is
 * https at heart, so it becomes `https://`. Anything else that is not `https:` is refused: a
 * plain-http feed could be read or changed on the way, and other schemes are not feeds.
 */
export function icsSourceUrl(source: string): string | null {
  const text = source.trim().replace(/^webcals?:(?=\/\/)/i, 'https:');
  // The text itself must start `https://`: the URL parser also reads `https:example.com` and `https:\\host`, which no one means.
  if (!/^https:\/\//i.test(text)) return null;
  try {
    return new URL(text).hostname !== '' ? text : null;
  } catch {
    return null;
  }
}

/** The feed's text, read as a stream and cut off at `MAX_FEED_BYTES`: a reply that claims to be smaller and is not is refused too. */
async function readFeedText(res: Response): Promise<string> {
  const claimed = Number(res.headers.get('content-length'));
  if (Number.isFinite(claimed) && claimed > MAX_FEED_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new IcsLimitError('too-large');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new IcsLimitError('too-large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * The feed answered with a non-2xx status. `status` is the HTTP status; the sync records it as the
 * calendar's `last_error`. The message holds no part of the feed URL, which often carries a secret.
 */
export class IcsHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`ICS feed request failed: HTTP ${status}`);
    this.name = 'IcsHttpError';
    this.status = status;
  }
}

// Wrapped so `fetch` is looked up and called as a plain function (see google/calendar.ts).
const defaultFetch: typeof fetch = (input, init) => fetch(input, init);

const uidOf = (vevent: ICAL.Component): string => String(vevent.getFirstPropertyValue('uid'));

const VISIBILITY = { PUBLIC: 'public', PRIVATE: 'private', CONFIDENTIAL: 'confidential' } as const;

/** One occurrence of an event, as `Event.getOccurrenceDetails` describes it. */
interface Occurrence {
  /** Where the occurrence sat in the series before any override moved it. */
  recurrenceId: ICAL.Time;
  startDate: ICAL.Time;
  endDate: ICAL.Time;
  /** The master event, or the override that replaces this occurrence. */
  item: ICAL.Event;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/**
 * Milliseconds since the epoch, with wall-clock times read in `tz`, the household's zone. ical.js gives
 * a floating time (no TZID, no `Z`) and a TZID the feed has no VTIMEZONE for the same "floating" zone:
 * a time on some wall clock, and the family's own is the one a feed they follow most likely means.
 * Everything else, a DATE included (placed at UTC midnight, see `expandFeed`), is read by `toUnixTime`;
 * `toJSDate` would use the machine's zone.
 */
function msOf(t: ICAL.Time, tz: string): number {
  if (t.isDate || t.zone !== ICAL.Timezone.localTimezone) return t.toUnixTime() * 1000;
  const date = `${pad(t.year, 4)}-${pad(t.month)}-${pad(t.day)}`;
  // DST changes fall on whole minutes, so the seconds are added after the zone is applied.
  return Date.parse(zonedToUtc(date, `${pad(t.hour)}:${pad(t.minute)}`, tz)) + t.second * 1000;
}

/** UTC ISO string of a timed moment; `YYYY-MM-DD` of a date. */
const isoOf = (t: ICAL.Time, tz: string): string => (t.isDate ? t.toString() : new Date(msOf(t, tz)).toISOString());

const whenOf = (t: ICAL.Time, tz: string): { date: string } | { dateTime: string } =>
  t.isDate ? { date: isoOf(t, tz) } : { dateTime: isoOf(t, tz) };

/**
 * What a feed has used: the occurrences emitted inside the window (of `MAX_OCCURRENCES_PER_FEED`)
 * and the iterator steps taken by all its events (of `MAX_STEPS_PER_FEED`).
 */
interface Budget {
  emitted: number;
  steps: number;
}

/**
 * True when the event's rules all end (UNTIL) before `minMs`, even counting the event's length, and
 * nothing else can add an occurrence (an RDATE, or an override that might move one into the window),
 * so there is nothing to walk.
 */
function endedBeforeWindow(event: ICAL.Event, minMs: number, tz: string): boolean {
  const rules = event.component.getAllProperties('rrule');
  if (rules.length === 0 || event.component.hasProperty('rdate') || event.exceptions && Object.keys(event.exceptions).length > 0) {
    return false;
  }
  const lengthMs = Math.max(0, msOf(event.endDate, tz) - msOf(event.startDate, tz));
  for (const rule of rules) {
    const recur = rule.getFirstValue() as ICAL.Recur | null;
    const until = recur?.until;
    if (!until) return false;
    // A DATE until is the whole of that day.
    const untilMs = msOf(until, tz) + (until.isDate ? 86_400_000 : 0);
    if (untilMs + lengthMs > minMs) return false;
  }
  return true;
}

/**
 * The occurrences of one event, in order, until one starts at or after `maxMs` or the per-event
 * step cap is hit (the event is then cut short and one line is logged; nothing from the feed is in
 * it). Every step also counts against the feed's budget, and running that out throws.
 */
function* occurrencesOf(event: ICAL.Event, minMs: number, maxMs: number, tz: string, budget: Budget): Generator<Occurrence> {
  if (!event.isRecurring()) {
    // A lone override (its series is not in the feed) still names the occurrence it replaces.
    const recurrenceId = event.isRecurrenceException() ? event.recurrenceId : event.startDate;
    yield { recurrenceId, startDate: event.startDate, endDate: event.endDate, item: event };
    return;
  }
  // Stops on the original start, so an override that moves an occurrence from after `maxMs` to
  // before it is not seen. It walks from the event's first date because INTERVAL and COUNT count from it.
  if (endedBeforeWindow(event, minMs, tz)) return;
  const expansion = event.iterator();
  for (let i = 0; i < MAX_OCCURRENCES_PER_EVENT; i++) {
    if (++budget.steps > MAX_STEPS_PER_FEED) throw new IcsLimitError('too-many-occurrences');
    const next = expansion.next();
    if (!next || msOf(next, tz) >= maxMs) return;
    yield event.getOccurrenceDetails(next);
  }
  console.warn('An ICS recurrence rule was cut short at the occurrence cap');
}

function toGEvent(uid: string, o: Occurrence, tz: string): GEvent {
  const props = o.item.component;
  const status = String(props.getFirstPropertyValue('status') ?? '').toUpperCase();
  const visibility = String(props.getFirstPropertyValue('class') ?? '').toUpperCase();
  return {
    id: `${uid}:${isoOf(o.recurrenceId, tz)}`,
    status: status === 'CANCELLED' ? 'cancelled' : status === 'TENTATIVE' ? 'tentative' : 'confirmed',
    summary: o.item.summary || undefined,
    location: o.item.location || undefined,
    visibility: VISIBILITY[visibility as keyof typeof VISIBILITY],
    start: whenOf(o.startDate, tz),
    end: whenOf(o.endDate, tz),
  };
}

/**
 * The events of an iCalendar document that overlap `[minMs, maxMs)`, recurrences expanded and
 * overrides applied, with wall-clock times read in `tz` (see `msOf`). An occurrence overlaps when it
 * ends after `minMs` and starts before `maxMs`, as in Google's list, so a multi-day one that began
 * before `minMs` is kept.
 *
 * A DATE-valued (all-day) occurrence is placed at UTC midnight for that test. Sync keeps all-day
 * events by date, in a zone it does not know (see SyncWindow); this is at least as inclusive as
 * that, so an all-day event sync could delete as gone is returned whenever the feed still has it.
 */
function expandFeed(text: string, minMs: number, maxMs: number, tz: string): GEvent[] {
  const jcal = ICAL.parse(text);
  // ICAL.parse('') is [], not an error. Reading a web page or empty reply as a calendar with no
  // events would delete every cached one, so only a real VCALENDAR is accepted.
  if (jcal[0] !== 'vcalendar') throw new Error('The ICS feed is not an iCalendar document');
  const calendar = new ICAL.Component(jcal);

  // Register the feed's own VTIMEZONEs. The registry is process-wide, so it is emptied before and
  // after: one feed's zones must never be used to read another's. (ical.js also finds a VTIMEZONE
  // through the VCALENDAR, and a TZID with none is floating, so read in `tz`.) Nothing below awaits,
  // so no other feed can register zones in between.
  ICAL.TimezoneService.reset();
  try {
    for (const zone of calendar.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(zone);

    const masters: ICAL.Component[] = [];
    const overridesByUid = new Map<string, ICAL.Component[]>();
    for (const vevent of calendar.getAllSubcomponents('vevent')) {
      if (!vevent.hasProperty('dtstart')) continue; // not an event anyone can place
      if (!vevent.hasProperty('recurrence-id')) {
        masters.push(vevent);
        continue;
      }
      const uid = uidOf(vevent);
      overridesByUid.set(uid, [...(overridesByUid.get(uid) ?? []), vevent]);
    }

    // Each master gets only the overrides with its own UID: ical.js links every sibling override
    // by recurrence time alone, so one event's override could replace another's occurrence.
    const events: GEvent[] = [];
    const budget: Budget = { emitted: 0, steps: 0 };
    const add = (event: ICAL.Event): void => {
      for (const o of occurrencesOf(event, minMs, maxMs, tz, budget)) {
        if (msOf(o.endDate, tz) > minMs && msOf(o.startDate, tz) < maxMs) {
          if (++budget.emitted > MAX_OCCURRENCES_PER_FEED) throw new IcsLimitError('too-many-occurrences');
          events.push(toGEvent(event.uid, o, tz));
        }
      }
    };
    for (const master of masters) {
      add(new ICAL.Event(master, { exceptions: overridesByUid.get(uidOf(master)) ?? [] }));
    }
    // An override whose series is not in the feed is a single event of its own.
    const masterUids = new Set(masters.map(uidOf));
    for (const [uid, overrides] of overridesByUid) {
      if (!masterUids.has(uid)) for (const override of overrides) add(new ICAL.Event(override));
    }
    return events;
  } finally {
    ICAL.TimezoneService.reset();
  }
}

/**
 * The events of the ICS feed at `url` that overlap `[timeMin, timeMax)` (RFC 3339), recurring
 * events expanded into single occurrences. Times are UTC ISO strings, except all-day events, which
 * keep their dates with an exclusive end. A floating time, or one whose TZID the feed does not define,
 * is read on the household's clock, `timezone` (an IANA name; the settings' default if left out). `id`
 * is `<uid>:<where the occurrence sat in its series>`, so an override that moves an occurrence keeps
 * that occurrence's id.
 *
 * Throws IcsLimitError for a feed that is not https (a `webcal://` one is read as https), is
 * larger than `MAX_FEED_BYTES`, has more than `MAX_OCCURRENCES_PER_FEED` occurrences in the window, or takes more than `MAX_STEPS_PER_FEED` steps to expand; IcsHttpError for a non-2xx
 * reply; and an Error for a reply that is not iCalendar. No message holds the URL. Each of them fails
 * that one calendar, and the sync goes on with the others.
 */
export async function fetchIcsEvents(
  url: string,
  timeMin: string,
  timeMax: string,
  fetchImpl: typeof fetch = defaultFetch,
  timezone: string = DEFAULT_SETTINGS.timezone,
): Promise<GEvent[]> {
  const https = icsSourceUrl(url);
  if (https === null) throw new IcsLimitError('scheme');
  const res = await fetchImpl(https);
  if (!res.ok) throw new IcsHttpError(res.status);
  // A redirect is followed by fetch; one that ends on plain http is refused like a plain-http feed.
  if (res.url !== '' && !res.url.startsWith('https:')) {
    await res.body?.cancel().catch(() => undefined);
    throw new IcsLimitError('scheme');
  }
  return expandFeed(await readFeedText(res), Date.parse(timeMin), Date.parse(timeMax), timezone);
}
