import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingSource,
  BookingStatus,
  BusinessType,
  PropertyKind,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { BillsService, type BillStay, type BillView } from '../billing/bills.service.js';
import { toIsoDate, todayInZone, type IsoDate } from '../common/dates.js';
import { fieldError } from '../common/field-error.js';
import { formatMoney } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { markRoomDirty } from './housekeeping.service.js';
import { BookingsService, type BookingSummary } from './bookings.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/** At most this many characters say how an unpaid balance will be settled. */
export const MAX_BALANCE_NOTE = 200;

/** What was recorded when the guest left, as the desk reads it back. */
export type CheckOutRecord = {
  checkedOutAt: Date;
  checkedOutBy: { id: string; name: string } | null;
  /** Rupee cents still owed to the villa when the guest left; 0 when settled. */
  balanceDue: number;
  /** How that balance will be settled; null when nothing was left owing. */
  balanceNote: string | null;
};

/** What a check-out request may carry. Both parts are optional. */
export type CheckOutInput = {
  /** How an unpaid balance will be settled. Required only when one is left. */
  balanceNote: string | null;
  /**
   * The balance the desk was looking at when it pressed the button, in rupee
   * cents. When given and no longer true, the check-out is refused rather
   * than settling a bill the person has not seen.
   */
  expectedDue: number | null | undefined;
};

const RECORD_SELECT = {
  checkedOutAt: true,
  balanceDue: true,
  balanceNote: true,
  checkedOutBy: { select: { id: true, name: true } },
} as const;

/**
 * Checking a guest out: the end of a stay at the desk.
 *
 * One press does three things, in one transaction, so none of them can be
 * left half done by a dropped connection or a second desk:
 *
 *   - the bill is finalised, if it is still open: it gets its invoice number
 *     and keeps its dollar rate;
 *   - the balance is settled or, when the guest leaves owing something, the
 *     desk says how it will be paid - a guest never leaves owing money
 *     without a sentence saying so;
 *   - the check-out is recorded, with who pressed it and when.
 *
 * The rules, and why each is in the transaction rather than before it:
 *
 *   - The booking row is locked first and the bill row second. No other path
 *     takes those two locks in the other order, so this cannot deadlock with
 *     a check-in, a cancellation, a payment or a finalise at another desk.
 *   - Only a checked-in guest is checked out. The database holds this too:
 *     the check-out's key is a foreign key to the check-in.
 *   - Pressing it twice is one check-out. A second press - a retry after a
 *     lost response, or a colleague at the same moment - answers with the
 *     first, marked `alreadyCheckedOut`, and writes nothing.
 *   - `expectedDue`, when sent, must still be the balance. A bill that
 *     changed while the sheet was open (an extra added at the bar, a payment
 *     taken at the other desk) is refused with the new figure, so nobody
 *     settles an amount they have not seen.
 *   - A guest who has paid more than the bill is not checked out: the
 *     difference is owed back, and the Owner corrects the bill first.
 *
 * An early departure is allowed - guests leave early - and the stay's dates
 * are left as booked: the remaining nights stay held, as a channel's
 * calendar still has them. A late check-out recorded after the departure day
 * is allowed too, because the desk forgetting to press the button must not
 * make it impossible to press later.
 */
@Injectable()
export class CheckOutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
    private readonly bills: BillsService,
  ) {}

  /**
   * Everything the check-out sheet shows: the stay, its bill, and the
   * check-out if it has happened. The bill is started if the stay has none.
   */
  async read(
    businessId: string,
    bookingId: string,
  ): Promise<{
    booking: BookingSummary;
    checkOut: CheckOutRecord | null;
    bill: BillView;
    today: IsoDate;
  }> {
    const stay = await this.requireStay(businessId, bookingId);
    const [{ bill }, booking, checkOut] = await Promise.all([
      this.bills.read(businessId, stay.id),
      this.bookings.readBooking(stay.id),
      this.readRecord(stay.id),
    ]);

    return { booking, checkOut, bill, today: todayInZone(stay.timezone) };
  }

  async checkOut(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    input: CheckOutInput,
  ): Promise<{
    booking: BookingSummary;
    checkOut: CheckOutRecord;
    bill: BillView;
    alreadyCheckedOut: boolean;
  }> {
    const stay = await this.requireStay(businessId, bookingId);
    await this.bills.prepareForCheckOut(stay);
    const today = todayInZone(stay.timezone);

    // The record this call wrote, or null when the stay was already out.
    const written = await this.prisma.$transaction(
      async (tx) => {
        // The booking row is locked first. The check-in and check-out are
        // read by a second statement, after the lock, on purpose: a row-locking
        // SELECT that waited for a colleague's check-out to commit re-reads
        // only the locked row itself, and would still see the joined
        // check-out as absent from the moment it started. Two desks pressing
        // at once would then both try to write one. A fresh statement sees
        // what was committed while it waited.
        const [locked] = await tx.$queryRaw<{ status: BookingStatus; departure_date: Date }[]>`
          SELECT "status", "departure_date"
          FROM "booking" WHERE "id" = ${stay.id}::uuid
          FOR UPDATE
        `;
        const checkIn = locked
          ? await tx.guestCheckIn.findUnique({
              where: { bookingId: stay.id },
              select: { checkOut: { select: { bookingId: true } } },
            })
          : null;
        const row = locked && {
          ...locked,
          checked_in: checkIn !== null,
          checked_out: checkIn?.checkOut != null,
        };

        if (!row || row.status !== BookingStatus.CONFIRMED) {
          throw new ConflictException(
            'This booking has been cancelled, so there is no guest to check out.',
          );
        }

        if (!row.checked_in) {
          throw new ConflictException(
            'This guest was never checked in, so they cannot be checked out.',
          );
        }

        // Already done: the first press is the one that happened. Answered
        // before anything about the balance is looked at, so a retry of a
        // check-out that succeeded always succeeds.
        if (row.checked_out) return null;

        const bill = await this.bills.lockAndView(tx, stay);
        const current = bill.view;

        if (current.status !== 'FINAL' && current.problems.length > 0) {
          throw new ConflictException(current.problems[0]);
        }

        const due = current.totals.due;
        if (due === null) {
          throw new ConflictException(
            'The bill has no room charge yet. Enter it on the bill before checking out.',
          );
        }

        if (
          input.expectedDue !== undefined &&
          input.expectedDue !== null &&
          input.expectedDue !== due
        ) {
          throw new ConflictException(
            `The bill changed while it was open: the balance is now ${formatMoney(Math.max(due, 0))}. ` +
              'Check it and check out again.',
          );
        }

        if (due < 0) {
          throw new ConflictException(
            `The villa has received ${formatMoney(-due)} more than this bill. ` +
              'The Owner needs to reopen the bill and correct it before the guest checks out.',
          );
        }

        if (due > 0 && !input.balanceNote) {
          throw fieldError(
            'balanceNote',
            `The guest still owes ${formatMoney(due)}. Record the payment, or say how it will be settled.`,
          );
        }

        const { invoiceNumber } = await this.bills.finalizeWithin(tx, actor, stay, bill);

        const record = await tx.guestCheckOut.create({
          data: {
            bookingId: stay.id,
            checkedOutByUserId: actor.id,
            balanceDue: due,
            // A note is kept only for money left owing; with nothing owed it
            // would describe a settlement that did not happen.
            balanceNote: due > 0 ? input.balanceNote : null,
          },
          select: RECORD_SELECT,
        });

        // The guest has left the room: it needs cleaning before the next one.
        // Not for a stay that ended before today - a past stay recorded after
        // the fact, or a check-out pressed days late. That room was cleaned
        // long ago and may hold another guest now; marking it dirty would
        // send housekeeping to a room that is ready or occupied.
        const departedEarlier = toIsoDate(row.departure_date) < today;
        if (!departedEarlier) await markRoomDirty(tx, stay.roomId, actor.id);

        await this.audit.record(
          {
            action: 'booking.checked_out',
            actorUserId: actor.id,
            businessId: stay.businessId,
            metadata: {
              bookingId: stay.id,
              roomId: stay.roomId,
              invoiceNumber,
              balanceDue: due,
              early: toIsoDate(row.departure_date) > today,
              ...(departedEarlier ? { pastStay: true } : {}),
            },
          },
          tx,
        );

        return record;
      },
      // Each statement in here is a round trip to the database, and the
      // database may be a continent away from the API. The default five
      // seconds was measured to be too close: a slow moment rolled a real
      // check-out back. The work is bounded - a fixed handful of statements,
      // nothing that waits on the network - so a longer ceiling only matters
      // when the database itself is slow, and then it is the right call.
      { maxWait: 10_000, timeout: 20_000 },
    );

    // Read back side by side: three independent reads, one round trip's wait.
    const [record, bill, booking] = await Promise.all([
      written ?? this.readRecord(stay.id),
      this.bills.viewOf(stay.id),
      this.bookings.readBooking(stay.id),
    ]);

    // Written by this call or by the one before it; either way it is there.
    if (!record) {
      throw new ConflictException('The check-out could not be read back. Please try again.');
    }

    return { booking, checkOut: record, bill, alreadyCheckedOut: written === null };
  }

  /**
   * Undoes a check-out pressed by mistake: the guest is in house again.
   *
   * The bill is left final, with its number. Undoing the check-out is about
   * where the guest is, not about what they were charged; an Owner reopens
   * the bill for that. Safe to repeat: a stay that is not checked out comes
   * back as it is, with `undone: false`.
   */
  async undo(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
  ): Promise<{ booking: BookingSummary; undone: boolean }> {
    const stay = await this.requireStay(businessId, bookingId);

    const undone = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "booking" WHERE "id" = ${stay.id}::uuid FOR UPDATE`;

      const removed = await tx.guestCheckOut.deleteMany({ where: { bookingId: stay.id } });
      if (removed.count === 0) return false;

      await this.audit.record(
        {
          action: 'booking.check_out_undone',
          actorUserId: actor.id,
          businessId: stay.businessId,
          metadata: { bookingId: stay.id, roomId: stay.roomId },
        },
        tx,
      );

      return true;
    });

    return { booking: await this.bookings.readBooking(stay.id), undone };
  }

  /* -------------------------------------------------------------- */

  private async readRecord(bookingId: string): Promise<CheckOutRecord | null> {
    return this.prisma.guestCheckOut.findUnique({
      where: { bookingId },
      select: RECORD_SELECT,
    });
  }

  /**
   * A stay of this business's villa.
   *
   * Another business's booking is a 404, the same answer as one that does
   * not exist, so ids cannot be probed through a workspace one belongs to.
   */
  private async requireStay(
    businessId: string,
    bookingId: string,
  ): Promise<BillStay & { roomId: string }> {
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
        status: true,
        source: true,
        property: { select: { businessId: true, business: { select: { timezone: true } } } },
      },
    });

    if (!booking) throw new NotFoundException('Booking not found.');

    return {
      id: booking.id,
      roomId: booking.roomId,
      businessId: booking.property.businessId,
      timezone: booking.property.business.timezone,
      status: booking.status,
      source: booking.source as BookingSource,
    };
  }
}

/**
 * The request body, read strictly.
 *
 * `balanceNote` is tidied the way every short note in the product is - inner
 * whitespace collapsed, ends trimmed - and a blank one is no note at all.
 * `expectedDue` is a whole number of rupee cents, or absent.
 */
export function parseCheckOut(body: unknown): CheckOutInput {
  const source = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};

  let balanceNote: string | null = null;
  if (source.balanceNote !== undefined && source.balanceNote !== null) {
    if (typeof source.balanceNote !== 'string') {
      errors.balanceNote = 'Write how the balance will be settled.';
    } else {
      const text = source.balanceNote.trim().replace(/\s+/g, ' ');
      if (text.length > MAX_BALANCE_NOTE) {
        errors.balanceNote = `Use at most ${MAX_BALANCE_NOTE} characters.`;
      } else {
        balanceNote = text || null;
      }
    }
  }

  let expectedDue: number | null | undefined;
  if (source.expectedDue === undefined) expectedDue = undefined;
  else if (source.expectedDue === null) expectedDue = null;
  else if (typeof source.expectedDue === 'number' && Number.isSafeInteger(source.expectedDue)) {
    expectedDue = source.expectedDue;
  } else {
    errors.expectedDue = 'expectedDue: must be a whole number of cents';
  }

  const fields = Object.keys(errors);
  if (fields.length > 0) throw fieldError(fields[0], errors[fields[0]]);

  return { balanceNote, expectedDue };
}
