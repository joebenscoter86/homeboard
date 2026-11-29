// How Home writes times and dates: in the household's zone, from the server's clock, in the style of
// the mockup ("9:00am", "6:30 – 7:15am", "Thursday, October 22"). `Intl` only, so it is the same
// on the frame as in a test. The am/pm is taken from the parts rather than the formatted string,
// because newer ICU puts a narrow no-break space before it.
import type { AgendaEvent } from '@shared/types';
import { localDate } from '@time/tz';

const clockFormats = new Map<string, Intl.DateTimeFormat>();

interface ClockParts { hour: string; minute: string; period: 'am' | 'pm' }

function clockParts(ms: number, tz: string): ClockParts {
  let format = clockFormats.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true });
    clockFormats.set(tz, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(ms)) parts[part.type] = part.value;
  return { hour: parts.hour ?? '', minute: parts.minute ?? '', period: parts.dayPeriod?.toLowerCase().startsWith('p') ? 'pm' : 'am' };
}

/** The big clock: `{ time: '7:05', period: 'am' }`. */
export function clockFace(ms: number, tz: string): { time: string; period: 'am' | 'pm' } {
  const { hour, minute, period } = clockParts(ms, tz);
  return { time: `${hour}:${minute}`, period };
}

/** "9:00am". */
export function timeOfDay(ms: number, tz: string): string {
  const { hour, minute, period } = clockParts(ms, tz);
  return `${hour}:${minute}${period}`;
}

/** "Thursday, October 22". */
export function longDate(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' }).format(ms);
}

/** A calendar date (`YYYY-MM-DD`) names its own day, so it is formatted in UTC whatever the household's zone. */
const noon = (date: string): number => Date.parse(`${date}T12:00:00Z`);

/** What a column header says beside its name: "Thu 22" for today, "Oct 23" for the days after. */
export function columnDate(date: string, isToday: boolean): string {
  const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(noon(date));
  // Not one `Intl` call with both fields: en-US puts the day first ("22 Thu").
  return isToday ? `${utc({ weekday: 'short' })} ${utc({ day: 'numeric' })}` : utc({ month: 'short', day: 'numeric' });
}

/** "Friday, October 23": what a day sheet is headed with. */
export function dayTitle(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(noon(date));
}

/** "October 2026": what the month grid is headed with, from any day in it. */
export function monthTitle(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(noon(date));
}

/** "Wed", for a note written before today. */
export function weekdayShort(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(ms);
}

/**
 * When a timed event is, as shown on the column for `date`:
 * - "6:30 – 7:15am", or "11:30am – 1:00pm" when the two sides differ in am/pm;
 * - just the start if it runs on past midnight or has no length;
 * - "until 7:00am" on the second day of one that began the day before, and "all day" on the days between.
 */
export function eventTime(event: Pick<AgendaEvent, 'start' | 'end'>, date: string, tz: string): string {
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  if (localDate(start, tz) !== date) {
    return end > start && localDate(end - 1, tz) === date ? `until ${timeOfDay(end, tz)}` : 'all day';
  }
  if (!(end > start) || localDate(end - 1, tz) !== date) return timeOfDay(start, tz);
  const from = clockParts(start, tz);
  const to = clockParts(end, tz);
  const fromText = from.period === to.period ? `${from.hour}:${from.minute}` : `${from.hour}:${from.minute}${from.period}`;
  return `${fromText} – ${to.hour}:${to.minute}${to.period}`;
}

/** "just now", "5 min ago", "3 hr ago", "2 days ago". */
export function ageLabel(ageMs: number): string {
  const minutes = Math.floor(Math.max(0, ageMs) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

const DARK_INK = '#121417';
const LIGHT_INK = '#ffffff';

/** The WCAG relative luminance of a `#rgb` or `#rrggbb` color, or null for anything else. */
function luminance(color: string): number | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return null;
  const hex = match[1]!.length === 3 ? [...match[1]!].map((c) => c + c).join('') : match[1]!;
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The text color (the screen's dark, or white) that reads better on `background`: a person's color is theirs to choose. */
export function inkFor(background: string): string {
  const lum = luminance(background);
  if (lum === null) return DARK_INK;
  const darkRatio = (lum + 0.05) / ((luminance(DARK_INK) ?? 0) + 0.05);
  const lightRatio = 1.05 / (lum + 0.05);
  return darkRatio >= lightRatio ? DARK_INK : LIGHT_INK;
}
