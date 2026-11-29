import { clockFace, longDate } from '../logic/format';

/** The big clock and the date under it, in the household's zone. `nowMs` is server time. */
export function Clock({ nowMs, tz }: { nowMs: number; tz: string }) {
  const { time, period } = clockFace(nowMs, tz);
  return (
    <>
      <div class="clock">
        {time}
        <small>{period}</small>
      </div>
      <div class="date">{longDate(nowMs, tz)}</div>
    </>
  );
}
