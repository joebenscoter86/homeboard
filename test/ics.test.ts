import { readFileSync } from 'node:fs';
import ICAL from 'ical.js';
import { describe, expect, it, vi } from 'vitest';
import type { GEvent } from '../src/google/calendar';
import {
  fetchIcsEvents, icsSourceUrl, IcsHttpError, IcsLimitError, MAX_FEED_BYTES, MAX_OCCURRENCES_PER_EVENT, MAX_OCCURRENCES_PER_FEED, MAX_STEPS_PER_FEED,
} from '../src/sync/ics';

const FEED_URL = 'https://school.example.com/feeds/abc123-private.ics';
const SCHOOL = readFileSync(new URL('./fixtures/school.ics', import.meta.url), 'utf8');
const BAND = 'band-practice@school.example.com';

/** A fetch that serves `body` for any URL. */
const serving = (body: string, status = 200): typeof fetch =>
  vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'text/calendar' } }));

/** `fetchIcsEvents` over a feed served from memory; `tz` is the household's zone, left to the default if not given. */
const read = (body: string, timeMin: string, timeMax: string, tz?: string): Promise<GEvent[]> =>
  fetchIcsEvents(FEED_URL, timeMin, timeMax, serving(body), tz);

const calendar = (...components: string[]): string =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', ...components, 'END:VCALENDAR'].join('\r\n');

/** One VEVENT; the UID and DTSTAMP are filled in. */
const vevent = (uid: string, ...lines: string[]): string =>
  ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20261001T000000Z', ...lines, 'END:VEVENT'].join('\r\n');

const starts = (events: GEvent[]): (string | undefined)[] => events.map((e) => e.start.dateTime ?? e.start.date);

describe('fetchIcsEvents', () => {
  it('expands weekly rule within window', async () => {
    // Mondays at 15:30 Los Angeles time from 2026-09-07, with no end. DST ends on 2026-11-01, so the
    // UTC time moves from 22:30 to 23:30 inside this window. Earlier Mondays (and every one after
    // the window) must not appear, which also shows that the endless rule stops at timeMax.
    const events = await read(SCHOOL, '2026-10-19T00:00:00.000Z', '2026-11-03T00:00:00.000Z');

    expect(events).toHaveLength(3);
    expect(events[0]).toEqual({
      id: `${BAND}:2026-10-19T22:30:00.000Z`,
      status: 'confirmed',
      summary: 'Band practice',
      location: 'Music room',
      start: { dateTime: '2026-10-19T22:30:00.000Z' },
      end: { dateTime: '2026-10-19T23:30:00.000Z' },
    });
    expect(events.map((e) => [e.start.dateTime, e.end.dateTime])).toEqual([
      ['2026-10-19T22:30:00.000Z', '2026-10-19T23:30:00.000Z'],
      ['2026-10-26T22:30:00.000Z', '2026-10-26T23:30:00.000Z'],
      ['2026-11-02T23:30:00.000Z', '2026-11-03T00:30:00.000Z'],
    ]);
  });

  it('honours EXDATE', async () => {
    const [min, max] = ['2026-11-02T00:00:00.000Z', '2026-11-10T00:00:00.000Z'];
    const without = SCHOOL.replace(/^EXDATE.*\n/m, '');
    expect(without).not.toContain('EXDATE'); // the control below really has no exclusion

    expect(starts(await read(without, min, max))).toEqual(['2026-11-02T23:30:00.000Z', '2026-11-09T23:30:00.000Z']);
    expect(starts(await read(SCHOOL, min, max))).toEqual(['2026-11-02T23:30:00.000Z']);
  });

  it('uses overridden instance', async () => {
    // The 11-16 practice was moved to Tuesday 16:00 with a new title and place. It keeps the id of
    // the occurrence it replaces, and the original time is gone.
    const events = await read(SCHOOL, '2026-11-15T00:00:00.000Z', '2026-11-24T00:00:00.000Z');

    expect(events).toEqual([
      {
        id: `${BAND}:2026-11-16T23:30:00.000Z`,
        status: 'confirmed',
        summary: 'Band practice (concert run-through)',
        location: 'Gym',
        start: { dateTime: '2026-11-18T00:00:00.000Z' },
        end: { dateTime: '2026-11-18T01:30:00.000Z' },
      },
      {
        id: `${BAND}:2026-11-23T23:30:00.000Z`,
        status: 'confirmed',
        summary: 'Band practice',
        location: 'Music room',
        start: { dateTime: '2026-11-23T23:30:00.000Z' },
        end: { dateTime: '2026-11-24T00:30:00.000Z' },
      },
    ]);
  });

  it('all-day maps to date fields', async () => {
    const events = await read(SCHOOL, '2026-11-09T00:00:00.000Z', '2026-11-30T00:00:00.000Z');

    expect(events.filter((e) => e.start.date !== undefined)).toEqual([
      {
        // No DTEND in the feed: one day, so the exclusive end is the next date.
        id: 'veterans-day@school.example.com:2026-11-11',
        status: 'confirmed',
        summary: 'No school (Veterans Day)',
        start: { date: '2026-11-11' },
        end: { date: '2026-11-12' },
      },
      {
        id: 'thanksgiving-break@school.example.com:2026-11-25',
        status: 'confirmed',
        summary: 'Thanksgiving break',
        start: { date: '2026-11-25' },
        end: { date: '2026-11-28' },
      },
    ]);
  });

  it('keeps what overlaps the window and drops what only touches it', async () => {
    // Window [2026-10-26T00:00Z, 2026-11-02T00:00Z), end exclusive like Google's list.
    const feed = calendar(
      vevent('began-before', 'DTSTART:20261025T220000Z', 'DTEND:20261026T020000Z', 'SUMMARY:Overnight camp'),
      vevent('ended-at-start', 'DTSTART:20261025T220000Z', 'DTEND:20261026T000000Z', 'SUMMARY:Ends at the edge'),
      vevent('starts-at-end', 'DTSTART:20261102T000000Z', 'DTEND:20261102T010000Z', 'SUMMARY:Starts at the edge'),
      vevent('starts-just-before-end', 'DTSTART:20261101T235959Z', 'DTEND:20261102T010000Z', 'SUMMARY:Last second'),
      vevent('days-began-before', 'DTSTART;VALUE=DATE:20261024', 'DTEND;VALUE=DATE:20261027', 'SUMMARY:Field trip week'),
      vevent('days-ended-before', 'DTSTART;VALUE=DATE:20261024', 'DTEND;VALUE=DATE:20261026', 'SUMMARY:Over already'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');

    expect(events.map((e) => e.summary)).toEqual(['Overnight camp', 'Last second', 'Field trip week']);
  });

  it('keeps a multi-day occurrence of a recurring event that began before the window', async () => {
    // Two-day camp every other week from 10-12: the 10-12 run ends 10-14, the 10-26 run is in the window.
    const feed = calendar(
      vevent('camp', 'DTSTART;VALUE=DATE:20261012', 'DTEND;VALUE=DATE:20261014', 'RRULE:FREQ=WEEKLY;INTERVAL=2', 'SUMMARY:Camp'),
    );

    const events = await read(feed, '2026-10-13T00:00:00.000Z', '2026-10-27T00:00:00.000Z');

    // 10-12..14 overlaps the window start; 10-26..28 starts before its end.
    expect(starts(events)).toEqual(['2026-10-12', '2026-10-26']);
  });

  it('maps STATUS and CLASS', async () => {
    const feed = calendar(
      vevent('cancelled', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'STATUS:CANCELLED', 'SUMMARY:A'),
      vevent('tentative', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'STATUS:TENTATIVE', 'SUMMARY:B'),
      vevent('private', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'CLASS:PRIVATE', 'SUMMARY:C'),
      vevent('confidential', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'CLASS:CONFIDENTIAL', 'SUMMARY:D'),
      vevent('public', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'CLASS:PUBLIC', 'SUMMARY:E'),
      vevent('plain', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:F'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');

    expect(events.map((e) => [e.summary, e.status, e.visibility])).toEqual([
      ['A', 'cancelled', undefined],
      ['B', 'tentative', undefined],
      ['C', 'confirmed', 'private'],
      ['D', 'confirmed', 'confidential'],
      ['E', 'confirmed', 'public'],
      ['F', 'confirmed', undefined],
    ]);
  });

  it('cancels one instance when only that override is cancelled', async () => {
    const feed = calendar(
      vevent('weekly', 'DTSTART:20261026T170000Z', 'DTEND:20261026T180000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:Choir'),
      vevent('weekly', 'RECURRENCE-ID:20261102T170000Z', 'DTSTART:20261102T170000Z', 'DTEND:20261102T180000Z',
        'STATUS:CANCELLED', 'SUMMARY:Choir'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-09T00:00:00.000Z');

    expect(events.map((e) => [e.start.dateTime, e.status])).toEqual([
      ['2026-10-26T17:00:00.000Z', 'confirmed'],
      ['2026-11-02T17:00:00.000Z', 'cancelled'],
    ]);
  });

  it('reads a UTC time as UTC, and a floating one on the household clock, whatever the machine time zone is', async () => {
    // A floating time (no TZID, no Z) is a wall-clock time: a feed written for the family's town.
    const feed = calendar(
      vevent('utc', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:UTC'),
      vevent('floating', 'DTSTART:20261027T170000', 'DTEND:20261027T180000', 'SUMMARY:Floating'),
    );
    const window = ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'] as const;

    // The default household zone is Los Angeles (PDT, UTC-7, until 2026-11-01).
    expect((await read(feed, ...window)).map((e) => [e.start.dateTime, e.end.dateTime])).toEqual([
      ['2026-10-27T17:00:00.000Z', '2026-10-27T18:00:00.000Z'],
      ['2026-10-28T00:00:00.000Z', '2026-10-28T01:00:00.000Z'],
    ]);
    expect((await read(feed, ...window, 'Asia/Tokyo')).map((e) => [e.start.dateTime, e.end.dateTime])).toEqual([
      ['2026-10-27T17:00:00.000Z', '2026-10-27T18:00:00.000Z'],
      ['2026-10-27T08:00:00.000Z', '2026-10-27T09:00:00.000Z'],
    ]);
  });

  describe('floating times and TZIDs the feed does not define', () => {
    // Daylight time ends on 2026-11-01 in Los Angeles (UTC-7 to UTC-8) and New York (UTC-4 to UTC-5).
    const window = ['2026-10-26T00:00:00.000Z', '2026-11-09T00:00:00.000Z'] as const;
    const weekly = (uid: string, start: string, end: string) =>
      vevent(uid, start, end, 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:Practice');
    const times = (events: GEvent[]) => events.map((e) => [e.id, e.start.dateTime, e.end.dateTime]);

    it.each([
      ['a floating time', 'DTSTART:20261026T090000', 'DTEND:20261026T100000'],
      ['a TZID with no VTIMEZONE', 'DTSTART;TZID=Custom/Unknown:20261026T090000', 'DTEND;TZID=Custom/Unknown:20261026T100000'],
    ])('keep the wall time across the DST change, on the household clock: %s', async (_what, start, end) => {
      const feed = calendar(weekly('w', start, end));

      expect(times(await read(feed, ...window))).toEqual([
        ['w:2026-10-26T16:00:00.000Z', '2026-10-26T16:00:00.000Z', '2026-10-26T17:00:00.000Z'],
        ['w:2026-11-02T17:00:00.000Z', '2026-11-02T17:00:00.000Z', '2026-11-02T18:00:00.000Z'],
      ]);
      expect(times(await read(feed, ...window, 'America/New_York'))).toEqual([
        ['w:2026-10-26T13:00:00.000Z', '2026-10-26T13:00:00.000Z', '2026-10-26T14:00:00.000Z'],
        ['w:2026-11-02T14:00:00.000Z', '2026-11-02T14:00:00.000Z', '2026-11-02T15:00:00.000Z'],
      ]);
    });

    it('an event across the change lasts its real length: 22:00 to 03:00 is six hours that night', async () => {
      const feed = calendar(vevent('late', 'DTSTART:20261031T220000', 'DTEND:20261101T030000'));

      expect(times(await read(feed, ...window))).toEqual([
        ['late:2026-11-01T05:00:00.000Z', '2026-11-01T05:00:00.000Z', '2026-11-01T11:00:00.000Z'],
      ]);
    });

    it('the repeated hour is read as its first time round (daylight time)', async () => {
      const feed = calendar(vevent('twice', 'DTSTART;TZID=Custom/Unknown:20261101T013000', 'DTEND;TZID=Custom/Unknown:20261101T020000'));

      expect(times(await read(feed, ...window))).toEqual([
        ['twice:2026-11-01T08:30:00.000Z', '2026-11-01T08:30:00.000Z', '2026-11-01T10:00:00.000Z'],
      ]);
    });

    it('an override of a floating series replaces the occurrence it names', async () => {
      const feed = calendar(
        weekly('w', 'DTSTART:20261026T090000', 'DTEND:20261026T100000'),
        vevent('w', 'RECURRENCE-ID:20261102T090000', 'DTSTART:20261103T100000', 'DTEND:20261103T110000', 'SUMMARY:Moved'),
      );

      expect((await read(feed, ...window)).map((e) => [e.id, e.summary, e.start.dateTime])).toEqual([
        ['w:2026-10-26T16:00:00.000Z', 'Practice', '2026-10-26T16:00:00.000Z'],
        ['w:2026-11-02T17:00:00.000Z', 'Moved', '2026-11-03T18:00:00.000Z'],
      ]);
    });

    it('are kept or dropped by the window on the household clock', async () => {
      // 16:30 and 17:30 floating on 2026-10-26 are 23:30Z that day and 00:30Z the next.
      const feed = calendar(
        vevent('in', 'DTSTART:20261026T163000', 'DTEND:20261026T170000'),
        vevent('out', 'DTSTART:20261026T173000', 'DTEND:20261026T180000'),
      );

      const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-10-27T00:00:00.000Z');

      expect(events.map((e) => e.id)).toEqual(['in:2026-10-26T23:30:00.000Z']);
    });
  });

  it('does not link an override to a different event that shares its recurrence time', async () => {
    const feed = calendar(
      vevent('a', 'DTSTART:20261026T170000Z', 'DTEND:20261026T180000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:A'),
      vevent('b', 'DTSTART:20261026T170000Z', 'DTEND:20261026T180000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'SUMMARY:B'),
      vevent('b', 'RECURRENCE-ID:20261102T170000Z', 'DTSTART:20261103T170000Z', 'DTEND:20261103T180000Z', 'SUMMARY:B moved'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-09T00:00:00.000Z');

    expect(events.map((e) => [e.summary, e.start.dateTime])).toEqual([
      ['A', '2026-10-26T17:00:00.000Z'],
      ['A', '2026-11-02T17:00:00.000Z'],
      ['B', '2026-10-26T17:00:00.000Z'],
      ['B moved', '2026-11-03T17:00:00.000Z'],
    ]);
  });

  it('shows an override whose series is not in the feed as an event of its own', async () => {
    const feed = calendar(
      vevent('moved-only', 'RECURRENCE-ID:20261102T170000Z', 'DTSTART:20261103T170000Z', 'DTEND:20261103T180000Z', 'SUMMARY:Moved'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-09T00:00:00.000Z');

    expect(events).toEqual([
      {
        id: 'moved-only:2026-11-02T17:00:00.000Z',
        status: 'confirmed',
        summary: 'Moved',
        start: { dateTime: '2026-11-03T17:00:00.000Z' },
        end: { dateTime: '2026-11-03T18:00:00.000Z' },
      },
    ]);
  });

  it('skips an event with no start and keeps the rest', async () => {
    const feed = calendar(
      vevent('no-start', 'SUMMARY:Broken'),
      vevent('fine', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:Fine'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');

    expect(events.map((e) => e.summary)).toEqual(['Fine']);
  });

  it('cuts a runaway rule short at the event cap, logs one line, and keeps the feed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const feed = calendar(
      vevent('ancient-every-second', 'DTSTART:20000101T000000Z', 'RRULE:FREQ=SECONDLY', 'SUMMARY:Never arrives'),
      vevent('fine', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:Fine'),
    );

    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');

    expect(events.map((e) => e.summary)).toEqual(['Fine']); // the cap ran out before the window
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).not.toContain('school.example.com');
    warn.mockRestore();
  });

  it('a daily rule that began 10 years ago still gives its in-window occurrences, and nothing fails', async () => {
    const feed = calendar(vevent('daily', 'DTSTART:20161022T170000Z', 'DTEND:20161022T173000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Standup'));
    const events = await read(feed, '2026-10-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    expect(events).toHaveLength(60);
    expect(events[0]!.start.dateTime).toBe('2026-10-22T17:00:00.000Z');
  });

  it('several old daily rules together are fine: only in-window occurrences count against the feed', async () => {
    const rule = (i: number) => vevent(`d${i}`, 'DTSTART:20161022T170000Z', 'DTEND:20161022T173000Z', 'RRULE:FREQ=DAILY', `SUMMARY:R${i}`);
    const feed = calendar(...Array.from({ length: 10 }, (_, i) => rule(i)));
    const events = await read(feed, '2026-10-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    expect(events).toHaveLength(600);
  });

  it('has an event cap above 10 years of daily steps, and a feed cap of 2,000', () => {
    expect(MAX_OCCURRENCES_PER_EVENT).toBe(20_000);
    expect(MAX_OCCURRENCES_PER_FEED).toBe(2000);
    expect(MAX_STEPS_PER_FEED).toBe(300_000);
  });

  it('syncs a heavy honest feed: 30 daily events running since 2016', async () => {
    const feed = calendar(...Array.from({ length: 30 }, (_, i) =>
      vevent(`d${i}`, 'DTSTART:20160101T090000Z', 'DTEND:20160101T093000Z', 'RRULE:FREQ=DAILY', `SUMMARY:Daily ${i}`)));
    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');
    expect(events.length).toBe(30 * 7);
  });

  // The step budget is what bounds the work, so this asserts the budget, not wall time (shared CI
  // runners are several times slower than a laptop). The 60 s timeout only guards against a hang.
  it('fails a feed of 200 runaway rules from 2000 on the shared step budget', async () => {
    const feed = calendar(...Array.from({ length: 200 }, (_, i) =>
      vevent(`s${i}`, 'DTSTART:20000101T000000Z', 'RRULE:FREQ=SECONDLY', `SUMMARY:Spin ${i}`)));
    const failure = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(IcsLimitError);
    expect((failure as IcsLimitError).code).toBe('too-many-occurrences');
  }, 60_000);

  it('still shows the in-window occurrences of a daily rule from 20 years ago', async () => {
    const feed = calendar(vevent('old', 'DTSTART:20061022T170000Z', 'DTEND:20061022T173000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Old'));
    const events = await read(feed, '2026-10-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    expect(events).toHaveLength(60);
    expect(events[0]!.start.dateTime).toBe('2026-10-22T17:00:00.000Z');
  });

  it('skips a rule whose UNTIL is before the window, without walking it', async () => {
    // Would be cut short and cost steps if walked: 200 of them would exhaust the feed's budget.
    const feed = calendar(...Array.from({ length: 200 }, (_, i) =>
      vevent(`u${i}`, 'DTSTART:20000101T000000Z', 'RRULE:FREQ=SECONDLY;UNTIL=20010101T000000Z', `SUMMARY:Gone ${i}`)));
    const began = Date.now();
    const events = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z');
    expect(events).toEqual([]);
    expect(Date.now() - began).toBeLessThan(2000);
  });

  it('keeps a multi-day event whose rule ended just before the window but whose last run overlaps it', async () => {
    const feed = calendar(vevent('trip', 'DTSTART:20261020T000000Z', 'DTEND:20261024T000000Z', 'RRULE:FREQ=WEEKLY;COUNT=1;UNTIL=20261020T000000Z', 'SUMMARY:Trip'));
    const events = await read(feed, '2026-10-22T00:00:00.000Z', '2026-10-30T00:00:00.000Z');
    expect(events).toHaveLength(1);
  });

  it('fails the feed when a rule emits more than 2,000 in-window occurrences', async () => {
    const feed = calendar(vevent('every-second', 'DTSTART:20261026T000100Z', 'RRULE:FREQ=SECONDLY', 'SUMMARY:Spin'));
    const failure = await read(feed, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(IcsLimitError);
    expect((failure as IcsLimitError).code).toBe('too-many-occurrences');
    expect((failure as Error).message).not.toContain('school.example.com');
  });

  it('reads a real feed with a daily rule that began a year ago, well under the caps', async () => {
    const feed = calendar(vevent('daily', 'DTSTART:20251022T170000Z', 'DTEND:20251022T173000Z', 'RRULE:FREQ=DAILY', 'SUMMARY:Standup'));
    const events = await read(feed, '2026-10-22T00:00:00.000Z', '2026-12-21T00:00:00.000Z');
    expect(events).toHaveLength(60);
  });

  it('fails the feed when more than MAX_OCCURRENCES_PER_FEED single events fall in the window', async () => {
    const many = (n: number) =>
      calendar(...Array.from({ length: n }, (_, i) =>
        vevent(`e${i}`, 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', `SUMMARY:Event ${i}`)));
    const window = ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'] as const;

    expect(await read(many(MAX_OCCURRENCES_PER_FEED), ...window)).toHaveLength(MAX_OCCURRENCES_PER_FEED);
    const over = await read(many(MAX_OCCURRENCES_PER_FEED + 1), ...window).catch((e: unknown) => e);
    expect(over).toBeInstanceOf(IcsLimitError);
    expect((over as IcsLimitError).code).toBe('too-many-occurrences');
  });

  it('takes each feed time zones from that feed only', async () => {
    const zone = (offset: string) =>
      [
        'BEGIN:VTIMEZONE', 'TZID:Example/Zone',
        'BEGIN:STANDARD', `TZOFFSETFROM:${offset}`, `TZOFFSETTO:${offset}`, 'DTSTART:19700101T000000', 'END:STANDARD',
        'END:VTIMEZONE',
      ].join('\r\n');
    const meeting = vevent('meeting', 'DTSTART;TZID=Example/Zone:20261027T090000', 'DTEND;TZID=Example/Zone:20261027T100000');
    const window = ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'] as const;

    const ownZone = await read(calendar(zone('-0500'), meeting), ...window);
    const otherZone = await read(calendar(zone('+0200'), meeting), ...window);
    const noZone = await read(calendar(meeting), ...window); // would pick up the +0200 zone if it leaked

    expect(starts(ownZone)).toEqual(['2026-10-27T14:00:00.000Z']);
    expect(ICAL.TimezoneService.has('Example/Zone')).toBe(false); // cleared once the feed is read
    expect(starts(otherZone)).toEqual(['2026-10-27T07:00:00.000Z']);
    expect(starts(noZone)).toEqual(['2026-10-27T16:00:00.000Z']); // unknown zone: the household clock (Los Angeles, PDT)
  });

  it('asks for the feed URL it was given', async () => {
    const fetchImpl = serving(calendar());

    await fetchIcsEvents(FEED_URL, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z', fetchImpl);

    expect(vi.mocked(fetchImpl).mock.calls.map(([input]) => String(input))).toEqual([FEED_URL]);
  });

  it('returns no events for a calendar with no events', async () => {
    expect(await read(calendar(), '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z')).toEqual([]);
  });

  it.each([401, 403, 404, 410, 429, 500, 503])('throws an error with status %i that does not name the feed', async (status) => {
    const err = await fetchIcsEvents(FEED_URL, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z', serving('nope', status))
      .then(() => null, (e: unknown) => e);

    expect(err).toBeInstanceOf(IcsHttpError);
    expect((err as IcsHttpError).status).toBe(status);
    expect((err as IcsHttpError).message).not.toMatch(/school\.example\.com|abc123/);
  });

  it.each([
    ['an empty body', ''],
    ['a web page', '<html><body>Please sign in</body></html>'],
    ['a body that is not a calendar', 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alex\r\nEND:VCARD'],
  ])('rejects %s instead of reading it as an empty calendar', async (_name, body) => {
    // An empty list would delete every cached event, so a reply that is not iCalendar must fail.
    await expect(read(body, '2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z')).rejects.toThrow();
  });
});

describe('fetchIcsEvents: scheme', () => {
  const TINY = calendar(vevent('x', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:X'));
  const window = ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'] as const;

  it.each(['http://school.example.com/a.ics', 'ftp://school.example.com/a.ics', 'file:///etc/passwd', 'data:text/calendar,x', 'school.example.com/a.ics'])(
    'refuses %s without making a request',
    async (url) => {
      const fetchImpl = serving(TINY);
      const failure = await fetchIcsEvents(url, ...window, fetchImpl).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(IcsLimitError);
      expect((failure as IcsLimitError).code).toBe('scheme');
      expect((failure as Error).message).not.toContain('school.example.com');
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('reads a webcal:// address as https://, which is what is requested', async () => {
    const fetchImpl = serving(TINY);
    const events = await fetchIcsEvents('webcal://school.example.com/a.ics?k=1', ...window, fetchImpl);
    expect(events).toHaveLength(1);
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe('https://school.example.com/a.ics?k=1');
  });

  it('refuses an answer that a redirect carried to plain http', async () => {
    const downgraded = vi.fn(async () => {
      const res = new Response(TINY, { status: 200 });
      Object.defineProperty(res, 'url', { value: 'http://school.example.com/a.ics' });
      return res;
    });
    await expect(fetchIcsEvents(FEED_URL, ...window, downgraded)).rejects.toMatchObject({ name: 'IcsLimitError', code: 'scheme' });
    const kept = vi.fn(async () => {
      const res = new Response(TINY, { status: 200 });
      Object.defineProperty(res, 'url', { value: 'https://cdn.example.com/a.ics' });
      return res;
    });
    expect(await fetchIcsEvents(FEED_URL, ...window, kept)).toHaveLength(1);
  });

  describe('icsSourceUrl', () => {
    it.each([
      ['https://example.com/a.ics', 'https://example.com/a.ics'],
      ['  https://example.com/a.ics  ', 'https://example.com/a.ics'],
      ['webcal://example.com/a.ics', 'https://example.com/a.ics'],
    ])('%s is %s', (typed, expected) => expect(icsSourceUrl(typed)).toBe(expected));

    it.each(['http://example.com', 'https://', 'https:example.com', 'https:\\example.com', 'webcal:example.com', '', 'javascript:alert(1)', 'https://exa mple.com/'])(
      '%j is not a feed address',
      (typed) => expect(icsSourceUrl(typed)).toBeNull(),
    );
  });
});

describe('fetchIcsEvents: size', () => {
  const window = ['2026-10-26T00:00:00.000Z', '2026-11-02T00:00:00.000Z'] as const;
  const TINY = calendar(vevent('x', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:X'));

  /** A body of `bytes` bytes (as a stream, so none of it is held at once) that records how much was pulled. */
  function streamOf(bytes: number, head = '') {
    const state = { pulled: 0, cancelled: false };
    const CHUNK = 64 * 1024;
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 0 && head) {
          controller.enqueue(new TextEncoder().encode(head));
          sent += head.length;
          state.pulled += head.length;
          return;
        }
        const n = Math.min(CHUNK, bytes - sent);
        if (n <= 0) return controller.close();
        controller.enqueue(new Uint8Array(n).fill(32));
        sent += n;
        state.pulled += n;
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return { body, state };
  }

  it('refuses a Content-Length over 5 MB, and gives the body up unread', async () => {
    const { body, state } = streamOf(10);
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200, headers: { 'content-length': String(MAX_FEED_BYTES + 1) } }));
    const failure = await fetchIcsEvents(FEED_URL, ...window, fetchImpl).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(IcsLimitError);
    expect((failure as IcsLimitError).code).toBe('too-large');
    expect(state.cancelled).toBe(true); // given up on, not read through
  });

  it('cuts off a stream that is longer than it said, or that says nothing, at 5 MB', async () => {
    for (const headers of [{}, { 'content-length': '100' }] as const) {
      const { body, state } = streamOf(MAX_FEED_BYTES * 4, 'BEGIN:VCALENDAR\r\n');
      const fetchImpl = vi.fn(async () => new Response(body, { status: 200, headers }));
      await expect(fetchIcsEvents(FEED_URL, ...window, fetchImpl)).rejects.toMatchObject({ name: 'IcsLimitError', code: 'too-large' });
      expect(state.cancelled).toBe(true);
      expect(state.pulled).toBeLessThanOrEqual(MAX_FEED_BYTES + 128 * 1024); // stopped within a chunk or two of the cap
    }
  });

  it('accepts a feed of exactly 5 MB (padding after END:VCALENDAR is allowed)', async () => {
    const pad = ' '.repeat(MAX_FEED_BYTES - TINY.length - 2);
    const text = `${TINY}\r\n${pad}`;
    expect(new TextEncoder().encode(text).byteLength).toBe(MAX_FEED_BYTES);
    const fetchImpl = vi.fn(async () => new Response(text, { status: 200, headers: { 'content-length': String(MAX_FEED_BYTES) } }));
    expect(await fetchIcsEvents(FEED_URL, ...window, fetchImpl)).toHaveLength(1);
  });

  it('refuses a feed of one byte over', async () => {
    const text = `${TINY}\r\n${' '.repeat(MAX_FEED_BYTES - TINY.length - 1)}`;
    expect(new TextEncoder().encode(text).byteLength).toBe(MAX_FEED_BYTES + 1);
    await expect(fetchIcsEvents(FEED_URL, ...window, serving(text))).rejects.toMatchObject({ code: 'too-large' });
  });

  it('counts bytes, not characters: multi-byte text over the cap is refused', async () => {
    const text = '\u00e9'.repeat(MAX_FEED_BYTES / 2 + 1);
    await expect(fetchIcsEvents(FEED_URL, ...window, serving(text))).rejects.toMatchObject({ code: 'too-large' });
  });

  it('decodes a normal reply as UTF-8', async () => {
    const feed = calendar(vevent('x', 'DTSTART:20261027T170000Z', 'DTEND:20261027T180000Z', 'SUMMARY:Caf\u00e9 night'));
    const events = await fetchIcsEvents(FEED_URL, ...window, serving(feed));
    expect(events[0]!.summary).toBe('Caf\u00e9 night');
  });
});
