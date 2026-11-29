// One day in full, over whichever view opened it: Home's "+N more", Week's, or a day tapped in Month.
// It lists every event of the day, timed and all-day, however many there are, and scrolls when they
// are more than the sheet holds. It is closed by its button (a thumb-sized one) or a tap on the dark
// around it; the view that opened it keeps the day open and shows or hides it.
import { DayEvents } from '../components/DayEvents';
import { useDisplay } from '../context';
import { guarded } from '../guarded';
import { dayTitle } from '../logic/format';
import { dayColumn } from '../logic/layout';

export interface DaySheetProps {
  /** The day to show, `YYYY-MM-DD`. */
  date: string;
  /** The person the view is filtered to, or null for everyone: the sheet agrees with the view that opened it. */
  person: string | null;
  /** Server time. */
  nowMs: number;
  onClose(): void;
}

export function DaySheet({ date, person, nowMs, onClose }: DaySheetProps) {
  const { state } = useDisplay();
  const tz = state.config.timezone;
  const column = dayColumn(state.events, { nowMs, tz, date, filter: person === null ? null : new Set([person]) });
  // The day has passed under an open sheet (it was left open over midnight), and the state has nothing for it.
  if (column === null) return null;

  const people = new Map(state.people.map((p) => [p.id, p]));
  const only = person === null ? undefined : people.get(person)?.name;
  return (
    <div class="day-sheet-scrim" onClick={(event) => guarded(() => event.target === event.currentTarget && onClose())}>
      <section class="day-sheet" role="dialog" aria-modal="true" aria-label={dayTitle(date)}>
        <header>
          <div>
            <h2>{dayTitle(date)}</h2>
            {only !== undefined && <p class="day-sheet-only">{`${only} only`}</p>}
          </div>
          <button type="button" class="day-sheet-close" onClick={() => guarded(onClose)}>Close</button>
        </header>
        <div class="day-sheet-list">
          <DayEvents column={column} people={people} tz={tz} nowMs={nowMs} />
        </div>
      </section>
    </div>
  );
}
