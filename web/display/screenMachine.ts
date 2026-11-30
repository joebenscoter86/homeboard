// What decides which screen the fridge shows and how bright it is: the touches and sightings that
// have happened, the brightness plan and the server clock go in; the mode, the view, the pixel shift
// and the calls to the kiosk come out. The decisions themselves are the pure functions in logic/
// (modes, brightness, pixelShift); this keeps the stamps and does what the decisions say. No Preact
// in here, so the wiring is tested with a fake clock and a fake kiosk; Screen.tsx draws it.
import type { DisplayConfig, HomeboardBridge } from '@shared/types';
import { localMinutes } from '@time/tz';
import { bridge } from './bridge';
import { brightnessPlan, type BrightnessPlan } from './logic/brightness';
import { nextMode, type Mode, type View } from './logic/modes';
import { pixelShift } from './logic/pixelShift';
import type { ServerClock } from './serverClock';

/** "No touch yet" (or no sighting): further back than any idle time reaches, and no wake window either. */
const NEVER = Number.NEGATIVE_INFINITY;
/** The lowest level the kiosk takes (1 to 255): the nearest the page can come to dark when `goDark` will not. */
const LOWEST_LEVEL = 1;
/** How long a refused or failed call waits before it is tried again: the kiosk is not asked at every look. */
const RETRY_MS = 60_000;

export interface Snapshot {
  mode: Mode;
  view: View;
  /**
   * Goes up each time the screen returns to Home after the idle time, so Home starts again with the
   * person filter cleared: a fridge left filtered would hide people's events for whoever comes next.
   */
  epoch: number;
  /** The pixel shift for this minute. */
  shift: { x: number; y: number };
}

export interface MachineDeps {
  clock: ServerClock;
  /** The settings as the latest state has them; read at each evaluation, so a change applies at once. */
  config(): DisplayConfig;
  /** The kiosk's bridge, or null where there is none. */
  kiosk?(): HomeboardBridge | null;
}

export interface ScreenMachine {
  snapshot(): Snapshot;
  /** Looks at the clock and the stamps again, drives the kiosk, and tells the subscribers if the snapshot changed. */
  evaluate(): Snapshot;
  /**
   * A touch. Returns whether it woke the screen (it was in photos or night mode), in which case the
   * caller must not let the touch press whatever is now under the finger.
   */
  touch(): boolean;
  /** The kiosk saw someone (a PIR rising edge). Only that it happened counts, not the time it says. */
  presence(): void;
  setView(view: View): void;
  /**
   * The Photos button: the board now, with or without photos, and it stays until a touch or the dark
   * (the person who pressed it is still at the fridge, and the sensor seeing them is no reason to leave).
   */
  showPhotos(): void;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
}

type Applied = { kind: 'level'; level: number } | { kind: 'dark' } | null;

const sameSnapshot = (a: Snapshot, b: Snapshot): boolean =>
  a.mode === b.mode && a.view === b.view && a.epoch === b.epoch && a.shift.x === b.shift.x && a.shift.y === b.shift.y;

export function createScreenMachine(deps: MachineDeps): ScreenMachine {
  const { clock } = deps;
  const kiosk = deps.kiosk ?? bridge;
  const listeners = new Set<(snapshot: Snapshot) => void>();

  let lastTouch = NEVER;
  let lastPresence = NEVER;
  // A frame that has just booted has not been touched or seen anyone, but it starts as Home for the
  // usual time (PRD F9), so by day this counts as a touch. By night it counts for nothing: a reload
  // at 03:00 must not light the screen for a minute.
  let boot = clock.now();
  let wasLive = clock.isLive();
  let touchedSinceIdle = false;
  let photosPinned = false;
  // At night, a tap on the night clock opens the board: the texted notes and tomorrow, which is what
  // someone at the fridge at night has come to read (PRD 11 kept the night to the clock, which left no
  // way back after 22:30). A touch on it opens Home, as by day. Either stays open while it is touched,
  // and closes `homeAfterMs` after the last touch, or in the morning.
  let nightOpen = false;
  let epoch = 0;
  let view: View = 'home';
  let applied: Applied = null;
  // When each call (`dark`, or `level:80`) last failed, so it is not tried again before `RETRY_MS`.
  const failedAt = new Map<string, number>();
  // Which ways of failing have been said, so a kiosk that always refuses is in the log once.
  const reported = new Set<string>();
  let snap: Snapshot;

  function compute(): { snapshot: Snapshot; plan: BrightnessPlan; live: boolean; config: DisplayConfig } {
    const nowMs = clock.now();
    const config = deps.config();
    const live = clock.isLive();
    if (live && !wasLive) {
      // The first word from the server. Until now `nowMs` was a guess, which can be hours behind (the
      // cached state's time, after a power cut), so what happened since boot is dated by it too.
      // Counting it as just now keeps a frame that has just come back from showing photos to nobody.
      wasLive = true;
      boot = nowMs;
      if (lastTouch !== NEVER) lastTouch = nowMs;
      if (lastPresence !== NEVER) lastPresence = nowMs;
    }

    // The clock can step back at a poll (NTP fixing a wrong boot time), which leaves a stamp ahead of
    // "now". Left alone it would read as something that has not happened yet: night-wake until the
    // clock catches up with it, and no photos or return to Home. It happened no later than now.
    boot = Math.min(boot, nowMs);
    lastTouch = Math.min(lastTouch, nowMs);
    lastPresence = Math.min(lastPresence, nowMs);

    const tz = config.timezone;
    const plan = brightnessPlan(localMinutes(nowMs, tz), nowMs, config.brightness, tz);
    const dark = plan.kind === 'dark';
    if (nightOpen && (!dark || nowMs - lastTouch >= config.idle.homeAfterMs)) {
      nightOpen = false;
      // The board pinned at night is not pinned into the day: in the morning someone walking up ends it.
      photosPinned = false;
    }
    if (dark && !nightOpen) photosPinned = false;
    const next = nextMode({
      nowMs,
      // Pinned photos are as if nothing had ever stirred, so presence cannot end them.
      lastTouchMs: photosPinned ? NEVER : dark ? lastTouch : Math.max(lastTouch, boot),
      lastPresenceMs: photosPinned ? NEVER : dark ? lastPresence : Math.max(lastPresence, boot),
      plan,
      idle: config.idle,
      nightWakeMs: config.brightness.nightWakeMs,
      view,
      nightOpen,
    });
    // The board opened at night, by the tap on the clock or the Photos button: until it closes.
    if (nightOpen && photosPinned) next.mode = 'photos';
    view = next.view;
    if (touchedSinceIdle && nowMs - lastTouch >= config.idle.homeAfterMs) {
      epoch += 1;
      touchedSinceIdle = false;
    }
    return { snapshot: { mode: next.mode, view, epoch, shift: pixelShift(nowMs) }, plan, live, config };
  }

  /** Says how a call to the kiosk went wrong, the first time it goes wrong that way. */
  function report(kind: string, error?: unknown): void {
    if (reported.has(kind)) return;
    reported.add(kind);
    console.error(`[homeboard] ${kind}`, ...(error === undefined ? [] : [error]));
  }

  /**
   * Makes one call. True if the kiosk took it. A plain `false` is its refusal ("true if applied"); an
   * answer of nothing is an older kiosk that does not say, and counts as taken. A throw is a failure too.
   */
  function call(name: 'goDark' | 'setBrightness', run: () => boolean): boolean {
    try {
      if (run() !== false) return true;
      report(`${name} was refused`);
    } catch (error) {
      report(`${name} threw`, error);
    }
    return false;
  }

  /** Whether `key` failed less than `RETRY_MS` ago. A clock stepped back past the failure does not hold it off. */
  function waiting(key: string, nowMs: number): boolean {
    const at = failedAt.get(key);
    return at !== undefined && nowMs >= at && nowMs - at < RETRY_MS;
  }

  function setLevel(host: HomeboardBridge, level: number, nowMs: number): void {
    if (applied?.kind === 'level' && applied.level === level) return;
    const key = `level:${level}`;
    if (waiting(key, nowMs)) return;
    if (call('setBrightness', () => host.setBrightness(level))) {
      applied = { kind: 'level', level };
      failedAt.delete(key);
    } else {
      failedAt.set(key, nowMs);
    }
  }

  /**
   * Tells the kiosk what the screen now needs, once for each change: a level when the level changes,
   * and `goDark` once on going dark.
   * - `goDark` waits for the server clock, since its wake time is computed from it. Until then a dark
   *   screen is the black page and no call at all: the kiosk may already have it dark (a reload at
   *   03:00), and a call would light it. The exception is a page that has itself set a level since it
   *   loaded: it lit the panel, so it lowers it.
   * - A refused or failed `goDark` falls back to the lowest level, so a black page is never left
   *   lit at the evening's level until morning, and is tried again about once a minute.
   * - A refused or failed `setBrightness` is not taken as applied, and is tried again about once a minute.
   */
  function drive({ snapshot, plan, live, config }: ReturnType<typeof compute>): void {
    const host = kiosk();
    if (!host) return;
    const nowMs = clock.now();

    if (snapshot.mode === 'night-dark' && plan.kind === 'dark') {
      if (!live) {
        if (applied !== null) setLevel(host, LOWEST_LEVEL, nowMs);
        return;
      }
      if (applied?.kind === 'dark' || waiting('dark', nowMs)) return;
      if (call('goDark', () => host.goDark(plan.wakeAtMs))) {
        applied = { kind: 'dark' };
        failedAt.delete('dark');
      } else {
        failedAt.set('dark', nowMs);
        setLevel(host, LOWEST_LEVEL, nowMs);
      }
      return;
    }
    // At night the clock is dim, and a Home opened from it is at the evening's level, enough to read.
    const nightLevel = snapshot.mode === 'night-wake' ? config.brightness.nightWake : config.brightness.evening;
    setLevel(host, plan.kind === 'level' ? plan.level : nightLevel, nowMs);
  }

  function evaluate(): Snapshot {
    const result = compute();
    drive(result);
    if (!sameSnapshot(snap, result.snapshot)) {
      snap = result.snapshot;
      for (const listener of listeners) listener(snap);
    }
    return snap;
  }

  snap = compute().snapshot;

  return {
    snapshot: () => snap,
    evaluate,
    touch() {
      const wakes = snap.mode !== 'interactive';
      // A tap on the night clock opens the board; one on the dark screen only wakes the clock, and
      // one on the board (by day or night) opens Home.
      const opensBoard = snap.mode === 'night-wake';
      if (opensBoard) nightOpen = true;
      lastTouch = clock.now();
      touchedSinceIdle = true;
      photosPinned = opensBoard;
      evaluate();
      return wakes;
    },
    presence() {
      lastPresence = clock.now();
      evaluate();
    },
    setView(next) {
      view = next;
      evaluate();
    },
    showPhotos() {
      photosPinned = true;
      evaluate();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
