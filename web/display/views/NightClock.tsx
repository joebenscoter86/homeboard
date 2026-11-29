// What the fridge shows at night when someone walks up or touches it (docs/PRD.md section 11): the
// time and the first event of the coming morning, dim, so a glance tells the hour and what the morning holds
// without lighting the kitchen. The brightness is set separately (the plan's `nightWake` level); the
// colors here are low too, since a dim backlight behind bright text is still a lot of light.
import type { AgendaEvent } from '@shared/types';
import { localDate } from '@time/tz';
import { FilmingDot } from '../components/FilmingDot';
import { useDisplay } from '../context';
import { titleOf } from '../logic/events';
import { clockFace, eventTime, timeOfDay } from '../logic/format';
import { morningFirst } from '../logic/upcoming';
import { useServerNow } from '../useServerNow';

/** When it starts, and no more: at night a glance wants the hour, not how long. One that began earlier says so. */
function startOf(event: AgendaEvent, date: string, tz: string): string {
  if (event.allDay) return 'All day';
  const start = Date.parse(event.start);
  return localDate(start, tz) === date ? timeOfDay(start, tz) : eventTime(event, date, tz);
}

export function NightClock() {
  const { state, clock } = useDisplay();
  const nowMs = useServerNow(clock);
  const tz = state.config.timezone;
  const { time, period } = clockFace(nowMs, tz);
  const morning = morningFirst(state.events, nowMs, tz, state.config.brightness);

  return (
    <main class="night-clock">
      <div class="night-time">
        {time}
        <small>{period}</small>
        <FilmingDot />
      </div>
      <p class="night-next">
        <span class="night-label">{morning.label}</span>
        {morning.event ? (
          <>
            <em>{startOf(morning.event, morning.date, tz)}</em>{' '}
            <b>{titleOf(morning.event)}</b>
          </>
        ) : (
          'Nothing planned'
        )}
      </p>
    </main>
  );
}
