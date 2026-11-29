// The brightness schedule: full in the day, low in the evening, dark at night. Pure: a local time in,
// a plan out, so the schedule (and its edge at the clocks changing) is tested without a screen.
import type { DisplayConfig } from '@shared/types';
import { localDate, zonedToUtc } from '@time/tz';

export type BrightnessPlan = { kind: 'level'; level: number } | { kind: 'dark'; wakeAtMs: number };

// What the settings hold when nothing is stored (src/db/settings.ts). The server checks the format
// before it stores a value, so these are only for a state that is not what it should be.
const FALLBACK = { dayFrom: '06:00', eveningFrom: '21:00', darkFrom: '22:30' };

/** Minutes after midnight for a `HH:MM` text, or null if it is not one. */
function minutesOf(text: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** `date` (`YYYY-MM-DD`) moved by `days` calendar days. */
function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * What the screen should do at `nowMs`, which is `localMin` minutes after midnight in `tz`.
 *
 * Day starts at `dayFrom`, evening at `eveningFrom`, and the dark runs from `darkFrom` through
 * midnight to the next `dayFrom`. In the dark the plan says when it ends: the next `dayFrom` on the
 * wall clock, read with the zone's rules of that day, so a night that holds a clock change is an
 * hour longer or shorter than its wall-clock length and still ends at 06:00.
 */
export function brightnessPlan(
  localMin: number,
  nowMs: number,
  cfg: DisplayConfig['brightness'],
  tz: string,
): BrightnessPlan {
  const dayFrom = minutesOf(cfg.dayFrom) ?? minutesOf(FALLBACK.dayFrom)!;
  const eveningFrom = minutesOf(cfg.eveningFrom) ?? minutesOf(FALLBACK.eveningFrom)!;
  const darkFrom = minutesOf(cfg.darkFrom) ?? minutesOf(FALLBACK.darkFrom)!;

  if (localMin >= dayFrom && localMin < eveningFrom) return { kind: 'level', level: cfg.day };
  if (localMin >= eveningFrom && localMin < darkFrom) return { kind: 'level', level: cfg.evening };

  // Dark. After midnight the wake is today's `dayFrom`; before it, tomorrow's.
  const today = localDate(nowMs, tz);
  const wakeDate = localMin < dayFrom ? today : addDays(today, 1);
  return { kind: 'dark', wakeAtMs: Date.parse(zonedToUtc(wakeDate, cfg.dayFrom, tz)) };
}
