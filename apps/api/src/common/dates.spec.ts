import { afterEach, describe, expect, it, vi } from 'vitest';
import { nightsBetween, optionalIsoDate, todayInZone } from './dates.js';

/**
 * What "today" is, on the property's wall calendar.
 *
 * The front desk overview opens on today and offers tomorrow, and both of
 * those words are answered here. Colombo is UTC+5:30 all year - Sri Lanka
 * keeps no summer time - so the villa's day turns over at 18:30 UTC, nineteen
 * and a half hours before the day turns over for a server running on UTC.
 *
 * The clock is frozen rather than read, because a test that waited for real
 * midnight in Colombo would only ever assert anything once a day.
 */
describe('todayInZone', () => {
  const COLOMBO = 'Asia/Colombo';

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Freezes the process clock at one instant, UTC. */
  function at(instant: string) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
  }

  it('is still the old day one second before midnight in Colombo', () => {
    at('2027-02-28T18:29:59.000Z');
    expect(todayInZone(COLOMBO)).toBe('2027-02-28');
  });

  it('has become the new day at midnight in Colombo', () => {
    at('2027-02-28T18:30:00.000Z');
    expect(todayInZone(COLOMBO)).toBe('2027-03-01');
  });

  it('crosses the month on the villa calendar while UTC is still in February', () => {
    at('2027-02-28T18:30:00.000Z');

    // The same instant, read as the day the server stands in. Thirty minutes
    // separate the two answers, and a desk told the UTC one would be shown
    // yesterday's arrivals all evening.
    expect(new Date().toISOString().slice(0, 10)).toBe('2027-02-28');
    expect(todayInZone(COLOMBO)).toBe('2027-03-01');
  });

  it('is already tomorrow in Colombo through the whole of the UTC evening', () => {
    at('2027-03-01T20:15:00.000Z');
    expect(todayInZone(COLOMBO)).toBe('2027-03-02');
  });

  it('is the same day as UTC through the Colombo working day', () => {
    at('2027-03-01T06:00:00.000Z');
    expect(todayInZone(COLOMBO)).toBe('2027-03-01');
  });

  it('falls back to the server day rather than failing on an unusable zone', () => {
    at('2027-03-01T06:00:00.000Z');
    expect(todayInZone('Not/AZone')).toBe('2027-03-01');
  });
});

/**
 * The day the overview was asked for, which may legitimately be absent.
 *
 * Absent is "I did not choose a day" and the caller answers it with today. A
 * value that is present and wrong is refused, never quietly turned into
 * today: a desk shown one day while believing it asked for another is a
 * worse failure than being asked to try again.
 */
describe('optionalIsoDate', () => {
  it('reads a real date', () => {
    expect(optionalIsoDate('2027-03-01', 'date')).toBe('2027-03-01');
  });

  it('treats an absent and a blank parameter alike', () => {
    expect(optionalIsoDate(undefined, 'date')).toBeNull();
    expect(optionalIsoDate(null, 'date')).toBeNull();
    expect(optionalIsoDate('', 'date')).toBeNull();
    expect(optionalIsoDate('   ', 'date')).toBeNull();
  });

  it('refuses a day that is not a day, naming the field', () => {
    expect(() => optionalIsoDate('tomorrow', 'date')).toThrowError(/date/);
    expect(() => optionalIsoDate('2027-02-30', 'date')).toThrowError(/date/);
    expect(() => optionalIsoDate('01-03-2027', 'date')).toThrowError(/date/);
  });
});

describe('nightsBetween', () => {
  it('counts the nights of a stay, not the days it touches', () => {
    expect(nightsBetween('2027-03-01', '2027-03-03')).toBe(2);
  });

  it('counts a stay that crosses the end of a month', () => {
    expect(nightsBetween('2027-02-27', '2027-03-02')).toBe(3);
  });
});
