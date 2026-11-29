// Time-zone arithmetic on `Intl` and `Date` only: no Workers or DOM APIs, and no imports, so the
// Worker and (through a path alias) the web display share one DST-safe implementation.

const DAY_MS = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

interface WallFields {
  year: number; month: number; day: number; hour: number; minute: number; second: number;
}

/** The wall-clock fields of `ms` in `tz`. Throws a RangeError for a zone name Intl does not know. */
function wallFields(ms: number, tz: string): WallFields {
  let formatter = formatters.get(tz);
  if (!formatter) {
    // hourCycle h23 so midnight is "00"; `hour12: false` prints "24" in some engines.
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, formatter);
  }
  const fields: Record<string, number> = {};
  for (const part of formatter.formatToParts(ms)) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value);
  }
  return fields as unknown as WallFields;
}

/** How far the wall clock in `tz` is ahead of UTC at the instant `ms`, in ms (negative in the Americas). */
function offsetMs(ms: number, tz: string): number {
  const f = wallFields(ms, tz);
  const wallAsUtc = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

const pad = (n: number, width: number): string => String(n).padStart(width, '0');

/** The calendar day at instant `ms` in `tz`, as `YYYY-MM-DD`. */
export function localDate(ms: number, tz: string): string {
  const f = wallFields(ms, tz);
  return `${pad(f.year, 4)}-${pad(f.month, 2)}-${pad(f.day, 2)}`;
}

/** Minutes since local midnight at instant `ms` in `tz`, 0 to 1439. */
export function localMinutes(ms: number, tz: string): number {
  const f = wallFields(ms, tz);
  return f.hour * 60 + f.minute;
}

/**
 * The UTC instant (ISO 8601, `...Z`) at which the wall clock in `tz` reads `date` (`YYYY-MM-DD`)
 * and `time` (`HH:MM`). Both must be well formed; a bad one throws a RangeError.
 *
 * Around a DST change the wall time can be ambiguous or missing:
 * - repeated (clocks go back): the first occurrence wins, so 01:30 on 2026-11-01 in Los Angeles is
 *   PDT, 08:30Z;
 * - skipped (clocks go forward): the time is read with the offset from before the change, which
 *   lands just after the gap, as `new Date(y, m, d, h, mi)` does.
 */
export function zonedToUtc(date: string, time: string, tz: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);

  // The true instant is within 14 h of `wall`, so the offsets a day either side are the ones in
  // force before and after any change that could affect it.
  const before = offsetMs(wall - DAY_MS, tz);
  const after = offsetMs(wall + DAY_MS, tz);
  const candidates = [...new Set([before, after])]
    .map((offset) => ({ offset, instant: wall - offset }))
    .filter(({ offset, instant }) => offsetMs(instant, tz) === offset)
    .map(({ instant }) => instant);

  const instant = candidates.length > 0 ? Math.min(...candidates) : wall - before;
  return new Date(instant).toISOString();
}
