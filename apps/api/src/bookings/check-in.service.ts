import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  BusinessType,
  IdentityDocument,
  Prisma,
  PropertyKind,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { formatLongDate, toIsoDate, todayInZone } from '../common/dates.js';
import { normalizePhone } from '../common/phone.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BookingsService, type BookingSummary } from './bookings.service.js';
import type { CheckInInput } from './check-in.input.js';
import type { AuthUser } from '../auth/auth.types.js';

/** What was recorded when the guest checked in, as the desk reads it back. */
export type CheckInRecord = {
  fullName: string;
  nationality: string;
  documentType: IdentityDocument;
  documentNumber: string;
  phone: string | null;
  email: string | null;
  adults: number;
  children: number;
  companions: string[];
  notes: string | null;
  checkedInAt: Date;
  checkedInBy: { id: string; name: string } | null;
  updatedAt: Date;
};

const RECORD_SELECT = {
  fullName: true,
  nationality: true,
  documentType: true,
  documentNumber: true,
  phone: true,
  email: true,
  adults: true,
  children: true,
  companions: true,
  notes: true,
  checkedInAt: true,
  updatedAt: true,
  checkedInBy: { select: { id: true, name: true } },
} as const;

/**
 * Checking a guest in, and correcting what was recorded.
 *
 * One call does both, because they are the same form: the first save checks
 * the guest in, and a later save of the same booking corrects the details
 * without moving the time they arrived. Saving twice - a double press, or a
 * retry after a lost response - is therefore never a second check-in.
 *
 * The first check-in is held to the stay's own dates on the property's
 * calendar: from the morning of the arrival day until the morning of the
 * departure. A correction is allowed for as long as the booking stands, so a
 * typo in a passport number can still be put right after the guest has left.
 */
@Injectable()
export class CheckInService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
  ) {}

  /** The stay and whatever was recorded for it; `checkIn` is null until then. */
  async read(
    businessId: string,
    bookingId: string,
  ): Promise<{ booking: BookingSummary; checkIn: CheckInRecord | null; today: string }> {
    const stay = await this.requireStay(businessId, bookingId);

    const record = await this.prisma.guestCheckIn.findUnique({
      where: { bookingId: stay.id },
      select: RECORD_SELECT,
    });

    return {
      booking: await this.bookings.readBooking(stay.id),
      checkIn: record ? toRecord(record) : null,
      today: todayInZone(stay.timezone),
    };
  }

  async save(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    input: CheckInInput,
    options: { mayRecordPast?: boolean } = {},
  ): Promise<{ booking: BookingSummary; checkIn: CheckInRecord; firstCheckIn: boolean }> {
    const stay = await this.requireStay(businessId, bookingId);
    const today = todayInZone(stay.timezone);

    const firstCheckIn = await this.prisma.$transaction(async (tx) => {
      // Locked, so a cancellation at this same moment either lands first -
      // and this is refused below - or waits until the guest is checked in,
      // and is then refused itself.
      const [row] = await tx.$queryRaw<
        { status: BookingStatus; arrival_date: Date; departure_date: Date }[]
      >`
        SELECT "status", "arrival_date", "departure_date"
        FROM "booking" WHERE "id" = ${stay.id}::uuid
        FOR UPDATE
      `;

      if (!row || row.status !== BookingStatus.CONFIRMED) {
        throw new ConflictException(
          'This booking has been cancelled, so the guest cannot be checked in.',
        );
      }

      const existing = await tx.guestCheckIn.findUnique({
        where: { bookingId: stay.id },
        select: { bookingId: true },
      });

      const arrival = toIsoDate(row.arrival_date);
      const departure = toIsoDate(row.departure_date);

      if (!existing) {
        if (arrival > today) {
          throw new ConflictException(
            `This stay starts on ${formatLongDate(arrival)}. Check-in opens that day.`,
          );
        }
        // A stay that is over is checked in only to record it after the fact
        // - a direct booking nobody entered while the guest was here - and
        // that is the Owner's to do (`recordPastStays`).
        if (departure <= today && !options.mayRecordPast) {
          throw new ConflictException(
            'This stay has already ended. Only the Owner can record a past stay.',
          );
        }
      }

      const recordedLate = !existing && departure <= today;

      const companions = input.companions as unknown as Prisma.InputJsonValue;

      if (existing) {
        await tx.guestCheckIn.update({
          where: { bookingId: stay.id },
          data: {
            fullName: input.fullName,
            nationality: input.nationality,
            documentType: input.documentType,
            documentNumber: input.documentNumber,
            phone: input.phone,
            email: input.email,
            adults: input.adults,
            children: input.children,
            companions,
            notes: input.notes,
            updatedByUserId: actor.id,
          },
        });
      } else {
        await tx.guestCheckIn.create({
          data: {
            bookingId: stay.id,
            fullName: input.fullName,
            nationality: input.nationality,
            documentType: input.documentType,
            documentNumber: input.documentNumber,
            phone: input.phone,
            email: input.email,
            adults: input.adults,
            children: input.children,
            companions,
            notes: input.notes,
            checkedInByUserId: actor.id,
          },
        });
      }

      // The stay is now under the name of the person who arrived. A booking
      // read from a channel's calendar came in as "Airbnb booking"; this is
      // the first time the villa learns who the guest is.
      // The phone given at check-in is the freshest number for the guest,
      // so it becomes the stay's WhatsApp number - when it can be one.
      const guestPhone = input.phone ? normalizePhone(input.phone) : null;
      await tx.booking.update({
        where: { id: stay.id },
        data: { guestName: input.fullName, ...(guestPhone ? { guestPhone } : {}) },
      });

      // The fact of the check-in, never the document: support staff read
      // this table, and an identity number has no business in it.
      await this.audit.record(
        {
          action: existing ? 'booking.check_in_corrected' : 'booking.checked_in',
          actorUserId: actor.id,
          businessId: stay.businessId,
          metadata: {
            bookingId: stay.id,
            roomId: stay.roomId,
            adults: input.adults,
            children: input.children,
            ...(recordedLate ? { pastStay: true } : {}),
          },
        },
        tx,
      );

      return !existing;
    });

    const record = await this.prisma.guestCheckIn.findUniqueOrThrow({
      where: { bookingId: stay.id },
      select: RECORD_SELECT,
    });

    return {
      booking: await this.bookings.readBooking(stay.id),
      checkIn: toRecord(record),
      firstCheckIn,
    };
  }

  /**
   * A stay of this business's villa.
   *
   * Another business's booking is a 404, the same answer as one that does
   * not exist, so ids cannot be probed through a workspace one belongs to.
   */
  private async requireStay(businessId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        property: {
          businessId,
          kind: PropertyKind.VILLA,
          business: { type: BusinessType.VILLA },
        },
      },
      select: {
        id: true,
        roomId: true,
        property: { select: { businessId: true, business: { select: { timezone: true } } } },
      },
    });

    if (!booking) throw new NotFoundException('Booking not found.');

    return {
      id: booking.id,
      roomId: booking.roomId,
      businessId: booking.property.businessId,
      timezone: booking.property.business.timezone,
    };
  }
}

function toRecord(row: {
  fullName: string;
  nationality: string;
  documentType: IdentityDocument;
  documentNumber: string;
  phone: string | null;
  email: string | null;
  adults: number;
  children: number;
  companions: Prisma.JsonValue;
  notes: string | null;
  checkedInAt: Date;
  updatedAt: Date;
  checkedInBy: { id: string; name: string } | null;
}): CheckInRecord {
  return {
    fullName: row.fullName,
    nationality: row.nationality,
    documentType: row.documentType,
    documentNumber: row.documentNumber,
    phone: row.phone,
    email: row.email,
    adults: row.adults,
    children: row.children,
    companions: Array.isArray(row.companions)
      ? row.companions.filter((name): name is string => typeof name === 'string')
      : [],
    notes: row.notes,
    checkedInAt: row.checkedInAt,
    checkedInBy: row.checkedInBy,
    updatedAt: row.updatedAt,
  };
}
