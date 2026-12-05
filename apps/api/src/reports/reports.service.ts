import { Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus, BusinessType, PropertyKind } from '@prisma/client';
import { addDays, dateInZone, toDateColumn, toIsoDate, todayInZone, type IsoDate } from '../common/dates.js';
import type { Currency } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RATE_CURRENCY } from '../billing/exchange-rate.service.js';
import { buildReport, monthBounds, previousMonth, type Report } from './report.js';

/** The headline figures of the month before, to compare against. */
export type ReportComparison = {
  month: string;
  occupancy: number | null;
  soldNights: number;
  roomRevenue: number;
  total: number;
  adr: number | null;
  revpar: number | null;
};

export type ReportView = Report & {
  timezone: string;
  /** The dollar rate an open bill's dollar charge was counted at. */
  rate: number | null;
  previous: ReportComparison;
};

/**
 * Reads a villa's month and hands it to `buildReport`.
 *
 * Read-only, and five queries a month (the month before is read the same
 * way, for the comparison). A villa has a handful of rooms and a few dozen
 * stays a month, so the rows are added up here rather than in SQL, where
 * the rules - a stay split across two months, a dollar bill at its own rate
 * - would be much harder to read and to test.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** One month, "2026-12"; null for the current one on the villa's calendar. */
  async month(businessId: string, month: string | null): Promise<ReportView> {
    const villa = await this.requireVilla(businessId);
    const today = todayInZone(villa.timezone);
    const chosen = month ?? today.slice(0, 7);
    const rateRow = await this.prisma.exchangeRate.findUnique({
      where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
      select: { houseRate: true, marketRate: true },
    });
    const rate = rateRow?.houseRate ?? rateRow?.marketRate ?? null;

    const [report, before] = await Promise.all([
      this.read(villa, chosen, today, rate),
      this.read(villa, previousMonth(chosen), today, rate),
    ]);

    return {
      ...report,
      timezone: villa.timezone,
      rate,
      previous: {
        month: before.month,
        occupancy: before.occupancy.rate,
        soldNights: before.occupancy.soldNights,
        roomRevenue: before.revenue.room,
        total: before.revenue.total,
        adr: before.revenue.adr,
        revpar: before.revenue.revpar,
      },
    };
  }

  private async read(
    villa: { id: string; timezone: string },
    month: string,
    today: IsoDate,
    rate: number | null,
  ): Promise<Report> {
    const bounds = monthBounds(month);
    if (!bounds) throw new Error(`Not a month: ${month}`);
    const { from, to } = bounds;
    const property = { businessId: villa.id, kind: PropertyKind.VILLA };
    // A day either side, so an instant on the villa's first or last day is
    // fetched whatever the zone; the day each falls on is decided below.
    const after = toDateColumn(addDays(from, -1));
    const before = toDateColumn(addDays(to, 1));
    const inMonth = (instant: Date) => {
      const date = dateInZone(instant, villa.timezone);
      return date >= from && date < to;
    };

    const [rooms, stays, blocks, lines, payments, cancelled] = await Promise.all([
      this.prisma.room.findMany({
        where: { property },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.booking.findMany({
        where: {
          property,
          status: BookingStatus.CONFIRMED,
          arrivalDate: { lt: toDateColumn(to) },
          departureDate: { gt: toDateColumn(from) },
        },
        select: {
          id: true,
          roomId: true,
          source: true,
          arrivalDate: true,
          departureDate: true,
          bill: {
            select: { roomAmount: true, roomCurrency: true, lockedRate: true, collectedBy: true },
          },
        },
      }),
      this.prisma.roomBlock.findMany({
        where: {
          property,
          startDate: { lt: toDateColumn(to) },
          endDate: { gt: toDateColumn(from) },
        },
        select: { roomId: true, startDate: true, endDate: true },
      }),
      this.prisma.billLine.findMany({
        where: {
          createdAt: { gte: after, lt: before },
          bill: { businessId: villa.id, booking: { status: BookingStatus.CONFIRMED } },
        },
        select: { unitPrice: true, quantity: true, createdAt: true },
      }),
      this.prisma.payment.findMany({
        where: { receivedAt: { gte: after, lt: before }, bill: { businessId: villa.id } },
        select: { amount: true, method: true, receivedAt: true },
      }),
      this.prisma.booking.findMany({
        where: {
          property,
          status: BookingStatus.CANCELLED,
          cancelledAt: { gte: after, lt: before },
        },
        select: { cancelledAt: true },
      }),
    ]);

    return buildReport({
      month,
      today,
      rooms,
      stays: stays.map((stay) => ({
        id: stay.id,
        roomId: stay.roomId,
        source: stay.source,
        arrival: toIsoDate(stay.arrivalDate),
        departure: toIsoDate(stay.departureDate),
        bill: stay.bill && { ...stay.bill, roomCurrency: stay.bill.roomCurrency as Currency },
      })),
      blocks: blocks.map((block) => ({
        roomId: block.roomId,
        start: toIsoDate(block.startDate),
        end: toIsoDate(block.endDate),
      })),
      extras: lines.map((line) => ({
        amount: line.unitPrice * line.quantity,
        date: dateInZone(line.createdAt, villa.timezone),
      })),
      payments: payments.map((payment) => ({
        amount: payment.amount,
        method: payment.method,
        date: dateInZone(payment.receivedAt, villa.timezone),
      })),
      cancellations: cancelled.filter(({ cancelledAt }) => cancelledAt && inMonth(cancelledAt)).length,
      rate,
    });
  }

  private async requireVilla(businessId: string): Promise<{ id: string; timezone: string }> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, type: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('Reports are for a villa: this workspace has no rooms.');
    }
    return { id: business.id, timezone: business.timezone };
  }
}
