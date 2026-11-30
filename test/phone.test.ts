import { describe, expect, it } from 'vitest';
import { maskPhone, normalizePhone } from '../src/shared/phone';

describe('normalizePhone', () => {
  it.each(['(555) 010-0001', '555-010-0001', '+1 555 010 0001', '15550100001', '555.010.0001'])('reads %s as a US number', (input) => {
    expect(normalizePhone(input)).toBe('+15550100001');
  });

  it('keeps a leading + and the digits of another country', () => {
    expect(normalizePhone('+44 20 7946 0000')).toBe('+442079460000');
  });

  it.each(['12345', 'abc', '', '+0123456789', '0015550100001', '+1555010000123456'])('refuses %j', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe('maskPhone', () => {
  it('keeps only the last 2 digits', () => {
    expect(maskPhone('+15550100001')).toBe('…01');
  });
});
