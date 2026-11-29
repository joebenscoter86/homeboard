// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgendaEvent, Person } from '@shared/types';
import { zonedToUtc } from '@time/tz';
import { DayColumn } from '../../web/display/components/DayColumn';
import { layoutDays } from '../../web/display/logic/layout';

// jsdom has no layout, so `scrollHeight` and `clientHeight` are stubbed from what is in the list: every
// child of `.day-list` is `childHeight` tall, and the list is `listHeight` tall, less `moreHeight`
// while the "+N more" line is under it (that line is a sibling that takes its room).
let childHeight = 100;
let listHeight = 300;
const moreHeight = 30;

const LA = 'America/Los_Angeles';
const NOW = Date.parse('2026-10-22T14:00:00Z'); // 07:00 PDT Thursday
const alex: Person = { id: 'p1', name: 'Alex', initial: 'A', color: '#4fb3a9', sort: 0 };
const people = new Map([[alex.id, alex]]);

const at = (id: string, from: string, to: string, date = '2026-10-23'): AgendaEvent => ({
  id, title: id, start: zonedToUtc(date, from, LA), end: zonedToUtc(date, to, LA), allDay: false,
  location: null, people: ['p1'], busy: false, pending: false,
});
const hour = (n: number) => `${String(n).padStart(2, '0')}:00`;
/** `count` one-hour events on Friday, from 08:00. */
const friday = (count: number) => Array.from({ length: count }, (_, i) => at(`e${i}`, hour(8 + i), hour(9 + i)));

const column = (events: AgendaEvent[], index: number, nowMs = NOW) =>
  layoutDays(events, { nowMs, tz: LA, days: 3, maxPerDay: 6, filter: null })[index]!;
const ui = (events: AgendaEvent[], index = 1, nowMs = NOW) => (
  <DayColumn column={column(events, index, nowMs)} isToday={index === 0} people={people} tz={LA} nowMs={nowMs} onMore={() => {}} />
);
const titles = (container: Element) => [...container.querySelectorAll('.ev .title')].map((el) => el.textContent);
const more = (container: Element) => container.querySelector('.more')?.textContent ?? null;

beforeEach(() => {
  childHeight = 100;
  listHeight = 300;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('day-list') ? this.children.length * childHeight : 0; },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.classList.contains('day-list')) return 0;
      return listHeight - (this.parentElement!.querySelector('.more') ? moreHeight : 0);
    },
  });
});

afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
  delete (document as unknown as Record<string, unknown>).fonts;
});

describe('DayColumn fit', () => {
  it('shows everything when it fits, with no more line', () => {
    const { container } = render(ui(friday(3)));

    expect(titles(container)).toEqual(['e0', 'e1', 'e2']);
    expect(more(container)).toBeNull();
  });

  it('cuts events from the end until the list fits, allowing for the room the more line takes', () => {
    // Four events are 400 in a list of 300. One cut leaves three (300), which would fit, but the
    // "+1 more" line that the cut brings takes 30 of the list, so a second cut is needed.
    const { container } = render(ui(friday(4)));

    expect(titles(container)).toEqual(['e0', 'e1']);
    expect(more(container)).toBe('+2 more');
  });

  it('adds what it cut to what the layout already left out', () => {
    // Nine events: layoutDays keeps six and counts three. Two fit under the more line.
    const { container } = render(ui(friday(9)));

    expect(titles(container)).toEqual(['e0', 'e1']);
    expect(more(container)).toBe('+7 more');
  });

  it('does not cut for a pixel of rounding', () => {
    listHeight = 299; // three events are 300: one over, which is rounding, not a lack of room

    const { container } = render(ui(friday(3)));

    expect(titles(container)).toEqual(['e0', 'e1', 'e2']);
    expect(more(container)).toBeNull();
  });

  it('on today takes the events that are over first, and keeps the NOW line between what is left', () => {
    const now = Date.parse(zonedToUtc('2026-10-23', '15:30', LA)); // Friday 15:30
    const events = [
      at('over1', '08:00', '08:30', '2026-10-23'), at('over2', '09:00', '09:30', '2026-10-23'),
      at('under-way', '15:00', '16:00', '2026-10-23'), at('next1', '17:00', '18:00', '2026-10-23'), at('next2', '18:00', '19:00', '2026-10-23'),
    ];
    listHeight = 500; // five events and the NOW line are 600

    const { container } = render(
      <DayColumn column={layoutDays(events, { nowMs: now, tz: LA, days: 3, maxPerDay: 6, filter: null })[0]!} isToday people={people} tz={LA} nowMs={now} onMore={() => {}} />,
    );

    expect(titles(container)).toEqual(['under-way', 'next1', 'next2']);
    expect(more(container)).toBe('+2 more');
    const order = [...container.querySelectorAll('.ev, .nowline')].map((el) => (el.classList.contains('nowline') ? 'NOW' : el.querySelector('.title')!.textContent));
    expect(order).toEqual(['under-way', 'NOW', 'next1', 'next2']);
  });

  it('on today, with nothing over, cuts the latest events, not the next ones', () => {
    const now = Date.parse(zonedToUtc('2026-10-23', '07:00', LA));
    const events = friday(5); // 08:00 to 12:00, all ahead
    listHeight = 430; // five events and the NOW line are 600; three and the line are 400, which fit under the more line (400)

    const { container } = render(
      <DayColumn column={layoutDays(events, { nowMs: now, tz: LA, days: 3, maxPerDay: 6, filter: null })[0]!} isToday people={people} tz={LA} nowMs={now} onMore={() => {}} />,
    );

    expect(titles(container)).toEqual(['e0', 'e1', 'e2']);
    expect(more(container)).toBe('+2 more');
    expect(container.querySelectorAll('.nowline')).toHaveLength(1);
  });

  it('measures again when what is in the column changes, from nothing cut', () => {
    const view = render(ui(friday(4)));
    expect(titles(view.container)).toEqual(['e0', 'e1']);

    view.rerender(ui(friday(2))); // fits
    expect(titles(view.container)).toEqual(['e0', 'e1']);
    expect(more(view.container)).toBeNull();

    view.rerender(ui([...friday(2), at('late1', '14:00', '15:00'), at('late2', '15:00', '16:00')]));
    expect(titles(view.container)).toEqual(['e0', 'e1']); // cut again, not left as it was
    expect(more(view.container)).toBe('+2 more');

    view.rerender(ui(friday(3))); // three fit, with no more line
    expect(titles(view.container)).toEqual(['e0', 'e1', 'e2']);
    expect(more(view.container)).toBeNull();
  });

  it('keeps what it cut across a redraw of the same column, without measuring again', () => {
    const view = render(ui(friday(4)));
    childHeight = 50; // had it measured again, all four would now fit

    view.rerender(ui(friday(4)));

    expect(titles(view.container)).toEqual(['e0', 'e1']);
  });

  it('measures again when the fonts finish loading, since the text changes size', async () => {
    const fonts = new EventTarget();
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    const view = render(ui(friday(4)));
    expect(titles(view.container)).toEqual(['e0', 'e1']);

    childHeight = 60; // the real font is smaller than the fallback was
    await act(async () => { fonts.dispatchEvent(new Event('loadingdone')); });

    expect(titles(view.container)).toEqual(['e0', 'e1', 'e2', 'e3']);
    expect(more(view.container)).toBeNull();
  });

  it('stops when nothing is left, and does not call the column empty', () => {
    childHeight = 10_000;

    const { container } = render(ui(friday(3)));

    expect(titles(container)).toEqual([]);
    expect(more(container)).toBe('+3 more');
    expect(container.querySelector('.empty')).toBeNull();
  });

  it('still says Nothing planned for a day with nothing in it', () => {
    const { container } = render(ui([]));

    expect(container.querySelector('.empty')?.textContent).toBe('Nothing planned');
    expect(more(container)).toBeNull();
  });
});

describe('DayColumn "+N more"', () => {
  const withMore = (onMore: (date: string) => void) => (
    <DayColumn column={column(friday(4), 1)} isToday={false} people={people} tz={LA} nowMs={NOW} onMore={onMore} />
  );

  it('is a button that opens the column’s day, counting what the fit cut as well', () => {
    const onMore = vi.fn();
    const { container } = render(withMore(onMore));
    expect(more(container)).toBe('+2 more');

    const button = container.querySelector('.more') as HTMLElement;
    expect(button.tagName).toBe('BUTTON');
    fireEvent.click(button);

    expect(onMore.mock.calls).toEqual([['2026-10-23']]);
  });

  it('logs a handler that throws, instead of letting it escape into the page', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const escaped = vi.fn();
    window.addEventListener('error', escaped);
    const boom = new Error('open failed');
    const { container } = render(withMore(() => { throw boom; }));

    fireEvent.click(container.querySelector('.more')!);

    window.removeEventListener('error', escaped);
    expect(escaped).not.toHaveBeenCalled();
    expect(logged.mock.calls).toEqual([[boom]]);
    logged.mockRestore();
  });
});
