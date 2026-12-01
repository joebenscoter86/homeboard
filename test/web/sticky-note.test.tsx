// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '@shared/types';
import { StickyNote, bylineOf } from '../../web/display/components/StickyNote';
import { stickyLook, textSizeClass } from '../../web/display/logic/sticky';
import { useArrivals } from '../../web/display/useArrivals';
import css from '../../web/display/styles.css?raw';

afterEach(cleanup);

const NOW = Date.parse('2026-10-22T14:00:00Z');
const note = (extra: Partial<Note> = {}): Note => ({
  id: 'n1', text: 'Dinner is in the oven', author: 'Sam', createdAt: '2026-10-22T13:48:00Z', doneAt: null, doneBy: null, ...extra,
});
const draw = (extra: Partial<Parameters<typeof StickyNote>[0]> = {}) =>
  render(<StickyNote note={note()} tz="America/Los_Angeles" nowMs={NOW} arrived={false} {...extra} />);

describe('stickyLook', () => {
  it('is the same for the same id', () => {
    expect(stickyLook('a')).toEqual(stickyLook('a'));
  });

  it('keeps the tilt within 4 degrees and uses all four papers', () => {
    const papers = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const look = stickyLook(`id-${i}-${Math.random()}`);
      expect(look.tiltDeg).toBeGreaterThanOrEqual(-4);
      expect(look.tiltDeg).toBeLessThanOrEqual(4);
      papers.add(look.paper);
    }
    expect([...papers].sort()).toEqual([0, 1, 2, 3]);
  });
});

describe('textSizeClass', () => {
  it('steps down as the text grows, counting code points', () => {
    expect(textSizeClass('buy milk')).toBe('sticky-l');
    expect(textSizeClass('x'.repeat(140))).toBe('sticky-s');
    expect(textSizeClass('😀'.repeat(20))).toBe('sticky-l');
  });

  it('pins the breakpoints measured in Chrome (40 and 90 code points)', () => {
    expect(textSizeClass('x'.repeat(40))).toBe('sticky-l');
    expect(textSizeClass('x'.repeat(41))).toBe('sticky-m');
    expect(textSizeClass('x'.repeat(90))).toBe('sticky-m');
    expect(textSizeClass('x'.repeat(91))).toBe('sticky-s');
  });
});

describe('StickyNote', () => {
  it('shows the text and the byline', () => {
    draw();
    expect(screen.getByText('Dinner is in the oven')).toBeTruthy();
    expect(screen.getByText('Sam · 6:48am')).toBeTruthy();
  });

  it('has no byline when there is no author', () => {
    draw({ note: note({ author: '' }) });
    expect(document.querySelector('.byline')).toBeNull();
  });

  it('carries the stick class only when it has just arrived', () => {
    draw({ arrived: true });
    expect(document.querySelector('.sticky')!.classList.contains('sticky-arrived')).toBe(true);
    cleanup();
    draw();
    expect(document.querySelector('.sticky')!.classList.contains('sticky-arrived')).toBe(false);
  });

  it('tilts by its look and takes its paper and text size from the note', () => {
    draw();
    const el = document.querySelector('.sticky') as HTMLElement;
    expect(el.getAttribute('style')).toContain(`rotate(${stickyLook('n1').tiltDeg}deg)`);
    expect(el.classList.contains(`paper-${stickyLook('n1').paper}`)).toBe(true);
    expect(el.classList.contains('sticky-l')).toBe(true);
  });

  it('has a check button only with a handler, and asks for the other state', () => {
    draw();
    expect(document.querySelector('.sticky-check')).toBeNull();
    cleanup();
    const onToggleDone = vi.fn();
    draw({ onToggleDone });
    const mark = screen.getByRole('button', { name: 'Mark done' });
    expect(mark.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(mark);
    expect(onToggleDone).toHaveBeenLastCalledWith('n1', true);
    cleanup();
    draw({ onToggleDone, note: note({ doneAt: '2026-10-22T13:55:00Z' }) });
    const unmark = screen.getByRole('button', { name: 'Mark not done' });
    expect(unmark.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(unmark);
    expect(onToggleDone).toHaveBeenLastCalledWith('n1', false);
  });

  it('marks a done note with sticky-done and signs it', () => {
    draw({ note: note({ doneAt: '2026-10-22T14:10:00Z', doneBy: 'alex' }) });
    expect(document.querySelector('.sticky')!.classList.contains('sticky-done')).toBe(true);
    expect(screen.getByText('✓ Done by alex · 7:10am')).toBeTruthy();
    cleanup();
    draw();
    expect(document.querySelector('.sticky')!.classList.contains('sticky-done')).toBe(false);
  });

  it('does not play the stick animation when a mounted note turns done', () => {
    const { rerender } = draw();
    rerender(<StickyNote note={note({ doneAt: '2026-10-22T14:00:00Z' })} tz="America/Los_Angeles" nowMs={NOW} arrived={false} />);
    const el = document.querySelector('.sticky')!;
    expect(el.classList.contains('sticky-done')).toBe(true);
    expect(el.classList.contains('sticky-arrived')).toBe(false);
  });
});

describe('bylineOf', () => {
  const tz = 'America/Los_Angeles';
  it('signs a note done today, with or without a name', () => {
    const done = '2026-10-23T02:10:00Z'; // 7:10pm on the 22nd in Los Angeles
    const now = Date.parse('2026-10-23T03:00:00Z');
    expect(bylineOf(note({ doneAt: done, doneBy: 'alex' }), tz, now)).toBe('✓ Done by alex · 7:10pm');
    expect(bylineOf(note({ doneAt: done, doneBy: null }), tz, now)).toBe('✓ Done · 7:10pm');
  });

  it('adds the weekday for a note done on an earlier day', () => {
    const done = '2026-10-23T02:10:00Z'; // Thursday 22nd, 7:10pm
    const now = Date.parse('2026-10-24T03:00:00Z'); // Friday 23rd evening
    expect(bylineOf(note({ doneAt: done, doneBy: 'alex' }), tz, now)).toBe('✓ Done by alex · Thu 7:10pm');
  });

  it('leaves a new note as it was, and a done one without an author still signs', () => {
    expect(bylineOf(note(), tz, NOW)).toBe('Sam · 6:48am');
    expect(bylineOf(note({ author: '', doneAt: '2026-10-22T14:10:00Z' }), tz, NOW)).toBe('✓ Done · 7:10am');
  });
});

describe('useArrivals', () => {
  const seen: ReadonlySet<string>[] = [];
  function Probe({ ids }: { ids: string[] }) {
    seen.push(useArrivals(ids.map((id) => note({ id }))));
    return null;
  }
  const last = () => [...seen[seen.length - 1]!];

  it('reports nothing on the first render, then only the ids that are new', () => {
    seen.length = 0;
    const { rerender } = render(<Probe ids={['a', 'b']} />);
    expect(last()).toEqual([]);
    act(() => rerender(<Probe ids={['c', 'a', 'b']} />));
    expect(last()).toEqual(['c']);
    act(() => rerender(<Probe ids={['c', 'a', 'b']} />));
    expect(last()).toEqual([]);
  });
});

describe('sticky styles', () => {
  it('plays the stick animation once, on transform and opacity only', () => {
    const arrived = css.match(/\.sticky-arrived\s*\{[^}]*\}/)![0];
    expect(arrived).toMatch(/animation-iteration-count:\s*1\b/);
    const frames = css.match(/@keyframes stick\s*\{(?:[^{}]*\{[^}]*\})+\s*\}/)![0];
    const props = [...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(props)).toEqual(new Set(['transform', 'opacity']));
  });

  it('keeps the paper flat, in 6-digit hex, with no shadow', () => {
    const papers = [...css.matchAll(/^\.paper-\d\s*\{([^}]*)\}/gm)];
    expect(papers).toHaveLength(4);
    for (const [, body] of papers) {
      expect(body).toMatch(/background:\s*#[0-9a-f]{6}\s*;/i);
      expect(body).not.toMatch(/shadow/);
    }
    expect(css.match(/\.sticky\s*\{[^}]*\}/)![0]).not.toMatch(/box-shadow/);
  });

  it('keeps the byline out of the clipped area: text shrinks to the room left, the byline is pinned', () => {
    const board = css.match(/\.sticky-board\s*\{[^}]*\}/)![0];
    expect(board).toMatch(/display:\s*flex/);
    expect(board).toMatch(/flex-direction:\s*column/);
    expect(board).toMatch(/height:\s*190px/);
    const text = css.match(/\.sticky-board \.sticky-text\s*\{[^}]*\}/)![0];
    expect(text).toMatch(/flex:\s*1\b/);
    expect(text).toMatch(/min-height:\s*0\b/);
    expect(text).toMatch(/overflow:\s*hidden/);
    expect(css.match(/\.sticky-board \.byline\s*\{[^}]*\}/)![0]).toMatch(/flex:\s*none/);
  });

  it('pins the text sizes that were measured to fit a 140-character note on the board', () => {
    const size = (cls: string) => Number(css.match(new RegExp(`\\.${cls} \\.sticky-text\\s*\\{\\s*font-size:\\s*(\\d+)px`))![1]);
    expect(size('sticky-l')).toBe(28);
    expect(size('sticky-m')).toBe(22);
    expect(size('sticky-s')).toBe(18);
  });

  it('draws a done sticky paler, struck through and a step lighter, with no opacity or transition', () => {
    const done = [...css.matchAll(/\.sticky-done\.paper-(\d)\s*\{([^}]*)\}/g)];
    expect(done.map((m) => m[1])).toEqual(['0', '1', '2', '3']);
    for (const [, , body] of done) expect(body).toMatch(/background:\s*#[0-9a-f]{6}\s*;/i);
    expect(css.match(/\.sticky-done \.sticky-text\s*\{[^}]*\}/)![0]).toMatch(/text-decoration:\s*line-through/);
    expect(css.match(/\.sticky-done\s*\{[^}]*\}/)![0]).toMatch(/color:\s*#[0-9a-f]{6}/i);
    const block = css.slice(css.indexOf('.sticky-done'), css.indexOf('.more-notes'));
    expect(block).not.toMatch(/opacity|transition|animation/);
  });

  it('keeps a done sticky\'s text and byline at 4.5:1 or more on every done paper', () => {
    /** WCAG relative luminance of a #rrggbb color. */
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const colorOf = (selector: RegExp) => css.match(selector)![1];
    const inks = [colorOf(/\.sticky-done\s*\{\s*color:\s*(#[0-9a-f]{6})/i), colorOf(/\.sticky-done \.byline\s*\{\s*color:\s*(#[0-9a-f]{6})/i)];
    const papers = [...css.matchAll(/\.sticky-done\.paper-\d\s*\{\s*background:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
    expect(papers).toHaveLength(4);
    for (const ink of inks) for (const paper of papers) expect(ratio(ink, paper), `${ink} on ${paper}`).toBeGreaterThanOrEqual(4.5);
  });

  it('loads the handwriting font from the bundle', () => {
    expect(css).toMatch(/@font-face\s*\{[^}]*Caveat[^}]*font-display:\s*block/);
  });
});
