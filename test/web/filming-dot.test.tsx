// @vitest-environment jsdom
// PRD F12: "A small '●' tells [you] it's on." Each screen the fridge can be filmed on shows it while
// Filming mode is on, and only then.
import { cleanup, render } from '@testing-library/preact';
import type { ComponentChild } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayState } from '@shared/types';
import { TopBar } from '../../web/display/components/TopBar';
import { DisplayContext } from '../../web/display/context';
import css from '../../web/display/styles.css?raw';
import { NightClock } from '../../web/display/views/NightClock';
import { PhotoMode } from '../../web/display/views/PhotoMode';
import { makeState } from './display-fixtures';

// Thursday 2026-10-22, 07:05 in Los Angeles (PDT, UTC-7).
const NOW = Date.parse('2026-10-22T14:05:00Z');
const clock = { now: () => NOW, update() {}, isLive: () => true };
const poller = { start() {}, stop() {}, pokeNow() {}, lastGoodAt: () => null };

const withFilming = (filming: boolean): DisplayState => {
  const state = makeState();
  return { ...state, config: { ...state.config, filming } };
};

function renderIn(state: DisplayState, view: ComponentChild) {
  return render(<DisplayContext.Provider value={{ state, clock, poller }}>{view}</DisplayContext.Provider>);
}

const dots = () => document.querySelectorAll('[aria-label="Filming mode on"]');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the Filming dot', () => {
  it.each([
    ['the top bar of Home, Week and Month', '.top-end', () => <TopBar selected={null} onSelect={() => {}} nowMs={NOW} />],
    ['the photo-mode strip', '.photo-strip', () => <PhotoMode />],
    ['the night clock', '.night-clock', () => <NightClock />],
  ])('shows in %s while Filming mode is on, and only then', (_where, container, view) => {
    vi.useFakeTimers(); // photo mode starts its slideshow timer

    renderIn(withFilming(true), view());
    expect(dots()).toHaveLength(1);
    expect(document.querySelector(container)!.contains(dots()[0]!)).toBe(true);
    expect(dots()[0]!.getAttribute('role')).toBe('img');
    cleanup();

    renderIn(withFilming(false), view());
    expect(dots()).toHaveLength(0);
  });

  it('is a small red dot, in colors the frame WebView takes', () => {
    const sheet = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = /(?:^|\})\s*\.filming-dot\s*\{([^}]*)\}/.exec(sheet)?.[1] ?? '';

    expect(rule).toMatch(/border-radius:\s*50%/);
    expect(rule).toMatch(/background:\s*var\(--filming\)/);
    expect(sheet).toMatch(/--filming:\s*#[0-9a-fA-F]{6};/);
    const size = Number(/(?:^|[\s;])width:\s*(\d+)px/.exec(rule)?.[1]);
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual(14);
  });
});
