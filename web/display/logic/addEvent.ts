// What the fridge's Add sheet offers and what it checks: the day chips, the date picker's six weeks,
// the time of day in the picker's 12-hour face, and what is missing before Save. Pure: the day comes
// in as a date (`YYYY-MM-DD`, today in the household's zone from the server clock), so the rules are
// tested without a screen and never read the frame's own clock. AddSheet.tsx draws it.
import { MAX_DAYS_AHEAD, MAX_TITLE_CHARS } from '@shared/fridgeAdd';
import { columnDate } from './format';
import { addDays, daysBetween, weekdayOf } from './layout';

/** What the Morning chip sends. */
export const MORNING = '09:00';
/** The minutes the picker offers: the time goes in steps of a quarter of an hour. */
export const MINUTE_STEPS = [0, 15, 30, 45] as const;

const CHIPS = 4;
const PICKER_WEEKS = 6;
const PICKER_DAYS = PICKER_WEEKS * 7;

/**
 * The day as chosen: one of the chips by how far it is from today (so Today stays today if the sheet
 * is left open past midnight), or a date from the picker.
 */
export type DayChoice = { offset: number } | { date: string };

export interface DayChip { offset: number; label: string }

/** Today, Tomorrow and the two days after them by their weekday ("Sat", "Sun"). */
export function dayChips(today: string): DayChip[] {
  return Array.from({ length: CHIPS }, (_, offset) => ({
    offset,
    label: offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : weekdayOf(addDays(today, offset)),
  }));
}

export const dateOf = (choice: DayChoice, today: string): string => ('offset' in choice ? addDays(today, choice.offset) : choice.date);

/** A date from the picker, as the chip that already has that day if there is one. */
export function choiceFor(date: string, today: string): DayChoice {
  const offset = daysBetween(today, date);
  return offset >= 0 && offset < CHIPS ? { offset } : { date };
}

/** "Mon, Nov 9": what the Pick a date chip says once a day is chosen. */
export const dateLabel = (date: string): string => `${weekdayOf(date)}, ${columnDate(date, false)}`;

export interface PickerCell {
  date: string;
  /** The day of the month, or "Nov 1" for the first of one. */
  text: string;
  /** From today through `MAX_DAYS_AHEAD` days on: the days the Worker takes. */
  enabled: boolean;
  isToday: boolean;
}

const sundayOnOrBefore = (date: string): string => addDays(date, -new Date(`${date}T12:00:00Z`).getUTCDay());

/** The page of six weeks that has `date`, counting from the one that has today. */
export const pickerPageOf = (today: string, date: string): number =>
  Math.max(0, Math.floor(daysBetween(sundayOnOrBefore(today), date) / PICKER_DAYS));

/** The last page that has a day the Worker takes. */
export const lastPickerPage = (today: string): number => pickerPageOf(today, addDays(today, MAX_DAYS_AHEAD));

/**
 * Six weeks of seven days, from the Sunday on or before today for the first page and six weeks
 * further for each page after. The days outside what the Worker takes are there but not enabled.
 */
export function pickerWeeks(today: string, page: number): PickerCell[][] {
  const start = addDays(sundayOnOrBefore(today), page * PICKER_DAYS);
  const last = addDays(today, MAX_DAYS_AHEAD);
  const cells = Array.from({ length: PICKER_DAYS }, (_, index): PickerCell => {
    const date = addDays(start, index);
    return {
      date,
      text: date.endsWith('-01') ? columnDate(date, false) : String(Number(date.slice(8))),
      enabled: date >= today && date <= last, // YYYY-MM-DD sorts as dates do
      isToday: date === today,
    };
  });
  return Array.from({ length: PICKER_WEEKS }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** A time of day as the picker shows it: 1 to 12, a minute, and am or pm. */
export interface Clock12 { hour: number; minute: number; pm: boolean }

const pad = (n: number): string => String(n).padStart(2, '0');

/** `HH:MM`, the form the Worker takes. */
export const toTime = ({ hour, minute, pm }: Clock12): string => `${pad((hour % 12) + (pm ? 12 : 0))}:${pad(minute)}`;

export function fromTime(time: string): Clock12 {
  const [hour24 = 0, minute = 0] = time.split(':').map(Number);
  return { hour: hour24 % 12 === 0 ? 12 : hour24 % 12, minute, pm: hour24 >= 12 };
}

/** "3:15pm", as Home writes a time. */
export function timeLabel(time: string): string {
  const { hour, minute, pm } = fromTime(time);
  return `${hour}:${pad(minute)}${pm ? 'pm' : 'am'}`;
}

/**
 * What stops Save, in a sentence, or null if nothing does. A title is 1 to `MAX_TITLE_CHARS`
 * characters as people count them (an emoji is one), once trimmed; an event is for at least one person.
 */
export function problem(title: string, people: number): string | null {
  const trimmed = title.trim();
  const noPerson = people === 0;
  if (trimmed === '' && noPerson) return 'Add a title and choose at least one person.';
  const parts: string[] = [];
  if (trimmed === '') parts.push('Add a title.');
  if ([...trimmed].length > MAX_TITLE_CHARS) parts.push(`Keep the title to ${MAX_TITLE_CHARS} characters or fewer.`);
  if (noPerson) parts.push('Choose at least one person.');
  return parts.length === 0 ? null : parts.join(' ');
}
