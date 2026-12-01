import { describe, expect, it } from 'vitest';
import {
  NoFamilyCalendarError,
  NoWritableCalendarError,
  createCalendar,
  createNote,
  createPerson,
  deleteCalendar,
  deleteNote,
  deletePerson,
  familyCalendar,
  getCalendar,
  getNote,
  getNotesRev,
  getPerson,
  listCalendars,
  listNotes,
  listVisibleNotes,
  listPeople,
  markNoteDone,
  markNoteUndone,
  updateCalendar,
  updatePerson,
  writableCalendar,
} from '../src/db/repos';
import { eventFromDb } from '../src/db/rows';
import { makeD1 } from './helpers/d1';

const alex = { id: 'p-alex', name: 'Alex', initial: 'A', color: '#e63946' };
const sam = { id: 'p-sam', name: 'Sam', initial: 'S', color: '#457b9d' };

const family = {
  id: 'cal-family', kind: 'google', source: 'family@example.com', label: 'Family', writable: 1,
} as const;
const personal = { id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex' } as const;

describe('people', () => {
  it('people CRUD round-trips', async () => {
    const db = makeD1();

    const created = await createPerson(db, alex);
    expect(created).toEqual({ ...alex, sort: 0 });
    expect(await getPerson(db, alex.id)).toEqual(created);

    await createPerson(db, { ...sam, sort: 1 });
    expect((await listPeople(db)).map((p) => p.id)).toEqual(['p-alex', 'p-sam']);

    const renamed = await updatePerson(db, alex.id, { name: 'Alexandra', initial: 'AL', sort: 5 });
    expect(renamed).toEqual({ ...alex, name: 'Alexandra', initial: 'AL', sort: 5 });
    expect(await getPerson(db, alex.id)).toEqual(renamed);
    expect((await listPeople(db)).map((p) => p.id)).toEqual(['p-sam', 'p-alex']);

    expect(await deletePerson(db, alex.id)).toBe(true);
    expect(await getPerson(db, alex.id)).toBeNull();
    expect(await deletePerson(db, alex.id)).toBe(false);
    expect((await listPeople(db)).map((p) => p.id)).toEqual(['p-sam']);
  });

  it('lists people by sort, then name', async () => {
    const db = makeD1();
    await createPerson(db, { ...sam, sort: 0 });
    await createPerson(db, { ...alex, sort: 0 });
    await createPerson(db, { id: 'p-first', name: 'Zed', initial: 'Z', color: '#2a9d8f', sort: -1 });

    expect((await listPeople(db)).map((p) => p.name)).toEqual(['Zed', 'Alex', 'Sam']);
  });

  it('an empty update changes nothing, and a missing person is null', async () => {
    const db = makeD1();
    await createPerson(db, alex);

    expect(await updatePerson(db, alex.id, {})).toEqual({ ...alex, sort: 0 });
    expect(await updatePerson(db, 'nobody', { name: 'X' })).toBeNull();
    expect(await updatePerson(db, 'nobody', {})).toBeNull();
  });

  it('refuses a duplicate id', async () => {
    const db = makeD1();
    await createPerson(db, alex);
    await expect(createPerson(db, alex)).rejects.toThrow();
  });
});

describe('calendars', () => {
  it('calendars CRUD round-trips with the schema defaults', async () => {
    const db = makeD1();
    await createPerson(db, alex);

    const created = await createCalendar(db, { ...personal, personId: alex.id });
    expect(created).toEqual({
      id: 'cal-alex', kind: 'google', source: 'alex@example.com', label: 'Alex', personId: 'p-alex',
      role: 'events', writable: 0, displayMode: 'full',
      lastOkAt: null, failingSince: null, lastError: null,
    });
    expect(await getCalendar(db, 'cal-alex')).toEqual(created);

    await createCalendar(db, { id: 'cal-holidays', kind: 'ics', source: 'https://example.com/h.ics', label: 'Holidays' });
    expect((await listCalendars(db)).map((c) => c.id)).toEqual(['cal-alex', 'cal-holidays']);
    expect((await getCalendar(db, 'cal-holidays'))?.personId).toBeNull();

    const updated = await updateCalendar(db, 'cal-alex', { displayMode: 'busy', label: 'Alex (busy)' });
    expect(updated).toEqual({ ...created, displayMode: 'busy', label: 'Alex (busy)' });

    expect(await deleteCalendar(db, 'cal-alex')).toBe(true);
    expect(await getCalendar(db, 'cal-alex')).toBeNull();
    expect(await deleteCalendar(db, 'cal-alex')).toBe(false);
  });

  it('records sync status, and clears it with null', async () => {
    const db = makeD1();
    await createCalendar(db, personal);

    const failing = await updateCalendar(db, 'cal-alex', {
      failingSince: '2026-10-22T10:00:00.000Z', lastError: 'HTTP 403',
    });
    expect(failing).toMatchObject({ failingSince: '2026-10-22T10:00:00.000Z', lastError: 'HTTP 403' });

    const ok = await updateCalendar(db, 'cal-alex', {
      lastOkAt: '2026-10-22T10:05:00.000Z', failingSince: null, lastError: null,
    });
    expect(ok).toMatchObject({ lastOkAt: '2026-10-22T10:05:00.000Z', failingSince: null, lastError: null });
  });

  it('the schema rejects a bad kind, role, display mode or person', async () => {
    const db = makeD1();
    await expect(createCalendar(db, { ...personal, kind: 'webcal' as 'ics' })).rejects.toThrow();
    await expect(createCalendar(db, { ...personal, role: 'other' as 'events' })).rejects.toThrow();
    await expect(createCalendar(db, { ...personal, displayMode: 'lite' as 'full' })).rejects.toThrow();
    await expect(createCalendar(db, { ...personal, personId: 'nobody' })).rejects.toThrow();
    expect(await listCalendars(db)).toEqual([]);
  });

  it('deleting a person nulls calendars.person_id', async () => {
    const db = makeD1();
    await createPerson(db, alex);
    await createCalendar(db, { ...personal, personId: alex.id });
    const personIdOf = () =>
      db.prepare('SELECT person_id FROM calendars WHERE id = ?').bind('cal-alex').first('person_id');
    expect(await personIdOf()).toBe('p-alex');

    await deletePerson(db, alex.id);

    expect(await personIdOf()).toBeNull();
    expect(await getCalendar(db, 'cal-alex')).toMatchObject({ id: 'cal-alex', personId: null });
  });

  it('deleting a calendar deletes its events, and eventFromDb reads them', async () => {
    const db = makeD1();
    await createCalendar(db, personal);
    await db.prepare(
      `INSERT INTO events (calendar_id, event_id, start, end, all_day, title, busy, people, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind('cal-alex', 'e1', '2026-10-22', '2026-10-23', 1, 'Picnic', 0, '["p-alex","p-sam"]', '2026-10-22T10:00:00.000Z').run();
    const raw = () => db.prepare('SELECT * FROM events').first<Record<string, unknown>>();

    expect(eventFromDb((await raw())!)).toEqual({
      calendarId: 'cal-alex', eventId: 'e1', start: '2026-10-22', end: '2026-10-23', allDay: 1,
      title: 'Picnic', location: null, busy: 0, people: ['p-alex', 'p-sam'], pending: 0,
      updatedAt: '2026-10-22T10:00:00.000Z',
    });

    await deleteCalendar(db, 'cal-alex');
    expect(await raw()).toBeNull();
  });
});

describe('familyCalendar', () => {
  it('familyCalendar throws when none or more than one is writable', async () => {
    const db = makeD1();

    // No calendars at all.
    await expect(familyCalendar(db)).rejects.toBeInstanceOf(NoFamilyCalendarError);
    await expect(familyCalendar(db)).rejects.toMatchObject({ reason: 'none' });

    // Calendars exist, but none is writable with role 'events'.
    await createCalendar(db, personal);
    await createCalendar(db, { ...family, id: 'cal-filming', role: 'filming' });
    await expect(familyCalendar(db)).rejects.toMatchObject({ reason: 'none' });

    // Exactly one: that is the Family calendar, whatever else exists.
    await createCalendar(db, family);
    expect(await familyCalendar(db)).toMatchObject({ id: 'cal-family', writable: 1, role: 'events' });

    // Two writable events calendars is ambiguous.
    await createCalendar(db, { ...family, id: 'cal-second', source: 'second@example.com' });
    await expect(familyCalendar(db)).rejects.toBeInstanceOf(NoFamilyCalendarError);
    await expect(familyCalendar(db)).rejects.toMatchObject({ reason: 'multiple' });
  });

  it('the error names no calendar', async () => {
    const db = makeD1();
    await createCalendar(db, family);
    await createCalendar(db, { ...family, id: 'cal-second', source: 'second@example.com' });

    const error = await familyCalendar(db).then(() => new Error('did not throw'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(NoFamilyCalendarError);
    expect(error.message).not.toMatch(/example\.com|cal-/);
  });
});

describe('writableCalendar', () => {
  const filming = { ...family, id: 'cal-filming', source: 'filming@example.com', label: 'Filming', role: 'filming' } as const;

  it('finds the single writable Google calendar of the role asked for', async () => {
    const db = makeD1();
    await createCalendar(db, family);
    await createCalendar(db, filming);
    await createCalendar(db, personal);

    expect(await writableCalendar(db, 'events')).toMatchObject({ id: 'cal-family', role: 'events' });
    expect(await writableCalendar(db, 'filming')).toMatchObject({ id: 'cal-filming', role: 'filming' });
  });

  it('never picks a read-only calendar or one that is not Google', async () => {
    const db = makeD1();
    await createCalendar(db, { ...family, writable: 0 });
    await createCalendar(db, { ...filming, kind: 'ics' });

    await expect(writableCalendar(db, 'events')).rejects.toMatchObject({ role: 'events', reason: 'none' });
    await expect(writableCalendar(db, 'filming')).rejects.toMatchObject({ role: 'filming', reason: 'none' });
  });

  it('familyCalendar ignores a writable ICS calendar too', async () => {
    const db = makeD1();
    await createCalendar(db, { ...family, kind: 'ics' });

    await expect(familyCalendar(db)).rejects.toMatchObject({ reason: 'none' });
  });

  it('throws NoWritableCalendarError, naming the role and no calendar', async () => {
    const db = makeD1();
    await createCalendar(db, filming);
    await createCalendar(db, { ...filming, id: 'cal-second', source: 'second@example.com' });

    const error = await writableCalendar(db, 'filming').then(() => new Error('did not throw'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(NoWritableCalendarError);
    expect(error).not.toBeInstanceOf(NoFamilyCalendarError);
    expect(error).toMatchObject({ role: 'filming', reason: 'multiple' });
    expect(error.message).toBe('More than one writable filming calendar is configured');
    expect(error.message).not.toMatch(/example\.com|cal-/);
  });

  it('the events role throws NoFamilyCalendarError, which is a NoWritableCalendarError', async () => {
    const db = makeD1();

    const error = await writableCalendar(db, 'events').then(() => new Error('did not throw'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(NoFamilyCalendarError);
    expect(error).toBeInstanceOf(NoWritableCalendarError);
  });
});

describe('notes', () => {
  const note = { id: 'n1', text: 'Dentist at 3', author: 'alex', createdAt: '2026-10-22T10:00:00.000Z' };

  it('notes CRUD round-trips', async () => {
    const db = makeD1();

    const created = await createNote(db, note);
    expect(created).toEqual({ ...note, expiresAt: null, dismissedAt: null, doneAt: null, doneBy: null });
    expect(await getNote(db, 'n1')).toEqual(created);

    expect(await deleteNote(db, 'n1')).toBe(true);
    expect(await getNote(db, 'n1')).toBeNull();
    expect(await deleteNote(db, 'n1')).toBe(false);
  });

  it('counts every change to the notes in the notes revision', async () => {
    const db = makeD1();
    expect(await getNotesRev(db)).toBe(0);

    await createNote(db, note);
    expect(await getNotesRev(db)).toBe(1);
    await markNoteDone(db, 'n1', { nowMs: Date.parse('2026-10-22T11:00:00.000Z'), by: null });
    expect(await getNotesRev(db)).toBe(2);
    await deleteNote(db, 'n1');
    expect(await getNotesRev(db)).toBe(3);
  });

  it('leaves the notes revision alone when no note changed', async () => {
    const db = makeD1();
    await createNote(db, note);

    expect(await markNoteDone(db, 'missing', { nowMs: Date.now(), by: null })).toBe('not-visible');
    expect(await deleteNote(db, 'missing')).toBe(false);
    expect(await getNotesRev(db)).toBe(1);
  });

  it('stores an expiry, and lists newest first', async () => {
    const db = makeD1();
    await createNote(db, note);
    const later = await createNote(db, {
      ...note, id: 'n2', text: 'Pick up Sam', createdAt: '2026-10-22T12:00:00.000Z', expiresAt: '2026-10-23T12:00:00.000Z',
    });

    expect(later.expiresAt).toBe('2026-10-23T12:00:00.000Z');
    expect((await listNotes(db)).map((n) => n.id)).toEqual(['n2', 'n1']);
  });
});

describe('note done and undone', () => {
  const T0 = Date.parse('2026-10-22T12:00:00.000Z');
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const make = (db: D1Database, id: string, over: { createdAt?: number; expiresAt?: number } = {}) =>
    createNote(db, {
      id, text: `note ${id}`, author: 'alex', createdAt: iso(over.createdAt ?? T0 - HOUR),
      expiresAt: over.expiresAt === undefined ? null : iso(over.expiresAt),
    });
  const setDone = (db: D1Database, id: string, at: number) =>
    db.prepare('UPDATE notes SET done_at = ? WHERE id = ?').bind(iso(at), id).run();
  const setDismissed = (db: D1Database, id: string) =>
    db.prepare('UPDATE notes SET dismissed_at = ? WHERE id = ?').bind(iso(T0 - 1), id).run();

  it('marks a note done once, then only fills in who did it', async () => {
    const db = makeD1();
    await make(db, 'n1');
    const rev = await getNotesRev(db);

    expect(await markNoteDone(db, 'n1', { nowMs: T0, by: null })).toBe('changed');
    expect(await getNote(db, 'n1')).toMatchObject({ doneAt: iso(T0), doneBy: null });
    expect(await getNotesRev(db)).toBe(rev + 1);

    expect(await markNoteDone(db, 'n1', { nowMs: T0 + 60_000, by: 'alex' })).toBe('changed');
    expect(await getNote(db, 'n1')).toMatchObject({ doneAt: iso(T0), doneBy: 'alex' });
    expect(await getNotesRev(db)).toBe(rev + 2);

    expect(await markNoteDone(db, 'n1', { nowMs: T0 + 120_000, by: 'sam' })).toBe('unchanged');
    expect(await getNote(db, 'n1')).toMatchObject({ doneAt: iso(T0), doneBy: 'alex' });
    expect(await getNotesRev(db)).toBe(rev + 2);
  });

  it('undoes a done note, keeping a live expiry', async () => {
    const db = makeD1();
    await make(db, 'n1', { expiresAt: T0 + HOUR });
    await markNoteDone(db, 'n1', { nowMs: T0, by: 'alex' });
    const rev = await getNotesRev(db);

    expect(await markNoteUndone(db, 'n1', T0)).toBe('changed');
    expect(await getNote(db, 'n1')).toMatchObject({ doneAt: null, doneBy: null, expiresAt: iso(T0 + HOUR) });
    expect(await getNotesRev(db)).toBe(rev + 1);
  });

  it('undoing a note past its expiry gives it 24 more hours', async () => {
    const db = makeD1();
    await make(db, 'n1', { expiresAt: T0 - HOUR });
    await setDone(db, 'n1', T0 - 30 * 60_000);

    expect(await markNoteUndone(db, 'n1', T0)).toBe('changed');
    expect(await getNote(db, 'n1')).toMatchObject({ doneAt: null, doneBy: null, expiresAt: iso(T0 + 24 * HOUR) });
  });

  it('undoing a note that is not done changes nothing', async () => {
    const db = makeD1();
    await make(db, 'n1');
    const rev = await getNotesRev(db);

    expect(await markNoteUndone(db, 'n1', T0)).toBe('unchanged');
    expect(await getNotesRev(db)).toBe(rev);
  });

  it('refuses a note that is not showing, and leaves it and the revision alone', async () => {
    const db = makeD1();
    await make(db, 'expired', { expiresAt: T0 - 1 });
    await make(db, 'old-done');
    await setDone(db, 'old-done', T0 - 25 * HOUR);
    await make(db, 'dismissed');
    await setDismissed(db, 'dismissed');
    const before = await listNotes(db);
    const rev = await getNotesRev(db);

    expect(await markNoteDone(db, 'expired', { nowMs: T0, by: 'alex' })).toBe('not-visible');
    for (const id of ['old-done', 'dismissed', 'missing']) {
      expect(await markNoteDone(db, id, { nowMs: T0, by: 'alex' }), `done ${id}`).toBe('not-visible');
      expect(await markNoteUndone(db, id, T0), `undone ${id}`).toBe('not-visible');
    }

    expect(await listNotes(db)).toEqual(before);
    expect(await getNotesRev(db)).toBe(rev);
  });

  it('lists the visible notes: new first, then done, each newest first, skipping the rest', async () => {
    const db = makeD1();
    await make(db, 'a', { createdAt: T0 - 3 * HOUR });
    await make(db, 'b', { createdAt: T0 - HOUR });
    await make(db, 'c', { createdAt: T0 - 2 * HOUR, expiresAt: T0 - 22 * HOUR });
    await setDone(db, 'c', T0 - 23 * HOUR);
    await make(db, 'd');
    await setDone(db, 'd', T0 - 25 * HOUR);
    await make(db, 'e', { expiresAt: T0 - 1 });

    expect((await listVisibleNotes(db, T0)).map((n) => n.id)).toEqual(['b', 'a', 'c']);
  });

  it('lists at most 100 visible notes, newest first', async () => {
    const db = makeD1();
    const at = (i: number) => T0 - 1_000_000 + i * 1000;
    for (let i = 0; i < 101; i++) await make(db, `n${String(i).padStart(3, '0')}`, { createdAt: at(i) });

    const visible = await listVisibleNotes(db, T0);
    expect(visible).toHaveLength(100);
    expect(visible[0]!.id).toBe('n100');
    expect(visible[99]!.id).toBe('n001');
  });
});
