import { describe, expect, it } from 'vitest';
import { localDate, localMinutes, zonedToUtc } from '../src/time/tz';

const LA = 'America/Los_Angeles';

describe('zonedToUtc', () => {
  it('picks the first 01:30 on the day DST ends (PDT)', () => {
    expect(zonedToUtc('2026-11-01', '01:30', LA)).toBe('2026-11-01T08:30:00.000Z');
  });

  it('uses standard time before and after the ambiguous hour', () => {
    expect(zonedToUtc('2026-11-01', '00:30', LA)).toBe('2026-11-01T07:30:00.000Z'); // still PDT
    expect(zonedToUtc('2026-11-01', '02:30', LA)).toBe('2026-11-01T10:30:00.000Z'); // PST
  });

  it('moves a time that does not exist (DST starts) to just after the gap', () => {
    expect(zonedToUtc('2026-03-08', '02:30', LA)).toBe('2026-03-08T10:30:00.000Z'); // 03:30 PDT
  });

  it('handles an ordinary summer and winter day', () => {
    expect(zonedToUtc('2026-07-04', '12:00', LA)).toBe('2026-07-04T19:00:00.000Z');
    expect(zonedToUtc('2026-01-15', '12:00', LA)).toBe('2026-01-15T20:00:00.000Z');
  });

  it('handles zones ahead of UTC, half-hour offsets and UTC itself', () => {
    expect(zonedToUtc('2026-01-01', '00:15', 'Pacific/Auckland')).toBe('2025-12-31T11:15:00.000Z'); // +13
    expect(zonedToUtc('2026-06-01', '09:00', 'Asia/Kolkata')).toBe('2026-06-01T03:30:00.000Z');     // +5:30
    expect(zonedToUtc('2026-06-01', '09:00', 'UTC')).toBe('2026-06-01T09:00:00.000Z');
  });
});

describe('localDate', () => {
  it('is the local calendar day, not the UTC one', () => {
    expect(localDate(Date.parse('2026-11-02T07:59:00Z'), LA)).toBe('2026-11-01');
    expect(localDate(Date.parse('2026-11-02T08:00:00Z'), LA)).toBe('2026-11-02'); // PST: 00:00
    expect(localDate(Date.parse('2026-11-01T23:30:00Z'), 'Pacific/Auckland')).toBe('2026-11-02');
  });

  it('pads single-digit months and days', () => {
    expect(localDate(Date.parse('2026-03-05T12:00:00Z'), LA)).toBe('2026-03-05');
  });
});

describe('localMinutes', () => {
  it('counts minutes since local midnight, 0 to 1439', () => {
    expect(localMinutes(Date.parse('2026-11-02T07:59:00Z'), LA)).toBe(1439); // 23:59 PST
    expect(localMinutes(Date.parse('2026-11-02T08:00:00Z'), LA)).toBe(0);    // 00:00 PST, not 24:00
    expect(localMinutes(Date.parse('2026-07-04T19:05:00Z'), LA)).toBe(12 * 60 + 5);
  });

  it('follows the clock across the repeated hour', () => {
    expect(localMinutes(Date.parse('2026-11-01T08:30:00Z'), LA)).toBe(90); // 01:30 PDT
    expect(localMinutes(Date.parse('2026-11-01T09:30:00Z'), LA)).toBe(90); // 01:30 PST
  });
});
