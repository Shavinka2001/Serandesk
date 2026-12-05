import { describe, expect, it } from 'vitest';
import { quoteStay, type PricedSeason } from './pricing.js';

const HIGH: PricedSeason = {
  id: 'high',
  name: 'High season',
  start: '2027-12-20',
  end: '2028-01-05',
  amount: 4_000_000,
};

describe('quoteStay', () => {
  it('prices every night at the usual price outside any season', () => {
    const quote = quoteStay('2027-11-01', '2027-11-04', 2_500_000, [HIGH], 'LKR');
    expect(quote).toMatchObject({ nights: 3, total: 7_500_000, missingNights: 0, currency: 'LKR' });
    expect(quote.runs).toEqual([
      { from: '2027-11-01', nights: 3, amount: 2_500_000, season: null },
    ]);
  });

  it('switches to the season price on its first night and back after its end', () => {
    // 18, 19 usual; 20 … 4 Jan high (16 nights); departs 6 Jan so 5 Jan usual.
    const quote = quoteStay('2027-12-18', '2028-01-06', 2_500_000, [HIGH], 'LKR');
    expect(quote.nights).toBe(19);
    expect(quote.runs.map((run) => [run.from, run.nights, run.season?.name ?? null])).toEqual([
      ['2027-12-18', 2, null],
      ['2027-12-20', 16, 'High season'],
      ['2028-01-05', 1, null],
    ]);
    expect(quote.total).toBe(3 * 2_500_000 + 16 * 4_000_000);
  });

  it('keeps the usual price in a season with no price for this room', () => {
    const quote = quoteStay('2027-12-21', '2027-12-23', 2_500_000, [{ ...HIGH, amount: null }], 'USD');
    expect(quote.total).toBe(5_000_000);
    expect(quote.runs[0].season).toBeNull();
  });

  it('has no total when a night has no price, and says how many', () => {
    const quote = quoteStay('2027-12-18', '2027-12-22', null, [HIGH], 'LKR');
    expect(quote.total).toBeNull();
    expect(quote.missingNights).toBe(2);
  });

  it('prices a stay inside a season with no usual price', () => {
    const quote = quoteStay('2027-12-24', '2027-12-26', null, [HIGH], 'LKR');
    expect(quote.total).toBe(8_000_000);
  });
});
