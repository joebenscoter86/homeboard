// Month: the month as a grid of days, each with a dot for every person who has something that day and
// the first two titles; a tap opens the day (docs/PRD.md section 11). It has no events for the days
// before today, so those are dimmed and blank rather than looking empty by plan.
import { useState } from 'preact/hooks';
import { localDate } from '@time/tz';
import { BottomBar } from '../components/BottomBar';
import { TopBar } from '../components/TopBar';
import { useDisplay } from '../context';
import { guarded } from '../guarded';
import { columnDate, dayTitle, monthTitle } from '../logic/format';
import { monthGrid, type MonthCell } from '../logic/layout';
import { usePersonFilter } from '../personFilter';
import { useServerNow } from '../useServerNow';
import type { ViewProps } from '../viewProps';
import { DaySheet } from './DaySheet';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The day of the month, or "Nov 1" for the first of one, so the grid says where a month begins. */
const numberOf = (date: string): string => (date.endsWith('-01') ? columnDate(date, false) : String(Number(date.slice(8))));

/** One day. A day the screen knows is a button that opens it; one it does not is only drawn. */
function Cell({ cell, onOpen }: { cell: MonthCell; onOpen(date: string): void }) {
  const classes = ['month-cell', cell.isToday && 'today', !cell.inMonth && 'out', !cell.known && 'unknown'].filter(Boolean).join(' ');
  const content = (
    <>
      <div class="mc-top">
        <span class="mc-num">{numberOf(cell.date)}</span>
        <span class="mc-dots" aria-hidden="true">
          {cell.dots.map((color) => <i key={color} style={{ background: color }} />)}
        </span>
      </div>
      {cell.titles.map((title, index) => <div class="mc-title" key={index}>{title}</div>)}
    </>
  );
  return cell.known ? (
    <button type="button" class={classes} data-date={cell.date} aria-label={dayTitle(cell.date)} onClick={() => guarded(() => onOpen(cell.date))}>
      {content}
    </button>
  ) : (
    <div class={classes} data-date={cell.date}>{content}</div>
  );
}

export function Month({ personFilter, ...bar }: ViewProps) {
  const { state, clock } = useDisplay();
  const nowMs = useServerNow(clock);
  const tz = state.config.timezone;
  const { person, select } = usePersonFilter(personFilter, state.people);
  // The day open in the sheet, if any.
  const [sheet, setSheet] = useState<string | null>(null);

  const { weeks } = monthGrid(state.events, {
    nowMs, tz, filter: person === null ? null : new Set([person]), people: state.people,
  });

  return (
    <main class="month-view">
      <TopBar selected={person} onSelect={select} nowMs={nowMs} title={monthTitle(localDate(nowMs, tz))} />

      <section class="month-grid" aria-label="Month">
        {WEEKDAYS.map((name) => <div class="month-dow" key={name}>{name}</div>)}
        {weeks.flat().map((cell) => <Cell key={cell.date} cell={cell} onOpen={setSheet} />)}
      </section>

      <BottomBar current="month" {...bar} />
      {sheet !== null && <DaySheet date={sheet} person={person} nowMs={nowMs} onClose={() => setSheet(null)} />}
    </main>
  );
}
