import { describe, expect, it } from 'vitest';
import {
  ageLabel, clockFace, columnDate, dayTitle, eventTime, inkFor, longDate, monthTitle, timeOfDay,
} from '../../web/display/logic/format';

const LA = 'America/Los_Angeles';
const at = (iso: string) => Date.parse(iso);

describe('clock and date', () => {
  it('writes the time in the household zone, with am and pm apart', () => {
    expect(clockFace(at('2026-10-22T14:05:00Z'), LA)).toEqual({ time: '7:05', period: 'am' });
    expect(clockFace(at('2026-10-23T04:00:00Z'), LA)).toEqual({ time: '9:00', period: 'pm' });
    expect(clockFace(at('2026-10-22T19:00:00Z'), LA)).toEqual({ time: '12:00', period: 'pm' });
    expect(clockFace(at('2026-10-22T07:30:00Z'), LA)).toEqual({ time: '12:30', period: 'am' });
    expect(timeOfDay(at('2026-10-22T16:00:00Z'), LA)).toBe('9:00am');
  });

  it('writes the long date in the household zone, not the device’s or UTC', () => {
    expect(longDate(at('2026-10-22T14:05:00Z'), LA)).toBe('Thursday, October 22');
    expect(longDate(at('2026-10-23T03:00:00Z'), LA)).toBe('Thursday, October 22'); // still Thursday evening
  });

  it('writes a column’s date beside its name', () => {
    expect(columnDate('2026-10-22', true)).toBe('Thu 22');
    expect(columnDate('2026-10-23', false)).toBe('Oct 23');
  });

  it('writes the title of a day and of a month from the calendar date alone, whatever the device’s zone', () => {
    expect(dayTitle('2026-10-23')).toBe('Friday, October 23');
    expect(dayTitle('2026-11-01')).toBe('Sunday, November 1'); // the day the clocks go back
    expect(monthTitle('2026-10-22')).toBe('October 2026');
    expect(monthTitle('2027-01-01')).toBe('January 2027');
  });
});

describe('eventTime', () => {
  const day = '2026-10-22';
  const on = (start: string, end: string, date = day) => eventTime({ start, end }, date, LA);

  it('writes a range with the am/pm once when both ends share it', () => {
    expect(on('2026-10-22T13:30:00Z', '2026-10-22T14:15:00Z')).toBe('6:30 – 7:15am');
    expect(on('2026-10-23T00:30:00Z', '2026-10-23T02:00:00Z')).toBe('5:30 – 7:00pm');
  });

  it('writes both when the range crosses noon', () => {
    expect(on('2026-10-22T18:30:00Z', '2026-10-22T20:00:00Z')).toBe('11:30am – 1:00pm');
  });

  it('writes just the start for an event with no length, or one that runs past midnight', () => {
    expect(on('2026-10-22T22:00:00Z', '2026-10-22T22:00:00Z')).toBe('3:00pm');
    expect(on('2026-10-23T05:00:00Z', '2026-10-23T14:00:00Z')).toBe('10:00pm');
  });

  it('counts an end at midnight as the end of that day', () => {
    expect(on('2026-10-23T05:00:00Z', '2026-10-23T07:00:00Z')).toBe('10:00pm – 12:00am');
  });

  it('says "until" on the second day and "all day" on the days between', () => {
    const start = '2026-10-23T05:00:00Z'; // 22:00 Thu
    const end = '2026-10-25T16:00:00Z'; // 09:00 Sun
    expect(eventTime({ start, end: '2026-10-23T14:00:00Z' }, '2026-10-23', LA)).toBe('until 7:00am');
    expect(eventTime({ start, end }, '2026-10-24', LA)).toBe('all day');
    expect(eventTime({ start, end }, '2026-10-25', LA)).toBe('until 9:00am');
  });
});

describe('ageLabel', () => {
  it('counts up through minutes, hours and days', () => {
    expect(ageLabel(20_000)).toBe('just now');
    expect(ageLabel(-5_000)).toBe('just now'); // the server's clock a moment behind the stamp
    expect(ageLabel(60_000)).toBe('1 min ago');
    expect(ageLabel(14 * 60_000 + 59_000)).toBe('14 min ago');
    expect(ageLabel(3 * 3_600_000 + 40 * 60_000)).toBe('3 hr ago');
    expect(ageLabel(24 * 3_600_000)).toBe('1 day ago');
    expect(ageLabel(50 * 3_600_000)).toBe('2 days ago');
  });
});

describe('inkFor', () => {
  it('chooses the text that reads on a person’s color', () => {
    expect(inkFor('#e8b85c')).toBe('#121417'); // the mockup's amber
    expect(inkFor('#4fb3a9')).toBe('#121417');
    expect(inkFor('#1d3557')).toBe('#ffffff'); // a dark blue
    expect(inkFor('#fff')).toBe('#121417');
    expect(inkFor('#000')).toBe('#ffffff');
  });

  it('falls back to the dark text for a value that is not a hex color', () => {
    expect(inkFor('teal')).toBe('#121417');
    expect(inkFor('')).toBe('#121417');
  });
});
