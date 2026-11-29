// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, DisplayState } from '@shared/types';
import { DisplayContext } from '../../web/display/context';
import { NightClock } from '../../web/display/views/NightClock';
import { makeState } from './display-fixtures';

// Thursday 2026-10-22, 23:05 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-23T06:05:00Z');

let nowMs = NOW;
const clock = { now: () => nowMs, update() {}, isLive: () => true };
const poller = { start() {}, stop() {}, pokeNow() {}, lastGoodAt: () => null };

let seq = 0;
const event = (extra: Partial<AgendaEvent>): AgendaEvent => ({
  id: `e${++seq}`, title: 'Event', start: '2026-10-23T16:00:00Z', end: '2026-10-23T17:00:00Z', allDay: false,
  location: null, people: [], busy: false, pending: false, ...extra,
});

function renderNight(events: AgendaEvent[], at = NOW) {
  nowMs = at;
  const state: DisplayState = makeState({ events });
  return render(
    <DisplayContext.Provider value={{ state, clock, poller }}>
      <NightClock />
    </DisplayContext.Provider>,
  );
}
const text = (selector: string) => document.querySelector(selector)?.textContent ?? null;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NightClock', () => {
  it('shows the time on the server clock, small and dim', () => {
    renderNight([]);
    expect(text('.night-time')).toBe('11:05pm');
  });

  it("shows tomorrow's first event with its time", () => {
    // Friday 2026-10-23 in Los Angeles: 08:00 and 12:00.
    renderNight([
      event({ title: 'Lunch', start: '2026-10-23T19:00:00Z', end: '2026-10-23T20:00:00Z' }),
      event({ title: 'Farmers market', start: '2026-10-23T15:00:00Z', end: '2026-10-23T16:00:00Z' }),
      event({ title: 'Dentist today', start: '2026-10-22T22:00:00Z', end: '2026-10-22T23:00:00Z' }),
    ]);
    expect(text('.night-next')).toBe('Tomorrow8:00am Farmers market');
    expect(document.querySelector('.night-next')!.textContent).not.toContain('Lunch');
  });

  it('says Busy for an event whose title the server hid', () => {
    renderNight([event({ title: null, busy: true })]);
    expect(text('.night-next')).toContain('Busy');
  });

  it('shows an all-day event when nothing tomorrow has a time', () => {
    renderNight([event({ title: 'Mom visiting', allDay: true, start: '2026-10-23', end: '2026-10-24' })]);
    expect(text('.night-next')).toBe('TomorrowAll day Mom visiting');
  });

  it('says so when tomorrow is empty', () => {
    renderNight([event({ title: 'Today only', start: '2026-10-22T22:00:00Z', end: '2026-10-22T23:00:00Z' })]);
    expect(text('.night-next')).toBe('TomorrowNothing planned');
  });

  it('shows the coming morning: after midnight that is today, and it says so', () => {
    // 00:30 on Friday. Friday's market is this morning's; Saturday's soccer is not the one to wake up to.
    renderNight(
      [
        event({ title: 'Farmers market', start: '2026-10-23T15:00:00Z', end: '2026-10-23T16:00:00Z' }),
        event({ title: 'Soccer', start: '2026-10-24T16:00:00Z', end: '2026-10-24T17:00:00Z' }),
      ],
      Date.parse('2026-10-23T07:30:00Z'),
    );
    expect(text('.night-next')).toBe('This morning8:00am Farmers market');
  });

  it('says Nothing planned this morning, too', () => {
    renderNight([], Date.parse('2026-10-23T07:30:00Z'));
    expect(text('.night-next')).toBe('This morningNothing planned');
  });

  it('has nothing to touch: it only shows', () => {
    renderNight([]);
    expect(document.querySelectorAll('button, a, input')).toHaveLength(0);
  });
});
