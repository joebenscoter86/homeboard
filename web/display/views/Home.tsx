// Home: today and the next two days beside the clock, the weather and the fridge notes, with the
// people chips on top and the bar of views at the bottom (docs/mockups/home.png). The view keeps
// only what the screen does itself (the day open in the sheet, the notes just checked off or back
// on, and the chosen person unless the shell keeps that); everything else comes from the state, and
// the time from the server's clock.
import { useEffect, useRef, useState } from 'preact/hooks';
import { BottomBar } from '../components/BottomBar';
import { Clock } from '../components/Clock';
import { DayColumn } from '../components/DayColumn';
import { StickyNote } from '../components/StickyNote';
import { TopBar } from '../components/TopBar';
import { Weather } from '../components/Weather';
import { useDisplay } from '../context';
import { resolveTimers, withTimeout } from '../http';
import { layoutDays } from '../logic/layout';
import { forFridge, withOverrides } from '../logic/notes';
import { usePersonFilter } from '../personFilter';
import { useArrivals } from '../useArrivals';
import { useServerNow } from '../useServerNow';
import type { ViewProps } from '../viewProps';
import { DaySheet } from './DaySheet';

const DAYS = 3;
const MAX_PER_DAY = 6;
const MAX_NOTES = 2;
const TOGGLE_TIMEOUT_MS = 10_000;
/** How long a tap the Worker has taken holds when no new state comes (the poll after it found nothing new). */
const CONFIRMED_HOLD_MS = 5_000;

export type HomeProps = ViewProps;

export function Home({ personFilter, ...bar }: HomeProps) {
  const { state, clock, poller } = useDisplay();
  const nowMs = useServerNow(clock);
  const tz = state.config.timezone;
  const { person, select } = usePersonFilter(personFilter, state.people);
  // The day open in the sheet, if any: "+N more" opens it.
  const [sheet, setSheet] = useState<string | null>(null);
  // Taps the next state may not have caught up with: note id to the state the tap asked for.
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // Notes the Worker says are gone already (a 404), kept off the screen even if a poll still lists them.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  // The latest tap on each note, so an answer to an earlier one cannot undo a later one.
  const taps = useRef(new Map<string, number>());
  // How many states the cleanup below has looked at, and for each tap the Worker has taken, that
  // count when it did: a state after that is the server's word, and wins. Failing that, the tap
  // holds for CONFIRMED_HOLD_MS, on the timer kept in `holds`.
  const statesSeen = useRef(0);
  const confirmed = useRef(new Map<string, number>());
  const holds = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // The overrides as last rendered, for a request's answer to look at.
  const held = useRef(overrides);
  held.current = overrides;
  // Each note tapped since Home opened, and whether it was done at its first tap: it keeps that
  // place in the order until Home is left, so a mis-tap can be undone where it happened.
  const placed = useRef(new Map<string, boolean>());

  const columns = layoutDays(state.events, {
    nowMs, tz, days: DAYS, maxPerDay: MAX_PER_DAY, filter: person === null ? null : new Set([person]),
  });
  const people = new Map(state.people.map((p) => [p.id, p]));
  const visible = state.notes.filter((note) => !gone.has(note.id));
  const notes = forFridge(withOverrides(visible, overrides, new Date(nowMs).toISOString()), placed.current);
  const arrivals = useArrivals(state.notes);

  /** Forgets that the Worker took the tap on this note, and stops its timer. */
  const unconfirm = (id: string) => {
    confirmed.current.delete(id);
    clearTimeout(holds.current.get(id));
    holds.current.delete(id);
  };

  useEffect(() => () => holds.current.forEach((timer) => clearTimeout(timer)), []);

  // A tap holds until the state agrees with it, the note has left the state, or a state has come
  // since the Worker took the tap (someone may have changed the note again on the phone).
  useEffect(() => {
    const seen = ++statesSeen.current;
    setOverrides((current) => {
      let next: Map<string, boolean> | null = null;
      for (const [id, done] of current) {
        const note = state.notes.find((n) => n.id === id);
        const takenAt = confirmed.current.get(id);
        if (note === undefined || (note.doneAt !== null) === done || (takenAt !== undefined && seen > takenAt)) {
          (next ??= new Map(current)).delete(id);
          unconfirm(id);
        }
      }
      return next ?? current;
    });
  }, [state.notes]);

  /** Drops the tap held for this note. */
  const release = (id: string) =>
    setOverrides((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });

  /**
   * Shows the note checked off (or back on) at once and tells the Worker. If that fails the note
   * snaps back, since the next state would show it as it was anyway; if the note is gone already, it
   * leaves the screen. Once it has worked, the next state decides, or the state there is after
   * CONFIRMED_HOLD_MS. An answer to a tap that a later one on the same note has overtaken changes
   * nothing.
   */
  async function toggleDone(id: string, done: boolean): Promise<void> {
    const tap = (taps.current.get(id) ?? 0) + 1;
    taps.current.set(id, tap);
    if (!placed.current.has(id)) placed.current.set(id, !done);
    unconfirm(id);
    setOverrides((current) => new Map(current).set(id, done));
    let status = 0; // 0: no answer
    try {
      const res = await withTimeout(resolveTimers(), TOGGLE_TIMEOUT_MS, (signal) =>
        fetch(`/api/display/notes/${encodeURIComponent(id)}/${done ? 'done' : 'undone'}`, {
          method: 'POST', cache: 'no-store', credentials: 'same-origin', signal,
        }),
      );
      status = res.ok ? 200 : res.status;
    } catch {
      // Nothing to do: `status` stays 0.
    }
    if (taps.current.get(id) === tap) {
      if (status === 200) {
        if (held.current.has(id)) {
          confirmed.current.set(id, statesSeen.current);
          holds.current.set(id, setTimeout(() => {
            unconfirm(id);
            release(id);
          }, CONFIRMED_HOLD_MS));
        }
      } else {
        if (status === 404) setGone((current) => new Set(current).add(id));
        release(id);
      }
    }
    poller.pokeNow();
  }

  return (
    <main class="home">
      <TopBar selected={person} onSelect={select} nowMs={nowMs} />

      <section class="left">
        <Clock nowMs={nowMs} tz={tz} />
        <Weather weather={state.weather} nowMs={nowMs} />
        {notes.slice(0, MAX_NOTES).map((note) => (
          <StickyNote key={note.id} note={note} tz={tz} nowMs={nowMs} arrived={arrivals.has(note.id)} onToggleDone={(id, done) => void toggleDone(id, done)} />
        ))}
        {notes.length > MAX_NOTES && <p class="more-notes">{`+${notes.length - MAX_NOTES} more notes`}</p>}
      </section>

      <section class="days">
        {columns.map((column, index) => (
          <DayColumn key={column.date} column={column} isToday={index === 0} people={people} tz={tz} nowMs={nowMs} onMore={setSheet} />
        ))}
      </section>

      <BottomBar current="home" {...bar} />
      {sheet !== null && <DaySheet date={sheet} person={person} nowMs={nowMs} onClose={() => setSheet(null)} />}
    </main>
  );
}
