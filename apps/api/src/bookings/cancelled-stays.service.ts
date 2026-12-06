import { Injectable, NotFoundException } from '@nestjs/common';
import { BookingSource, BookingStatus, BusinessType, Prisma, PropertyKind } from '@prisma/client';
import { encodeCursor, type Cursor } from '../common/cursor.js';
import { nightsBetween, toIsoDate, type IsoDate } from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type CancelledStay = {
  id: string;
  guestName: string;
  room: { id: string; name: string };
  arrival: IsoDate;
  departure: IsoDate;
  nights: number;
  source: BookingSource;
  channelReference: string | null;
  cancelledAt: Date;
  /** Who cancelled it at the desk; null for one a channel withdrew, or a deleted account. */
  cancelledBy: { id: string; name: string } | null;
  /** The channel withdrew it: an imported stay that nobody here cancelled. */
  withdrawnByChannel: boolean;
  bookedAt: Date;
  bookedBy: { id: string; name: string } | null;
  /**
   * What the guest paid the villa before it was cancelled, in rupee cents:
   * money that may have to go back, or be kept as a cancellation fee.
   */
  paid: number;
  invoiceNumber: string | null;
};

export type CancelledList = {
  timezone: string;
  /** Every cancelled stay that matches, not just this page. */
  total: number;
  bookings: CancelledStay[];
  /** Pass back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
};

/**
 * The stays that were cancelled, latest cancellation first.
 *
 * A cancelled stay is kept as a record and drops off every working list,
 * so this is where somebody looks when a guest rings about the booking they
 * cancelled, or when the owner asks what happened to a channel's stay. It
 * reads; it does not undo a cancellation, whose nights may since have been
 * let to somebody else.
 */
@Injectable()
export class CancelledStaysService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    businessId: string,
    options: { search: string | null; cursor: Cursor | null; limit: number },
  ): Promise<CancelledList> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, type: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('This workspace does not have bookings.');
    }

    const where: Prisma.BookingWhereInput = {
      property: { businessId: business.id, kind: PropertyKind.VILLA },
      status: BookingStatus.CANCELLED,
      ...(options.search
        ? {
            OR: [
              { guestName: { contains: options.search, mode: 'insensitive' } },
              { channelReference: { contains: options.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const page: Prisma.BookingWhereInput = options.cursor
      ? {
          AND: [
            where,
            {
              OR: [
                { cancelledAt: { lt: options.cursor.at } },
                { cancelledAt: options.cursor.at, id: { lt: options.cursor.id } },
              ],
            },
          ],
        }
      : where;

    const [total, rows] = await Promise.all([
      this.prisma.booking.count({ where }),
      this.prisma.booking.findMany({
        where: page,
        orderBy: [{ cancelledAt: 'desc' }, { id: 'desc' }],
        take: options.limit + 1,
        select: {
          id: true,
          guestName: true,
          arrivalDate: true,
          departureDate: true,
          source: true,
          channelReference: true,
          externalUid: true,
          cancelledAt: true,
          createdAt: true,
          room: { select: { id: true, name: true } },
          cancelledBy: { select: { id: true, name: true } },
          createdBy: { select: { id: true, name: true } },
          bill: { select: { invoiceNumber: true, payments: { select: { amount: true } } } },
        },
      }),
    ]);

    const more = rows.length > options.limit;
    const shown = more ? rows.slice(0, options.limit) : rows;
    const last = shown[shown.length - 1];

    return {
      timezone: business.timezone,
      total,
      bookings: shown.map((row) => {
        const arrival = toIsoDate(row.arrivalDate);
        const departure = toIsoDate(row.departureDate);
        return {
          id: row.id,
          guestName: row.guestName,
          room: row.room,
          arrival,
          departure,
          nights: nightsBetween(arrival, departure),
          source: row.source,
          channelReference: row.channelReference,
          // `booking_cancelled_has_time` makes this present on every cancelled row.
          cancelledAt: row.cancelledAt ?? row.createdAt,
          cancelledBy: row.cancelledBy,
          withdrawnByChannel: row.cancelledBy === null && row.externalUid !== null,
          bookedAt: row.createdAt,
          bookedBy: row.createdBy,
          paid: row.bill?.payments.reduce((sum, payment) => sum + payment.amount, 0) ?? 0,
          invoiceNumber: row.bill?.invoiceNumber ?? null,
        };
      }),
      nextCursor:
        more && last ? encodeCursor({ at: last.cancelledAt ?? last.createdAt, id: last.id }) : null,
    };
  }
}
