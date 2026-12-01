import { describe, expect, it } from 'vitest';
import type { Note } from '@shared/types';
import { forFridge, withOverrides } from '../../web/display/logic/notes';

const NOW = Date.parse('2026-10-22T14:05:00Z');
const HOUR = 3_600_000;
const NOW_ISO = new Date(NOW).toISOString();

/** A note Sam stuck up `hoursAgo` hours ago. */
const note = (id: string, hoursAgo: number, extra: Partial<Note> = {}): Note => ({
  id, text: `Note ${id}`, author: 'Sam', createdAt: new Date(NOW - hoursAgo * HOUR).toISOString(), doneAt: null, doneBy: null, ...extra,
});
const ids = (notes: Note[]) => notes.map((n) => n.id);

describe('forFridge', () => {
  it('puts new notes first, then done ones, each newest first', () => {
    const notes = [
      note('t-3h', 3),
      note('t-2h', 2, { doneAt: new Date(NOW - HOUR).toISOString(), doneBy: 'alex' }),
      note('t-1h', 1),
    ];
    expect(ids(forFridge(notes))).toEqual(['t-1h', 't-3h', 't-2h']);
  });

  it('keeps the given order for notes stuck up at the same time, and leaves its input alone', () => {
    const notes = [note('a', 1), note('b', 1), note('c', 1)];
    expect(ids(forFridge(notes))).toEqual(['a', 'b', 'c']);
    expect(ids(forFridge([...notes].reverse()))).toEqual(['c', 'b', 'a']);
    expect(ids(notes)).toEqual(['a', 'b', 'c']);
  });

  it('places a note given in sortAs by the done-ness given there instead of its own', () => {
    const doneAt = new Date(NOW - HOUR).toISOString();
    const notes = [note('ticked', 1, { doneAt, doneBy: null }), note('open', 2), note('unticked', 3), note('done', 4, { doneAt, doneBy: 'alex' })];
    expect(ids(forFridge(notes))).toEqual(['open', 'unticked', 'ticked', 'done']);
    expect(ids(forFridge(notes, new Map([['ticked', false], ['unticked', true]])))).toEqual(['ticked', 'open', 'unticked', 'done']);
  });
});

describe('withOverrides', () => {
  const doneAt = new Date(NOW - HOUR).toISOString();

  it('flips one note each way and leaves the others alone', () => {
    const fresh = note('n1', 1);
    const done = note('n2', 2, { doneAt, doneBy: 'alex' });
    const other = note('n3', 3);
    const out = withOverrides([fresh, done, other], new Map([['n1', true], ['n2', false]]), NOW_ISO);

    expect(out[0]).toEqual({ ...fresh, doneAt: NOW_ISO });
    expect(out[1]).toEqual({ ...done, doneAt: null, doneBy: null });
    expect(out[2]).toBe(other);
  });

  it('keeps the time a note was done when it is already done', () => {
    const done = note('n1', 1, { doneAt, doneBy: 'alex' });
    expect(withOverrides([done], new Map([['n1', true]]), NOW_ISO)).toEqual([done]);
  });
});
