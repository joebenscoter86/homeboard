import type { AgendaEvent, Person } from '@shared/types';
import { isHidden, ownersOf, titleOf } from '../logic/events';
import { eventTime, inkFor } from '../logic/format';

export interface EventItemProps {
  event: AgendaEvent;
  people: Map<string, Person>;
  /** The column's day, `YYYY-MM-DD`. */
  date: string;
  tz: string;
  /** Server time. */
  nowMs: number;
  /** This is the first event still to come today. */
  next: boolean;
}

/** An all-day event: a banner across the column in the first person's color. */
export function AllDayBanner({ event, people }: Pick<EventItemProps, 'event' | 'people'>) {
  const color = ownersOf(event, people)[0]?.color;
  return (
    <div class="allday clamp" style={color ? { background: color, color: inkFor(color) } : undefined}>
      {titleOf(event)}
    </div>
  );
}

/**
 * A timed event: a bar in the person's color, the time, the title (two lines at most), and who and
 * where. One that is over is faded, the next one is lifted, and a pending one is still being saved.
 */
export function EventItem({ event, people, date, tz, nowMs, next }: EventItemProps) {
  const hidden = isHidden(event);
  const owners = ownersOf(event, people);
  const over = Date.parse(event.end) <= nowMs;
  const classes = ['ev', over && 'past', next && 'next', event.pending && 'pending'].filter(Boolean).join(' ');
  const when = eventTime(event, date, tz);
  const who = [
    owners.map((person) => person.name).join(', '),
    !hidden && event.location,
    event.pending && 'saving',
  ].filter(Boolean).join(' · ');
  return (
    <div class={classes}>
      <div class="bar" style={owners[0] ? { background: owners[0].color } : undefined} />
      <div class="body">
        <div class="time">{next ? `${when} · next` : when}</div>
        <div class="title clamp">{titleOf(event)}</div>
        {who !== '' && <div class="who">{who}</div>}
      </div>
    </div>
  );
}
