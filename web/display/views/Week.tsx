// Week: seven columns from today, the same columns as Home's, narrower (docs/PRD.md section 11).
// Each fits itself by measuring (DayColumn), so a busy day counts what it cannot show in "+N more",
// and that opens the day. The people chips filter it as they do Home.
import { useState } from 'preact/hooks';
import { BottomBar } from '../components/BottomBar';
import { DayColumn } from '../components/DayColumn';
import { TopBar } from '../components/TopBar';
import { useDisplay } from '../context';
import { columnDate } from '../logic/format';
import { weekGrid } from '../logic/layout';
import { usePersonFilter } from '../personFilter';
import { useServerNow } from '../useServerNow';
import type { ViewProps } from '../viewProps';
import { DaySheet } from './DaySheet';

export function Week({ personFilter, ...bar }: ViewProps) {
  const { state, clock } = useDisplay();
  const nowMs = useServerNow(clock);
  const tz = state.config.timezone;
  const { person, select } = usePersonFilter(personFilter, state.people);
  // The day open in the sheet, if any.
  const [sheet, setSheet] = useState<string | null>(null);

  const columns = weekGrid(state.events, { nowMs, tz, filter: person === null ? null : new Set([person]) });
  const people = new Map(state.people.map((p) => [p.id, p]));
  const title = `${columnDate(columns[0]!.date, false)} – ${columnDate(columns[columns.length - 1]!.date, false)}`;

  return (
    <main class="week-view">
      <TopBar selected={person} onSelect={select} nowMs={nowMs} title={title} />

      <section class="days week">
        {columns.map((column, index) => (
          <DayColumn key={column.date} column={column} isToday={index === 0} people={people} tz={tz} nowMs={nowMs} onMore={setSheet} />
        ))}
      </section>

      <BottomBar current="week" {...bar} />
      {sheet !== null && <DaySheet date={sheet} person={person} nowMs={nowMs} onClose={() => setSheet(null)} />}
    </main>
  );
}
