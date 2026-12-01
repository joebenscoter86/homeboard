// Home: today and the next two days beside the clock, the weather and the fridge notes, with the
// people chips on top and the bar of views at the bottom (docs/mockups/home.png). The view keeps
// only what the screen does itself (the day open in the sheet, the notes just dismissed, and the
// chosen person unless the shell keeps that); everything else comes from the state, and the time from
// the server's clock.
import { useState } from 'preact/hooks';
import { BottomBar } from '../components/BottomBar';
import { Clock } from '../components/Clock';
import { DayColumn } from '../components/DayColumn';
import { StickyNote } from '../components/StickyNote';
import { TopBar } from '../components/TopBar';
import { Weather } from '../components/Weather';
import { useDisplay } from '../context';
import { resolveTimers, withTimeout } from '../http';
import { layoutDays } from '../logic/layout';
import { usePersonFilter } from '../personFilter';
import { useArrivals } from '../useArrivals';
import { useServerNow } from '../useServerNow';
import type { ViewProps } from '../viewProps';
import { DaySheet } from './DaySheet';

const DAYS = 3;
const MAX_PER_DAY = 6;
const MAX_NOTES = 2;
const DISMISS_TIMEOUT_MS = 10_000;

export type HomeProps = ViewProps;

export function Home({ personFilter, ...bar }: HomeProps) {
  const { state, clock, poller } = useDisplay();
  const nowMs = useServerNow(clock);
  const tz = state.config.timezone;
  const { person, select } = usePersonFilter(personFilter, state.people);
  // The day open in the sheet, if any: "+N more" opens it.
  const [sheet, setSheet] = useState<string | null>(null);
  // Notes dismissed here that the next state may not have caught up with.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());

  const columns = layoutDays(state.events, {
    nowMs, tz, days: DAYS, maxPerDay: MAX_PER_DAY, filter: person === null ? null : new Set([person]),
  });
  const people = new Map(state.people.map((p) => [p.id, p]));
  const notes = state.notes.filter((note) => !dismissed.has(note.id));
  const arrivals = useArrivals(state.notes);

  /** Hides the note at once and tells the Worker; if that fails the note comes back, since the next state would show it again anyway. */
  async function dismiss(id: string): Promise<void> {
    setDismissed((current) => new Set(current).add(id));
    let done = false;
    try {
      const res = await withTimeout(resolveTimers(), DISMISS_TIMEOUT_MS, (signal) =>
        fetch(`/api/display/notes/${encodeURIComponent(id)}/dismiss`, {
          method: 'POST', cache: 'no-store', credentials: 'same-origin', signal,
        }),
      );
      done = res.ok || res.status === 404; // 404: it is gone already, so it should stay off the screen
    } catch {
      // Nothing to do: `done` stays false.
    }
    if (!done) {
      setDismissed((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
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
          <StickyNote key={note.id} note={note} tz={tz} nowMs={nowMs} arrived={arrivals.has(note.id)} onToggleDone={(id) => void dismiss(id)} />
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
