import { describe, expect, it } from 'vitest';
import { normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['077 123 4567', '+94771234567'],
    ['0771234567', '+94771234567'],
    ['771234567', '+94771234567'],
    ['+94 77 123 4567', '+94771234567'],
    ['94771234567', '+94771234567'],
    ['0094 77-123-4567', '+94771234567'],
    ['(077) 123.4567', '+94771234567'],
    ['+44 7700 900123', '+447700900123'],
    ['0044 7700 900123', '+447700900123'],
    ['+49 151 2345 6789', '+4915123456789'],
    ['  +1 (415) 555-0100 ', '+14155550100'],
  ])('reads %s as %s', (raw, expected) => {
    expect(normalizePhone(raw)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['call me'],
    ['+94 77 abc 4567'],
    ['12345'],
    ['+0 771 234 567'],
    ['+94 77 123 4567 8901 2345'],
    ['+'],
  ])('refuses %j', (raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });

  it('uses the calling code it is given for a local number', () => {
    expect(normalizePhone('07700 900123', '44')).toBe('+447700900123');
  });
});
