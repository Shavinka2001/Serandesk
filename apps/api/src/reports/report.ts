import type { BookingSource, PaymentCollector, PaymentMethod } from '@prisma/client';
import { addDays, nightsBetween, type IsoDate } from '../common/dates.js';
import { toLkr, type Currency } from '../common/money.js';

/**
 * One month of a villa, in figures: how full it was, what it earned, where
 * the guests came from and what came in through the till.
 *
 * Pure: the service reads the rows and this adds them up, so every rule
 * below is tested without a database.
 *
 * The rules, the way hotels count:
 *
 * - **A night belongs to the month it is slept in.** A stay from 30 Nov to
 *   3 Dec is one night of November and two of December, and its room charge
 *   is split the same way, night by night.
 * - **Occupancy** is nights sold over nights the rooms could be sold: a
 *   night a room is off sale (a block) is taken out of both sides.
 * - **Room revenue** is the room charge on each stay's bill, in rupees; a
 *   dollar charge at the rate its bill was finalised at, or at the rate in
 *   use now while it is open. It includes what a channel collected: that is
 *   still the room's earning, and it is shown apart.
 * - A stay **with no room charge yet** - or a dollar one with no rate to
 *   convert it at - earns nothing in the figures, and is counted, so the
 *   page can say the revenue is short by that much and why.
 * - **Extras** count on the day they were added to a bill, and **payments**
 *   on the day they were received: that is when the money moved.
 * - **ADR** (average daily rate) is room revenue over the priced nights sold;
 *   **RevPAR** is room revenue over the nights that could be sold.
 */

export const REPORT_SOURCES = [
  'DIRECT',
  'BOOKING_COM',
  'AIRBNB',
  'AGODA',
  'EXPEDIA',
  'OTHER',
] as const satisfies readonly BookingSource[];

export const REPORT_METHODS = ['CASH', 'CARD', 'BANK_TRANSFER', 'OTHER'] as const satisfies readonly PaymentMethod[];

export type ReportRoom = { id: string; name: string };

export type ReportStay = {
  id: string;
  roomId: string;
  source: BookingSource;
  arrival: IsoDate;
  departure: IsoDate;
  /** The stay's bill; null while it has none. */
  bill: {
    roomAmount: number | null;
    roomCurrency: Currency;
    lockedRate: number | null;
    collectedBy: PaymentCollector;
  } | null;
};

export type ReportBlock = { roomId: string; start: IsoDate; end: IsoDate };

export type ReportInput = {
  /** "2026-12". */
  month: string;
  today: IsoDate;
  rooms: ReportRoom[];
  /** Confirmed stays with at least one night in the month. */
  stays: ReportStay[];
  blocks: ReportBlock[];
  /** Extras on confirmed stays' bills, on the villa's calendar day they were added. */
  extras: { amount: number; date: IsoDate }[];
  /** Payments, on the villa's calendar day they were received. */
  payments: { amount: number; method: PaymentMethod; date: IsoDate }[];
  /** Bookings cancelled during the month. */
  cancellations: number;
  /** The dollar rate in use now, for an open bill's dollar charge. */
  rate: number | null;
};

export type ReportDay = { date: IsoDate; sold: number; blocked: number };

export type Report = {
  month: string;
  /** First day of the month. */
  from: IsoDate;
  /** The first day of the next month. */
  to: IsoDate;
  days: number;
  /** Whether the month is over, under way, or still to come. */
  phase: 'past' | 'current' | 'future';
  currency: 'LKR';
  rooms: number;
  occupancy: {
    /** Rooms × days. */
    roomNights: number;
    /** Nights a room was off sale. */
    blockedNights: number;
    /** Nights that could be sold: room nights less the blocked ones. */
    sellableNights: number;
    soldNights: number;
    /** Sold over sellable, 0..1; null when nothing could be sold. */
    rate: number | null;
  };
  revenue: {
    room: number;
    extras: number;
    total: number;
    /** Room revenue over priced nights sold; null when none were priced. */
    adr: number | null;
    /** Room revenue over sellable nights; null when nothing could be sold. */
    revpar: number | null;
    /** The part of room revenue the villa collects itself. */
    collectedByVilla: number;
    /** The part a channel collected from the guest. */
    collectedByChannel: number;
    /** Stays with nights this month that have no room charge to count. */
    unpriced: { stays: number; nights: number; needRate: number };
  };
  /** Money received this month, by how. */
  payments: { total: number; byMethod: Record<(typeof REPORT_METHODS)[number], number> };
  /** Stays with at least one night this month, arrivals this month, average length. */
  stays: { count: number; arrivals: number; averageNights: number | null; cancellations: number };
  /** Every source, busiest first; sources with nothing are left out. */
  sources: {
    source: BookingSource;
    stays: number;
    nights: number;
    revenue: number;
    /** Share of nights sold, 0..1. */
    share: number;
  }[];
  /** Every room, in the order given. */
  byRoom: {
    id: string;
    name: string;
    soldNights: number;
    blockedNights: number;
    /** 0..1; null when the room was off sale all month. */
    occupancy: number | null;
    revenue: number;
  }[];
  /** One entry a day: rooms sold, rooms off sale. */
  daily: ReportDay[];
};

/** The month's first day and the next month's, or null for a bad "YYYY-MM". */
export function monthBounds(month: string): { from: IsoDate; to: IsoDate } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  if (year < 2000 || year > 2100 || index < 1 || index > 12) return null;
  const from = `${match[1]}-${match[2]}-01`;
  const next = index === 12 ? `${year + 1}-01-01` : `${match[1]}-${String(index + 1).padStart(2, '0')}-01`;
  return { from, to: next };
}

/** The month before "YYYY-MM". */
export function previousMonth(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return index === 1 ? `${year - 1}-12` : `${year}-${String(index - 1).padStart(2, '0')}`;
}

const later = (a: IsoDate, b: IsoDate) => (a > b ? a : b);
const earlier = (a: IsoDate, b: IsoDate) => (a < b ? a : b);

/** The nights of `[start, end)` that fall in `[from, to)`. */
function overlap(start: IsoDate, end: IsoDate, from: IsoDate, to: IsoDate): number {
  const first = later(start, from);
  const last = earlier(end, to);
  return first < last ? nightsBetween(first, last) : 0;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export function buildReport(input: ReportInput): Report {
  const bounds = monthBounds(input.month);
  if (!bounds) throw new Error(`Not a month: ${input.month}`);
  const { from, to } = bounds;
  const days = nightsBetween(from, to);

  const roomIndex = new Map(input.rooms.map((room, index) => [room.id, index]));
  const daily: ReportDay[] = Array.from({ length: days }, (_, i) => ({
    date: addDays(from, i),
    sold: 0,
    blocked: 0,
  }));
  const roomSold = input.rooms.map(() => 0);
  const roomBlocked = input.rooms.map(() => 0);
  const roomRevenue = input.rooms.map(() => 0);

  const mark = (start: IsoDate, end: IsoDate, key: 'sold' | 'blocked') => {
    const first = later(start, from);
    const last = earlier(end, to);
    for (let date = first; date < last; date = addDays(date, 1)) {
      daily[nightsBetween(from, date)][key] += 1;
    }
  };

  // Blocks: nights off sale.
  let blockedNights = 0;
  for (const block of input.blocks) {
    const index = roomIndex.get(block.roomId);
    if (index === undefined) continue;
    const nights = overlap(block.start, block.end, from, to);
    if (nights === 0) continue;
    blockedNights += nights;
    roomBlocked[index] += nights;
    mark(block.start, block.end, 'blocked');
  }

  // Stays: nights sold, and the room charge split across them.
  let soldNights = 0;
  let pricedNights = 0;
  let roomTotal = 0;
  let byVilla = 0;
  let byChannel = 0;
  let arrivals = 0;
  let unpricedStays = 0;
  let unpricedNights = 0;
  let needRate = 0;
  const sources = new Map<BookingSource, { stays: number; nights: number; revenue: number }>();

  for (const stay of input.stays) {
    const index = roomIndex.get(stay.roomId);
    if (index === undefined) continue;
    const nights = overlap(stay.arrival, stay.departure, from, to);
    if (nights === 0) continue;

    soldNights += nights;
    roomSold[index] += nights;
    mark(stay.arrival, stay.departure, 'sold');
    if (stay.arrival >= from && stay.arrival < to) arrivals += 1;

    const source = sources.get(stay.source) ?? { stays: 0, nights: 0, revenue: 0 };
    source.stays += 1;
    source.nights += nights;
    sources.set(stay.source, source);

    const bill = stay.bill;
    const whole =
      bill && bill.roomAmount !== null
        ? toLkr(bill.roomAmount, bill.roomCurrency, bill.lockedRate ?? input.rate)
        : null;
    if (whole === null) {
      unpricedStays += 1;
      unpricedNights += nights;
      if (bill && bill.roomAmount !== null) needRate += 1;
      continue;
    }

    const stayNights = nightsBetween(stay.arrival, stay.departure);
    const share = stayNights === nights ? whole : Math.round((whole * nights) / stayNights);
    pricedNights += nights;
    roomTotal += share;
    roomRevenue[index] += share;
    source.revenue += share;
    if (bill?.collectedBy === 'CHANNEL') byChannel += share;
    else byVilla += share;
  }

  const roomNights = input.rooms.length * days;
  const sellableNights = roomNights - blockedNights;
  const extras = input.extras
    .filter(({ date }) => date >= from && date < to)
    .reduce((sum, { amount }) => sum + amount, 0);

  const byMethod = { CASH: 0, CARD: 0, BANK_TRANSFER: 0, OTHER: 0 };
  let paid = 0;
  for (const payment of input.payments) {
    if (payment.date < from || payment.date >= to) continue;
    byMethod[payment.method] += payment.amount;
    paid += payment.amount;
  }

  const counted = [...sources.values()].reduce((sum, s) => sum + s.stays, 0);

  return {
    month: input.month,
    from,
    to,
    days,
    phase: input.today >= to ? 'past' : input.today < from ? 'future' : 'current',
    currency: 'LKR',
    rooms: input.rooms.length,
    occupancy: {
      roomNights,
      blockedNights,
      sellableNights,
      soldNights,
      rate: ratio(soldNights, sellableNights),
    },
    revenue: {
      room: roomTotal,
      extras,
      total: roomTotal + extras,
      adr: pricedNights > 0 ? Math.round(roomTotal / pricedNights) : null,
      revpar: sellableNights > 0 ? Math.round(roomTotal / sellableNights) : null,
      collectedByVilla: byVilla,
      collectedByChannel: byChannel,
      unpriced: { stays: unpricedStays, nights: unpricedNights, needRate },
    },
    payments: { total: paid, byMethod },
    stays: {
      count: counted,
      arrivals,
      averageNights:
        counted > 0
          ? Math.round(
              (input.stays
                .filter((stay) => roomIndex.has(stay.roomId) && overlap(stay.arrival, stay.departure, from, to) > 0)
                .reduce((sum, stay) => sum + nightsBetween(stay.arrival, stay.departure), 0) /
                counted) *
                10,
            ) / 10
          : null,
      cancellations: input.cancellations,
    },
    sources: REPORT_SOURCES.filter((source) => sources.has(source))
      .map((source) => {
        const s = sources.get(source)!;
        return { source, ...s, share: soldNights > 0 ? s.nights / soldNights : 0 };
      })
      .sort((a, b) => b.nights - a.nights || b.revenue - a.revenue),
    byRoom: input.rooms.map((room, index) => ({
      id: room.id,
      name: room.name,
      soldNights: roomSold[index],
      blockedNights: roomBlocked[index],
      occupancy: ratio(roomSold[index], days - roomBlocked[index]),
      revenue: roomRevenue[index],
    })),
    daily,
  };
}
