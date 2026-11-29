import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Person } from '@shared/types';
import { guarded } from '../guarded';
import { columnDate } from '../logic/format';
import { dropOne, type DayColumn as Column } from '../logic/layout';
import { DayEvents } from './DayEvents';

export interface DayColumnProps {
  column: Column;
  /** The first column is today's: it is raised, and carries the NOW line. */
  isToday: boolean;
  people: Map<string, Person>;
  tz: string;
  /** Server time. */
  nowMs: number;
  /** "+N more" was tapped: open the day, `date` (`YYYY-MM-DD`), whole. */
  onMore(date: string): void;
}

/** Rounding in `scrollHeight` and `clientHeight` is not a lack of room. */
const SLACK_PX = 1;

/**
 * Everything that decides how tall the column's content is, so the question "does it fit?" is asked
 * again when, and only when, one of them changes. `column` itself is a new object at every redraw.
 */
function contentKey(column: Column, people: Map<string, Person>, nowMs: number): string {
  const rows = [...column.allDay, ...column.timed].map((e) => [
    e.id, e.title, e.location, e.busy, e.pending, e.start, e.end,
    e.people.map((id) => people.get(id)?.name ?? ''),
    column.nowIndex !== null && Date.parse(e.end) <= nowMs, // what is over decides what is cut first
  ]);
  return JSON.stringify([rows, column.nowIndex, column.nextId, column.more]);
}

/**
 * One day: its name and date, the all-day banners, the timed events with the NOW line on today, and
 * "+N more", a button that opens the day.
 *
 * The layout caps a day at six events (five in Week), but how many fit depends on the text: titles
 * take two lines at about 18 characters, and six of those are taller than the column. So after
 * drawing, the column measures its list and, while it overflows, drops one more event (`dropOne`) and draws again, until
 * it fits. What it drops is counted in "+N more", never silently lost. The list is measured again
 * once the "+N more" line is there (it takes room from the list), when the content changes, and when
 * a font finishes loading (the text changes size).
 */
export function DayColumn({ column, isToday, people, tz, nowMs, onMore }: DayColumnProps) {
  const list = useRef<HTMLDivElement>(null);
  // Bumped when a font loads, so the column starts again from nothing dropped.
  const [epoch, setEpoch] = useState(0);
  const key = `${epoch}#${contentKey(column, people, nowMs)}`;
  // How many were dropped for the content `key` stands for; for any other content, none.
  const [fit, setFit] = useState({ key, dropped: 0 });
  const dropped = fit.key === key ? fit.dropped : 0;

  let shown = column;
  for (let i = 0; i < dropped; i++) shown = dropOne(shown, nowMs);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || shown.allDay.length + shown.timed.length === 0) return;
    if (el.scrollHeight - el.clientHeight > SLACK_PX) setFit({ key, dropped: dropped + 1 });
  }, [key, dropped]);

  useEffect(() => {
    const fonts = document.fonts as FontFaceSet | undefined; // not in every test environment
    if (!fonts) return;
    const again = () => setEpoch((n) => n + 1);
    fonts.addEventListener('loadingdone', again);
    return () => fonts.removeEventListener('loadingdone', again);
  }, []);

  return (
    <section class={isToday ? 'day today' : 'day'}>
      <header>
        <h3>{shown.label}</h3>
        <span>{columnDate(shown.date, isToday)}</span>
      </header>
      <div class="day-list" ref={list}>
        <DayEvents column={shown} people={people} tz={tz} nowMs={nowMs} />
      </div>
      {shown.more > 0 && (
        <button type="button" class="more" onClick={() => guarded(() => onMore(shown.date))}>
          {`+${shown.more} more`}
        </button>
      )}
    </section>
  );
}
