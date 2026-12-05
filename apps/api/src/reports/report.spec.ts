import { describe, expect, it } from 'vitest';
import { buildReport, monthBounds, previousMonth, type ReportInput, type ReportStay } from './report.js';

const ROOMS = [
  { id: 'r1', name: 'Garden' },
  { id: 'r2', name: 'Lake' },
];

const base = (overrides: Partial<ReportInput> = {}): ReportInput => ({
  month: '2026-11',
  today: '2026-12-06',
  rooms: ROOMS,
  stays: [],
  blocks: [],
  extras: [],
  payments: [],
  cancellations: 0,
  rate: null,
  ...overrides,
});

const stay = (overrides: Partial<ReportStay>): ReportStay => ({
  id: 's',
  roomId: 'r1',
  source: 'DIRECT',
  arrival: '2026-11-10',
  departure: '2026-11-12',
  bill: { roomAmount: 2_000_000, roomCurrency: 'LKR', lockedRate: null, collectedBy: 'VILLA' },
  ...overrides,
});

describe('monthBounds and previousMonth', () => {
  it('reads a month and refuses anything else', () => {
    expect(monthBounds('2026-12')).toEqual({ from: '2026-12-01', to: '2027-01-01' });
    expect(monthBounds('2026-02')).toEqual({ from: '2026-02-01', to: '2026-03-01' });
    for (const bad of ['2026-13', '2026-00', '26-12', '2026-1', '1999-12', 'december']) {
      expect(monthBounds(bad)).toBeNull();
    }
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-12')).toBe('2026-11');
  });
});

describe('buildReport', () => {
  it('says an empty month plainly', () => {
    const report = buildReport(base());
    expect(report).toMatchObject({
      days: 30,
      phase: 'past',
      rooms: 2,
      occupancy: { roomNights: 60, blockedNights: 0, sellableNights: 60, soldNights: 0, rate: 0 },
      revenue: { room: 0, extras: 0, total: 0, adr: null, revpar: 0 },
      stays: { count: 0, arrivals: 0, averageNights: null },
      sources: [],
    });
    expect(report.daily).toHaveLength(30);
    expect(buildReport(base({ rooms: [] })).occupancy.rate).toBeNull();
  });

  it('knows whether the month is over, under way or to come', () => {
    expect(buildReport(base({ today: '2026-11-30' })).phase).toBe('current');
    expect(buildReport(base({ today: '2026-11-01' })).phase).toBe('current');
    expect(buildReport(base({ today: '2026-10-31' })).phase).toBe('future');
  });

  it('counts a night in the month it is slept in, and splits the charge the same way', () => {
    // 29 Nov to 2 Dec: two nights in November, one in December; LKR 30,000.
    const across = stay({ arrival: '2026-11-29', departure: '2026-12-02', bill: { roomAmount: 3_000_000, roomCurrency: 'LKR', lockedRate: null, collectedBy: 'VILLA' } });
    const november = buildReport(base({ stays: [across] }));
    expect(november.occupancy.soldNights).toBe(2);
    expect(november.revenue.room).toBe(2_000_000);
    expect(november.stays).toMatchObject({ count: 1, arrivals: 1, averageNights: 3 });
    const december = buildReport(base({ month: '2026-12', stays: [across] }));
    expect(december.occupancy.soldNights).toBe(1);
    expect(december.revenue.room).toBe(1_000_000);
    expect(december.stays.arrivals).toBe(0);
    expect(december.daily[0]).toEqual({ date: '2026-12-01', sold: 1, blocked: 0 });
    expect(december.daily[1].sold).toBe(0);
  });

  it('takes nights off sale out of occupancy, and works ADR and RevPAR on what was left', () => {
    const report = buildReport(
      base({
        stays: [
          stay({ id: 'a', arrival: '2026-11-01', departure: '2026-11-11' }), // 10 nights, LKR 20,000
          stay({ id: 'b', roomId: 'r2', arrival: '2026-11-05', departure: '2026-11-10', bill: { roomAmount: 1_000_000, roomCurrency: 'LKR', lockedRate: null, collectedBy: 'CHANNEL' }, source: 'BOOKING_COM' }),
        ],
        blocks: [{ roomId: 'r2', start: '2026-11-21', end: '2026-12-05' }],
      }),
    );
    expect(report.occupancy).toEqual({
      roomNights: 60,
      blockedNights: 10,
      sellableNights: 50,
      soldNights: 15,
      rate: 0.3,
    });
    expect(report.revenue).toMatchObject({
      room: 3_000_000,
      adr: 200_000,
      revpar: 60_000,
      collectedByVilla: 2_000_000,
      collectedByChannel: 1_000_000,
    });
    expect(report.byRoom).toEqual([
      { id: 'r1', name: 'Garden', soldNights: 10, blockedNights: 0, occupancy: 10 / 30, revenue: 2_000_000 },
      { id: 'r2', name: 'Lake', soldNights: 5, blockedNights: 10, occupancy: 0.25, revenue: 1_000_000 },
    ]);
    expect(report.daily[20]).toEqual({ date: '2026-11-21', sold: 0, blocked: 1 });
    expect(report.sources).toEqual([
      { source: 'DIRECT', stays: 1, nights: 10, revenue: 2_000_000, share: 10 / 15 },
      { source: 'BOOKING_COM', stays: 1, nights: 5, revenue: 1_000_000, share: 5 / 15 },
    ]);
  });

  it('converts a dollar charge at its locked rate, or the rate now, and counts what it cannot price', () => {
    const usd = (lockedRate: number | null) =>
      ({ roomAmount: 10_000, roomCurrency: 'USD', lockedRate, collectedBy: 'VILLA' }) as const;
    const stays = [
      stay({ id: 'locked', arrival: '2026-11-01', departure: '2026-11-02', bill: usd(3_000_000) }),
      stay({ id: 'open', arrival: '2026-11-02', departure: '2026-11-03', bill: usd(null) }),
      stay({ id: 'none', roomId: 'r2', bill: null }),
      stay({ id: 'blank', roomId: 'r2', arrival: '2026-11-20', departure: '2026-11-23', bill: { roomAmount: null, roomCurrency: 'LKR', lockedRate: null, collectedBy: 'VILLA' } }),
    ];
    // $100 at 300 locked, and at 290 now.
    const withRate = buildReport(base({ stays, rate: 2_900_000 }));
    expect(withRate.revenue.room).toBe(3_000_000 + 2_900_000);
    expect(withRate.revenue.unpriced).toEqual({ stays: 2, nights: 5, needRate: 0 });
    expect(withRate.revenue.adr).toBe(2_950_000);
    expect(withRate.occupancy.soldNights).toBe(7);

    const noRate = buildReport(base({ stays, rate: null }));
    expect(noRate.revenue.room).toBe(3_000_000);
    expect(noRate.revenue.unpriced).toEqual({ stays: 3, nights: 6, needRate: 1 });
  });

  it('counts extras and payments on the day they happened', () => {
    const report = buildReport(
      base({
        extras: [
          { amount: 150_000, date: '2026-11-30' },
          { amount: 99_900, date: '2026-12-01' },
          { amount: 50_000, date: '2026-10-31' },
        ],
        payments: [
          { amount: 500_000, method: 'CASH', date: '2026-11-01' },
          { amount: 250_000, method: 'CARD', date: '2026-11-15' },
          { amount: 100_000, method: 'CASH', date: '2026-11-15' },
          { amount: 900_000, method: 'BANK_TRANSFER', date: '2026-12-01' },
        ],
      }),
    );
    expect(report.revenue).toMatchObject({ extras: 150_000, total: 150_000 });
    expect(report.payments).toEqual({
      total: 850_000,
      byMethod: { CASH: 600_000, CARD: 250_000, BANK_TRANSFER: 0, OTHER: 0 },
    });
  });

  it('leaves out a stay in a room it does not know, and orders sources busiest first', () => {
    const report = buildReport(
      base({
        stays: [
          stay({ id: 'x', roomId: 'gone' }),
          stay({ id: 'a', source: 'AIRBNB', arrival: '2026-11-01', departure: '2026-11-02' }),
          stay({ id: 'b', source: 'AGODA', roomId: 'r2', arrival: '2026-11-01', departure: '2026-11-05' }),
        ],
      }),
    );
    expect(report.occupancy.soldNights).toBe(5);
    expect(report.sources.map((s) => s.source)).toEqual(['AGODA', 'AIRBNB']);
    expect(report.stays.averageNights).toBe(2.5);
  });
});
