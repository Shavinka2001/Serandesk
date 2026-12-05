import { describe, expect, it } from 'vitest';
import type { MonthReport } from './api';
import {
  compactRupees,
  countTicks,
  dayLabel,
  deltaOf,
  formatRupees,
  monthLabel,
  percent,
  phaseText,
  readMonth,
  reportCsv,
  shiftMonth,
  staysText,
  unpricedText,
} from './reports';

const report = (overrides: Partial<MonthReport> = {}): MonthReport => ({
  month: '2026-11',
  from: '2026-11-01',
  to: '2026-12-01',
  days: 30,
  phase: 'past',
  currency: 'LKR',
  timezone: 'Asia/Colombo',
  rate: null,
  rooms: 1,
  occupancy: { roomNights: 30, blockedNights: 0, sellableNights: 30, soldNights: 3, rate: 0.1 },
  revenue: {
    room: 3_000_000,
    extras: 450_050,
    total: 3_450_050,
    adr: 1_000_000,
    revpar: 100_000,
    collectedByVilla: 3_000_000,
    collectedByChannel: 0,
    unpriced: { stays: 0, nights: 0, needRate: 0 },
  },
  payments: { total: 500_000, byMethod: { CASH: 500_000, CARD: 0, BANK_TRANSFER: 0, OTHER: 0 } },
  stays: { count: 1, arrivals: 1, averageNights: 3, cancellations: 0 },
  sources: [{ source: 'BOOKING_COM', stays: 1, nights: 3, revenue: 3_000_000, share: 1 }],
  byRoom: [{ id: 'r', name: 'Garden, "upper"', soldNights: 3, blockedNights: 0, occupancy: 0.1, revenue: 3_000_000 }],
  daily: [{ date: '2026-11-01', sold: 1, blocked: 0 }],
  previous: { month: '2026-10', occupancy: null, soldNights: 0, roomRevenue: 0, total: 0, adr: null, revpar: null },
  ...overrides,
});

describe('numbers', () => {
  it('says money in whole rupees, and compactly on an axis', () => {
    expect(formatRupees(4_500_050)).toBe('LKR 45,001');
    expect(formatRupees(0)).toBe('LKR 0');
    expect(compactRupees(950_000)).toBe('9,500');
    expect(compactRupees(4_500_000)).toBe('45K');
    expect(compactRupees(123_456_00)).toBe('123.5K');
    expect(compactRupees(250_000_000)).toBe('2.5M');
    expect(percent(0.614)).toBe('61%');
    expect(percent(null)).toBe('—');
  });

  it('reads and moves months', () => {
    expect(monthLabel('2026-12')).toBe('December 2026');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(readMonth('2026-07')).toBe('2026-07');
    for (const bad of ['2026-13', '2026-7', '', null, 'x', '1999-01']) expect(readMonth(bad)).toBeNull();
  });

  it('ticks whole rooms', () => {
    expect(countTicks(0)).toEqual([0, 1]);
    expect(countTicks(3)).toEqual([0, 1, 2, 3]);
    expect(countTicks(12)).toEqual([0, 3, 6, 9, 12]);
    expect(countTicks(13)).toEqual([0, 4, 8, 12, 16]);
    expect(dayLabel('2026-12-08')).toBe('Tue 8 Dec');
  });
});

describe('deltaOf', () => {
  it('moves occupancy in points and money in percent, named for the month before', () => {
    expect(deltaOf(0.62, 0.5, 'points', '2026-11')).toEqual({
      text: '+12 pts',
      direction: 'up',
      spoken: 'up 12 points on November',
    });
    expect(deltaOf(90, 100, 'percent', '2026-11')).toEqual({
      text: '−10%',
      direction: 'down',
      spoken: 'down 10 percent on November',
    });
    expect(deltaOf(0.5, 0.501, 'points', '2026-11')).toMatchObject({ text: 'Same', direction: 'flat' });
    expect(deltaOf(0.51, 0.5, 'points', '2026-11')?.spoken).toBe('up 1 point on November');
  });

  it('has nothing to say without a month before to compare with', () => {
    expect(deltaOf(100, 0, 'percent', '2026-11')).toBeNull();
    expect(deltaOf(null, 0.5, 'points', '2026-11')).toBeNull();
    expect(deltaOf(0.5, null, 'points', '2026-11')).toBeNull();
  });
});

describe('words', () => {
  it('says what kind of figures these are', () => {
    expect(phaseText({ phase: 'past', month: '2026-11' })).toBe('November is over: these are the final figures.');
    expect(phaseText({ phase: 'current', month: '2026-12' })).toMatch(/^December is under way/);
    expect(phaseText({ phase: 'future', month: '2027-01' })).toMatch(/booked so far/);
  });

  it('says why room revenue is short', () => {
    expect(unpricedText(report())).toBeNull();
    const short = (stays: number, nights: number, needRate: number) =>
      unpricedText(report({ revenue: { ...report().revenue, unpriced: { stays, nights, needRate } } }));
    expect(short(1, 2, 0)).toBe('1 stay has no room charge yet, so room revenue leaves out 2 nights.');
    expect(short(3, 7, 1)).toBe(
      '2 stays have no room charge yet, and 1 dollar charge has no rate to convert at, so room revenue leaves out 7 nights.',
    );
    expect(short(2, 1, 2)).toBe('2 dollar charges have no rate to convert at, so room revenue leaves out 1 night.');
  });

  it('sums up the stays', () => {
    expect(staysText(report())).toBe('1 stay · 1 arrival · 3 nights on average');
    expect(
      staysText(report({ stays: { count: 12, arrivals: 9, averageNights: 3.2, cancellations: 2 } })),
    ).toBe('12 stays · 9 arrivals · 3.2 nights on average · 2 cancelled');
    expect(staysText(report({ stays: { count: 0, arrivals: 0, averageNights: null, cancellations: 0 } }))).toBe(
      '0 stays · 0 arrivals',
    );
  });
});

describe('reportCsv', () => {
  it('writes every block a spreadsheet can read, quoting what needs it', () => {
    const csv = reportCsv(report());
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Report,November 2026');
    expect(lines).toContain('Occupancy %,10.0');
    expect(lines).toContain('Total revenue,34500.50');
    expect(lines).toContain('Average daily rate,10000.00');
    expect(lines).toContain('Booking.com,1,3,100.0,30000.00');
    expect(lines).toContain('"Garden, ""upper""",3,0,10.0,30000.00');
    expect(lines).toContain('Cash,5000.00');
    expect(lines).toContain('Bank transfer,0.00');
    expect(lines).toContain('2026-11-01,1,0');
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
