// Wall-clock helpers shared by the alert check and the soak summary: `HH:MM` settings, windows
// that may run past midnight, and calendar-day arithmetic. No time zone is involved here; callers
// turn a date and a time into an instant with `zonedToUtc`.

/** `HH:MM` as minutes since midnight. The caller has validated it (the settings checks do). */
export function clockMinutes(clock: string): number {
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return hour * 60 + minute;
}

/**
 * Whether minute-of-day `m` is inside the window from `from` up to (not including) `to`. A window
 * with `from` after `to` runs past midnight (22:30 to 06:00), and equal ends are the whole day.
 */
export function inClockWindow(m: number, from: number, to: number): boolean {
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** `date` (`YYYY-MM-DD`) moved by `days` whole days. Calendar arithmetic, so no DST gets involved. */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
