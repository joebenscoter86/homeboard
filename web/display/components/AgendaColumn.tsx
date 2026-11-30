// The board's calendar column, on paper at the right: the time, the date and the weather, then the
// rest of today and tomorrow, sized to be read from across the kitchen. What is on each day comes
// from `boardAgenda`; this only writes it out.
import type { AgendaEvent, Person, Weather } from '@shared/types';
import { localDate } from '@time/tz';
import { boardAgenda } from '../logic/board';
import { ownersOf, titleOf } from '../logic/events';
import { clockFace, eventTime, longDate, timeOfDay } from '../logic/format';
import { addDays } from '../logic/layout';
import { FilmingDot } from './FilmingDot';
import { freshWeather } from './Weather';

/**
 * The events the column has room for, across both days, at 800 px with the sizes in styles.css: the
 * worst case is nothing left today, so its "Nothing more today" line as well, then "+N more".
 */
export const AGENDA_LINES = 9;

export interface AgendaColumnProps {
  events: AgendaEvent[];
  people: Person[];
  weather: Weather | null;
  /** Server time. */
  nowMs: number;
  tz: string;
}

/** "All day", "until 8:30am" for one that began the day before, or just when it starts. */
function whenOf(event: AgendaEvent, date: string, tz: string): string {
  if (event.allDay) return 'All day';
  const start = Date.parse(event.start);
  return localDate(start, tz) === date ? timeOfDay(start, tz) : eventTime(event, date, tz);
}

export function AgendaColumn({ events, people, weather, nowMs, tz }: AgendaColumnProps) {
  const { time, period } = clockFace(nowMs, tz);
  const forecast = freshWeather(weather, nowMs);
  const byId = new Map(people.map((person) => [person.id, person]));
  const agenda = boardAgenda(events, { nowMs, tz, maxLines: AGENDA_LINES });
  const date = localDate(nowMs, tz);
  const days = [
    { label: 'Today', date, list: agenda.today, none: 'Nothing more today' },
    // With no room left, tomorrow's events are in "+N more": that is not "nothing planned".
    { label: 'Tomorrow', date: addDays(date, 1), list: agenda.tomorrow, none: agenda.more > 0 ? null : 'Nothing planned' },
  ].filter((day) => day.list.length > 0 || day.none !== null); // no empty heading above "+N more"

  return (
    <aside class="agenda">
      <div class="agenda-time">
        {time}
        <small>{period}</small>
        <FilmingDot />
      </div>
      <div class="agenda-date">{longDate(nowMs, tz)}</div>
      {forecast && <div class="agenda-weather">{`${forecast.tempF}° · ${forecast.precipNote ?? forecast.label}`}</div>}

      {days.map((day) => (
        <section key={day.label} class="agenda-day">
          <h3>{day.label}</h3>
          {day.list.length > 0 ? (
            <ul>
              {day.list.map((event) => {
                const color = ownersOf(event, byId)[0]?.color;
                return (
                  <li key={event.id} class={event.pending ? 'pending' : undefined}>
                    <i style={color ? { background: color } : undefined} />
                    <em>{whenOf(event, day.date, tz)}</em> <b>{titleOf(event)}</b>
                  </li>
                );
              })}
            </ul>
          ) : (
            day.none !== null && <p class="agenda-none">{day.none}</p>
          )}
        </section>
      ))}
      {agenda.more > 0 && <p class="agenda-more">{`+${agenda.more} more`}</p>}
    </aside>
  );
}
