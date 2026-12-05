import { describe, expect, it } from 'vitest';
import type { StayQuote } from './api';
import {
  adjustBy,
  changeAgainst,
  nightsOf,
  priceText,
  quoteSummary,
  repricedText,
  runText,
  seasonBody,
  seasonProblems,
} from './prices';

const quote = (overrides: Partial<StayQuote>): StayQuote => ({
  currency: 'LKR',
  nights: 3,
  total: 7_500_000,
  missingNights: 0,
  runs: [{ from: '2028-03-01', nights: 3, amount: 2_500_000, season: null }],
  ...overrides,
});

describe('priceText', () => {
  it('drops the cents of a whole price and keeps them otherwise', () => {
    expect(priceText(2_500_000, 'LKR')).toBe('LKR 25,000');
    expect(priceText(9_550, 'USD')).toBe('USD 95.50');
  });
});

describe('quoteSummary', () => {
  it('says the nightly price of a stay at one price', () => {
    expect(quoteSummary(quote({}))).toEqual({ total: 'LKR 75,000', detail: 'LKR 25,000 a night' });
  });

  it('names the season of a stay at two prices', () => {
    const summary = quoteSummary(
      quote({
        total: 13_000_000,
        runs: [
          { from: '2028-12-18', nights: 2, amount: 2_500_000, season: null },
          { from: '2028-12-20', nights: 2, amount: 4_000_000, season: { id: 's', name: 'High season' } },
        ],
      }),
    );
    expect(summary).toEqual({ total: 'LKR 130,000', detail: 'Includes High season' });
  });

  it('says what is missing when a night has no price', () => {
    expect(quoteSummary(quote({ total: null, missingNights: 3 })).detail).toBe('No price set for this room');
    expect(quoteSummary(quote({ total: null, missingNights: 1 })).detail).toBe('No price for 1 night');
  });
});

describe('runText', () => {
  it('reads as a line of a bill', () => {
    expect(runText({ from: 'x', nights: 2, amount: 4_000_000, season: { id: 's', name: 'High season' } }, 'LKR')).toBe(
      '2 nights × LKR 40,000 · High season',
    );
    expect(runText({ from: 'x', nights: 1, amount: null, season: null }, 'LKR')).toBe('1 night · no price set');
  });
});

describe('changeAgainst and adjustBy', () => {
  it('compares with the usual price', () => {
    expect(changeAgainst(2_500_000, 4_000_000)).toBe('+60%');
    expect(changeAgainst(2_500_000, 2_000_000)).toBe('−20%');
    expect(changeAgainst(2_500_000, 2_500_000)).toBe('same');
    expect(changeAgainst(null, 2_500_000)).toBeNull();
  });

  it('raises a price by a percentage to the whole unit', () => {
    expect(adjustBy(2_500_000, 20)).toBe(3_000_000);
    expect(adjustBy(9_550, 10)).toBe(10_500);
    expect(adjustBy(100, -100)).toBe(100);
  });
});

describe('season form', () => {
  const draft = {
    name: 'High season',
    first: '2028-12-20',
    last: '2029-01-04',
    rates: { a: '40000', b: '' },
  };

  it('counts the first and last night both', () => {
    expect(nightsOf(draft)).toBe(16);
    expect(nightsOf({ first: '2028-12-20', last: '2028-12-20' })).toBe(1);
  });

  it('sends the morning after the last night, and only typed prices', () => {
    expect(seasonBody(draft)).toEqual({
      name: 'High season',
      start: '2028-12-20',
      end: '2029-01-05',
      rates: [{ roomId: 'a', amount: '40000' }],
    });
  });

  it('finds what is wrong, field by field', () => {
    expect(seasonProblems(draft)).toEqual({});
    expect(seasonProblems({ ...draft, name: ' ', last: '2028-12-19', rates: { a: 'x', b: '' } })).toEqual({
      name: 'Give the season a name, like “High season”.',
      last: 'The last night cannot be before the first.',
      'room:a': 'Enter a price, like 30000 or 180.50.',
    });
    expect(seasonProblems({ ...draft, rates: { a: '', b: '' } })).toEqual({
      rates: 'Give at least one room a price in this season.',
    });
    expect(seasonProblems({ ...draft, first: '2028-01-01', last: '2029-01-01' }).last).toMatch(/at most 366/);
  });
});

describe('repricedText', () => {
  it('says the new charge and the old one', () => {
    expect(
      repricedText({ amount: 14_000_000, currency: 'LKR', previous: { amount: 11_000_000, currency: 'LKR' } }),
    ).toBe(' Room charge now LKR 140,000 (was LKR 110,000).');
    expect(repricedText(null)).toBe('');
  });
});
