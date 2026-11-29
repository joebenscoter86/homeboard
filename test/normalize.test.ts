import { describe, expect, it } from 'vitest';
import type { CalendarRow } from '../src/db/rows';
import type { GEvent } from '../src/google/calendar';
import { normalizeEvent } from '../src/sync/normalize';
import { localDate } from '../src/time/tz';

const NOW = '2026-10-22T18:00:00.000Z';

const cal = (over: Partial<CalendarRow> = {}): CalendarRow => ({
  id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: 'p-alex',
  role: 'events', writable: 0, displayMode: 'full', lastOkAt: null, failingSince: null, lastError: null,
  ...over,
});

const timed = (over: Partial<GEvent> = {}): GEvent => ({
  id: 'ev-1',
  status: 'confirmed',
  summary: 'Dentist',
  location: '12 Main St',
  start: { dateTime: '2026-10-23T09:00:00-07:00' },
  end: { dateTime: '2026-10-23T10:00:00-07:00' },
  ...over,
});

describe('normalizeEvent', () => {
  it('maps a plain timed event, storing instants as UTC ISO strings', () => {
    expect(normalizeEvent(timed(), cal(), NOW)).toEqual({
      calendarId: 'cal-alex',
      eventId: 'ev-1',
      start: '2026-10-23T16:00:00.000Z',
      end: '2026-10-23T17:00:00.000Z',
      allDay: 0,
      title: 'Dentist',
      location: '12 Main St',
      busy: 0,
      people: ['p-alex'],
      pending: 0,
      updatedAt: NOW,
    });
  });

  it('private event becomes busy without title or location', () => {
    for (const visibility of ['private', 'confidential'] as const) {
      const row = normalizeEvent(timed({ visibility }), cal(), NOW)!;
      expect(row.busy).toBe(1);
      expect(row.title).toBeNull();
      expect(row.location).toBeNull();
      expect(row.start).toBe('2026-10-23T16:00:00.000Z'); // still placed on the calendar
    }
  });

  it('an event without a title becomes busy', () => {
    for (const summary of [undefined, '', '   ']) {
      const row = normalizeEvent(timed({ summary }), cal(), NOW)!;
      expect(row.busy).toBe(1);
      expect(row.title).toBeNull();
      expect(row.location).toBeNull();
    }
  });

  it('busy-mode calendar masks titles', () => {
    const row = normalizeEvent(timed(), cal({ displayMode: 'busy' }), NOW)!;
    expect(row.busy).toBe(1);
    expect(row.title).toBeNull();
    expect(row.location).toBeNull();
  });

  describe('invitations', () => {
    const invited = (self: 'needsAction' | 'declined' | 'tentative' | 'accepted', others: GEvent['attendees'] = []): Partial<GEvent> => ({
      attendees: [...others, { self: true, responseStatus: self }],
    });

    it('drops an event the calendar owner declined', () => {
      expect(normalizeEvent(timed(invited('declined')), cal(), NOW)).toBeNull();
    });

    it('drops it for an all-day event too', () => {
      const allDay = timed({ start: { date: '2026-10-23' }, end: { date: '2026-10-24' }, ...invited('declined') });
      expect(normalizeEvent(allDay, cal(), NOW)).toBeNull();
    });

    it('shows an invitation not yet answered as Busy: no title, no location, the time still taken', () => {
      const row = normalizeEvent(timed(invited('needsAction')), cal(), NOW)!;
      expect(row.busy).toBe(1);
      expect(row.title).toBeNull();
      expect(row.location).toBeNull();
      expect(row.start).toBe('2026-10-23T16:00:00.000Z');
      expect(row.end).toBe('2026-10-23T17:00:00.000Z');
    });

    it.each(['accepted', 'tentative'] as const)('shows %s as any event', (answer) => {
      const row = normalizeEvent(timed(invited(answer)), cal(), NOW)!;
      expect(row.busy).toBe(0);
      expect(row.title).toBe('Dentist');
      expect(row.location).toBe('12 Main St');
    });

    it('goes by the attendee marked self, not by the others on the list', () => {
      const others = [
        { responseStatus: 'declined' as const },
        { responseStatus: 'needsAction' as const, self: false },
      ];
      expect(normalizeEvent(timed(invited('accepted', others)), cal(), NOW)!.title).toBe('Dentist');
      expect(normalizeEvent(timed({ attendees: others }), cal(), NOW)!.title).toBe('Dentist');
      expect(normalizeEvent(timed(invited('declined', [{ responseStatus: 'accepted' }])), cal(), NOW)).toBeNull();
    });

    it('treats an event with no invitation, or an empty list, as before', () => {
      expect(normalizeEvent(timed({ attendees: [] }), cal(), NOW)!.title).toBe('Dentist');
      expect(normalizeEvent(timed(), cal(), NOW)!.busy).toBe(0);
    });

    it('a declined event is dropped even on a busy calendar, and a hidden one stays dropped', () => {
      expect(normalizeEvent(timed(invited('declined')), cal({ displayMode: 'busy' }), NOW)).toBeNull();
      expect(normalizeEvent(timed(invited('accepted')), cal({ displayMode: 'hidden' }), NOW)).toBeNull();
    });
  });

  it('hidden calendar returns null', () => {
    expect(normalizeEvent(timed(), cal({ displayMode: 'hidden' }), NOW)).toBeNull();
  });

  it('cancelled returns null', () => {
    expect(normalizeEvent(timed({ status: 'cancelled' }), cal(), NOW)).toBeNull();
  });

  it('keeps tentative events', () => {
    expect(normalizeEvent(timed({ status: 'tentative' }), cal(), NOW)).not.toBeNull();
  });

  it('people from extended properties', () => {
    const g = timed({ extendedProperties: { private: { homeboardPeople: 'p-alex, p-sam,,' } } });
    expect(normalizeEvent(g, cal(), NOW)!.people).toEqual(['p-alex', 'p-sam']);
  });

  it('people fall back to the calendar person, or nobody', () => {
    const blank = timed({ extendedProperties: { private: { homeboardPeople: ' , ' } } });
    expect(normalizeEvent(blank, cal(), NOW)!.people).toEqual(['p-alex']);
    expect(normalizeEvent(timed(), cal({ personId: 'p-sam' }), NOW)!.people).toEqual(['p-sam']);
    expect(normalizeEvent(timed(), cal({ personId: null }), NOW)!.people).toEqual([]);
  });

  it('all-day keeps date-only end', () => {
    const g = timed({ start: { date: '2026-11-01' }, end: { date: '2026-11-02' } });
    const row = normalizeEvent(g, cal(), NOW)!;
    expect(row.allDay).toBe(1);
    expect(row.start).toBe('2026-11-01');
    expect(row.end).toBe('2026-11-02'); // exclusive: the event is on the 1st only
  });

  it('a three-day all-day event keeps its exclusive end', () => {
    const g = timed({ start: { date: '2026-10-30' }, end: { date: '2026-11-02' } });
    const row = normalizeEvent(g, cal(), NOW)!;
    expect([row.start, row.end]).toEqual(['2026-10-30', '2026-11-02']);
  });

  it('events on the day DST ends land on the right local day and instant', () => {
    const first = normalizeEvent(
      timed({ start: { dateTime: '2026-11-01T01:30:00-07:00' }, end: { dateTime: '2026-11-01T02:30:00-07:00' } }),
      cal(), NOW,
    )!;
    const second = normalizeEvent(
      timed({ start: { dateTime: '2026-11-01T01:30:00-08:00' }, end: { dateTime: '2026-11-01T02:30:00-08:00' } }),
      cal(), NOW,
    )!;
    expect(first.start).toBe('2026-11-01T08:30:00.000Z');
    expect(second.start).toBe('2026-11-01T09:30:00.000Z');
    expect(localDate(Date.parse(first.start), 'America/Los_Angeles')).toBe('2026-11-01');
    expect(localDate(Date.parse(second.start), 'America/Los_Angeles')).toBe('2026-11-01');
  });

  it('reads a time with no UTC offset in the event time zone', () => {
    const g = timed({
      start: { dateTime: '2026-11-01T01:30:00', timeZone: 'America/Los_Angeles' },
      end: { dateTime: '2026-11-01T02:30:00', timeZone: 'America/Los_Angeles' },
    });
    const row = normalizeEvent(g, cal(), NOW)!;
    expect([row.start, row.end]).toEqual(['2026-11-01T08:30:00.000Z', '2026-11-01T10:30:00.000Z']);
  });

  it('returns null for an event it cannot place, rather than throwing', () => {
    expect(normalizeEvent(timed({ start: {} }), cal(), NOW)).toBeNull();
    expect(normalizeEvent(timed({ end: { dateTime: 'not a time' } }), cal(), NOW)).toBeNull();
    const unknownZone = timed({
      start: { dateTime: '2026-11-01T01:30:00', timeZone: 'Eastern Standard Time' },
      end: { dateTime: '2026-11-01T02:30:00', timeZone: 'Eastern Standard Time' },
    });
    expect(normalizeEvent(unknownZone, cal(), NOW)).toBeNull(); // one odd event must not fail the calendar
  });
});
