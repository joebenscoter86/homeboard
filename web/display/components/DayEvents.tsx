import { Fragment } from 'preact';
import type { Person } from '@shared/types';
import type { DayColumn as Column } from '../logic/layout';
import { AllDayBanner, EventItem } from './EventItem';

export interface DayEventsProps {
  column: Column;
  people: Map<string, Person>;
  tz: string;
  /** Server time. */
  nowMs: number;
}

const NowLine = () => <div class="nowline">NOW</div>;

/**
 * What a day holds, in a column and in the day sheet alike: the all-day banners, the timed events with
 * the NOW line among them on today, or "Nothing planned". Its children go straight into the caller's
 * list, which is what measures them.
 */
export function DayEvents({ column, people, tz, nowMs }: DayEventsProps) {
  const empty = column.allDay.length === 0 && column.timed.length === 0 && column.more === 0;
  return (
    <>
      {column.allDay.map((event) => (
        <AllDayBanner key={event.id} event={event} people={people} />
      ))}
      {column.timed.map((event, index) => (
        <Fragment key={event.id}>
          {column.nowIndex === index && <NowLine />}
          <EventItem event={event} people={people} date={column.date} tz={tz} nowMs={nowMs} next={column.nextId === event.id} />
        </Fragment>
      ))}
      {column.nowIndex !== null && column.nowIndex === column.timed.length && <NowLine />}
      {empty && <p class="empty">Nothing planned</p>}
    </>
  );
}
