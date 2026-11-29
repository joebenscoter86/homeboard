import { describe, expect, it } from 'vitest';
import { capitalize, formatBytes, formatTimeLeft, formatUptime, timeAgo } from '../../web/app/format';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('timeAgo', () => {
  it('says never for no time at all', () => {
    expect(timeAgo(null, NOW)).toBe('never');
  });

  it('counts up through minutes, hours and days', () => {
    expect(timeAgo(ago(20_000), NOW)).toBe('just now');
    expect(timeAgo(ago(5 * MIN), NOW)).toBe('5 min ago');
    expect(timeAgo(ago(3 * HOUR + 40 * MIN), NOW)).toBe('3 h ago');
    expect(timeAgo(ago(2 * DAY + 5 * HOUR), NOW)).toBe('2 d ago');
  });

  it('treats a time slightly in the future (a clock a little off) as just now', () => {
    expect(timeAgo(new Date(NOW + 30_000).toISOString(), NOW)).toBe('just now');
  });
});

describe('formatUptime', () => {
  it('shows the two largest units', () => {
    expect(formatUptime(30)).toBe('under a minute');
    expect(formatUptime(45 * 60)).toBe('45 min');
    expect(formatUptime(3 * 3600 + 12 * 60)).toBe('3 h 12 min');
    expect(formatUptime(3 * 3600)).toBe('3 h');
    expect(formatUptime(2 * 86_400 + 5 * 3600 + 59 * 60)).toBe('2 d 5 h');
    expect(formatUptime(86_400)).toBe('1 d');
  });
});

describe('formatTimeLeft', () => {
  const at = (ms: number) => new Date(NOW + ms).toISOString();

  it('is null once the time has passed, or when there is none', () => {
    expect(formatTimeLeft(null, NOW)).toBeNull();
    expect(formatTimeLeft(at(0), NOW)).toBeNull();
    expect(formatTimeLeft(at(-HOUR), NOW)).toBeNull();
  });

  it('shows hours and minutes, rounding a part minute up', () => {
    expect(formatTimeLeft(at(4 * HOUR), NOW)).toBe('4 h');
    expect(formatTimeLeft(at(3 * HOUR + 12 * MIN + 1), NOW)).toBe('3 h 13 min');
    expect(formatTimeLeft(at(45 * MIN), NOW)).toBe('45 min');
    expect(formatTimeLeft(at(10_000), NOW)).toBe('1 min');
  });
});

describe('formatBytes', () => {
  it('uses KB below a megabyte and MB above', () => {
    expect(formatBytes(512)).toBe('1 KB');
    expect(formatBytes(214_000)).toBe('209 KB');
    expect(formatBytes(1_572_864)).toBe('1.5 MB');
  });
});

describe('capitalize', () => {
  it('uppercases the first letter only', () => {
    expect(capitalize('unknown or expired code')).toBe('Unknown or expired code');
    expect(capitalize('')).toBe('');
  });
});
