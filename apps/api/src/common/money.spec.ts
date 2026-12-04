import { describe, expect, it } from 'vitest';
import { formatMoney, parseAmount, parseRate, rateFromFloat, toLkr } from './money.js';

describe('parseAmount', () => {
  it.each([
    ['180', 18000],
    ['180.1', 18010],
    ['180.10', 18010],
    ['0.29', 29],
    ['1,250.50', 125050],
    [' 1 250 ', 125000],
    [180.1, 18010],
    [0, 0],
    ['10000000', 1_000_000_000],
  ])('reads %j as %i cents', (value, cents) => {
    expect(parseAmount(value)).toBe(cents);
  });

  it.each([['-5'], ['1.234'], ['abc'], [''], ['10000000.01'], [Number.NaN], [null], [{}], ['1e5']])(
    'refuses %j',
    (value) => {
      expect(parseAmount(value)).toBeNull();
    },
  );
});

describe('parseRate', () => {
  it('reads up to four decimals', () => {
    expect(parseRate('298.5')).toBe(2_985_000);
    expect(parseRate('298.4567')).toBe(2_984_567);
    expect(parseRate(300)).toBe(3_000_000);
  });

  it('refuses nonsense and zero', () => {
    expect(parseRate('0')).toBeNull();
    expect(parseRate('298.45678')).toBeNull();
    expect(parseRate('-1')).toBeNull();
    expect(parseRate('')).toBeNull();
  });

  it('reads a market float', () => {
    expect(rateFromFloat(298.45671)).toBe(2_984_567);
    expect(rateFromFloat('298')).toBeNull();
  });
});

describe('toLkr', () => {
  it('converts dollars at the rate, to the nearest cent', () => {
    // $180.00 at 298.50 = LKR 53,730.00
    expect(toLkr(18_000, 'USD', 2_985_000)).toBe(5_373_000);
    // $0.01 at 298.4567 = 2.984567 rupees -> 298.4567 cents -> 298
    expect(toLkr(1, 'USD', 2_984_567)).toBe(298);
    // half a cent rounds up
    expect(toLkr(1, 'USD', 2_985_000)).toBe(299);
  });

  it('passes rupees through and needs a rate for dollars', () => {
    expect(toLkr(12_345, 'LKR', null)).toBe(12_345);
    expect(toLkr(12_345, 'USD', null)).toBeNull();
  });

  it('stays exact at the largest amounts', () => {
    expect(toLkr(1_000_000_000, 'USD', 1_000_000_000)).toBe(100_000_000_000_000);
  });

  it('formats for a sentence', () => {
    expect(formatMoney(5_373_000)).toBe('LKR 53,730.00');
    expect(formatMoney(18_000, 'USD')).toBe('USD 180.00');
  });
});
