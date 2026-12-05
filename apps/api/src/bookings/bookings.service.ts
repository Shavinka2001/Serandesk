import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingSource,
  BookingStatus,
  BusinessType,
  Prisma,
  PropertyKind,
  MessageKind,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import {
  addDays,
  nightsBetween,
  toDateColumn,
  toIsoDate,
  todayInZone,
  type IsoDate,
} from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { BLOCK_INCLUDE, toBlockSummary, type RoomBlockSummary } from './room-blocks.service.js';
import { blockedSentence, blockOverlapping, lockRoom } from './room-nights.js';

/** The longest stretch the calendar reads at once: two months. */
export const CALENDAR_MAX_DAYS = 62;

/** A room a guest can be put in, as the availability answer carries it. */
export type AvailableRoom = {
  id: string;
  name: string;
};

/** One saved stay, as every booking response carries it. */
export type BookingSummary = {
  id: string;
  roomId: string;
  roomName: string;
  guestName: string;
  /** First night, on the property's wall calendar. */
  arrival: IsoDate;
  /** Check-out day, which is not a night of the stay. */
  departure: IsoDate;
  nights: number;
  /** Where the booking came from, as whoever took it recorded it. */
  source: BookingSource;
  /** The channel's own confirmation number, or null. Never a blank string. */
  channelReference: string | null;
  /** CONFIRMED holds the room; CANCELLED is kept as a record only. */
  status: BookingStatus;
  /** When it was cancelled, or null while it stands. */
  cancelledAt: Date | null;
  /**
   * True for a stay read from a channel's calendar. It is cancelled on that
   * channel, not here, and the next sync withdraws it.
   */
  imported: boolean;
  /** When the guest was checked in, or null until they are. */
  checkedInAt: Date | null;
  /** When the guest was checked out, or null while they are still here. */
  checkedOutAt: Date | null;
  /** The guest's WhatsApp number in international form, or null. */
  guestPhone: string | null;
  /** Which WhatsApp messages have been opened for this stay, each once. */
  messagesSent: MessageKind[];
  createdAt: Date;
};

/** What every summary read joins in: the room's name and the check-in time. */
const SUMMARY_INCLUDE = {
  room: { select: { id: true, name: true } },
  checkIn: { select: { checkedInAt: true, checkOut: { select: { checkedOutAt: true } } } },
  messages: { select: { kind: true } },
} as const;

/**
 * The sentence a person sees when a direct booking carries a channel
 * reference. The form only offers the field for a channel, so this is what
 * anything else calling the API is told.
 */
const DIRECT_HAS_NO_REFERENCE =
  'channelReference: a direct booking has no channel confirmation number';

/** A channel as a person names it, for the sentences below. */
const SOURCE_NAMES: Record<BookingSource, string> = {
  DIRECT: 'direct',
  AIRBNB: 'Airbnb',
  BOOKING_COM: 'Booking.com',
  AGODA: 'Agoda',
  EXPEDIA: 'Expedia',
  OTHER: 'channel',
};

/** The sentence a person sees when the room went while they were typing. */
const TAKEN_MESSAGE =
  'That room has just been booked for those dates by someone else.';

/** The business a bookings request is for, with the zone its dates are in. */
type BookingsBusiness = {
  id: string;
  timezone: string;
};

/**
 * Raised when the insert added nothing because this request key is already in
 * the table. Not an error for the caller: it means the booking exists, and the
 * answer is to read it back.
 *
 * A class rather than a flag because it has to escape a transaction callback.
 */
class AlreadySubmitted extends Error {}

/** Raised inside the transaction when a block holds one of the nights. */
class Blocked extends Error {}

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The stays that have not finished yet, soonest arrival first.
   *
   * "Not finished" is measured against today on the property's own calendar,
   * so a guest who is in the villa right now is on the list and a stay that
   * checked out this morning is not. A past stay is neither deleted nor
   * hidden from the database - it is simply not what this screen is for.
   *
   * `today` and `timezone` come back with the list because the screen needs
   * them to mean the same thing the server does: a browser in another country
   * must not decide what counts as upcoming.
   */
  async listUpcoming(businessId: string): Promise<{
    timezone: string;
    today: IsoDate;
    bookings: BookingSummary[];
  }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);

    const bookings = await this.prisma.booking.findMany({
      where: {
        property: { businessId: business.id, kind: PropertyKind.VILLA },
        // A cancelled stay is not coming. It is kept in the table as a
        // record, but this list is what the desk works from.
        status: BookingStatus.CONFIRMED,
        departureDate: { gt: toDateColumn(today) },
      },
      // Arrival first, because that is the order the desk works in. Then the
      // room name, so two arrivals on one day keep a stable order between
      // refreshes instead of coming back however the rows were read.
      orderBy: [{ arrivalDate: 'asc' }, { room: { name: 'asc' } }],
      include: SUMMARY_INCLUDE,
    });

    return {
      timezone: business.timezone,
      today,
      bookings: bookings.map(toSummary),
    };
  }

  /**
   * One day at the front desk: who arrives, and who leaves.
   *
   * This is the shape the overview screen reads, and it exists as its own
   * query because the upcoming list cannot answer it. A stay departing today
   * has already stopped being upcoming - its last night was last night - so
   * it is absent from `listUpcoming` by design, and today's departures are
   * exactly the rows the desk most needs before breakfast.
   *
   * The two lists are split on the two dates of the stay, and nothing is
   * inferred from the other:
   *
   *   - a stay whose `arrival` is that day is an arrival;
   *   - a stay whose `departure` is that day is a departure.
   *
   * A stay can never be both, because a booking is at least one night, so no
   * row is counted twice. The same *room* can be in both, which is a
   * turnover: one guest out and another in on the same day. Both are returned
   * in full rather than collapsed, because the desk has to clean between them
   * and needs the two names.
   *
   * `date` is the day asked for; absent, it is today on the property's own
   * wall calendar. `today` comes back as well, so the screen can say "today"
   * and "tomorrow" meaning what the property means by them rather than what
   * the browser's clock does - and so a browser left open across midnight in
   * Colombo is corrected by the next read rather than by its own guess.
   */
  async listDay(
    businessId: string,
    requested: IsoDate | null,
  ): Promise<{
    timezone: string;
    today: IsoDate;
    date: IsoDate;
    arrivals: BookingSummary[];
    departures: BookingSummary[];
  }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);
    const date = requested ?? today;
    const column = toDateColumn(date);

    // One read for both lists: the two dates are on the same row, so asking
    // twice would be two round trips to answer one question - and could
    // answer them from two different moments.
    const rows = await this.prisma.booking.findMany({
      where: {
        property: { businessId: business.id, kind: PropertyKind.VILLA },
        // Nobody arrives or leaves on a cancelled stay.
        status: BookingStatus.CONFIRMED,
        OR: [{ arrivalDate: column }, { departureDate: column }],
      },
      // Room order, because a day at the desk is worked room by room: a
      // turnover is two entries about one room, and this is what puts them
      // beside each other in both lists. The guest name only breaks ties so
      // the order does not move between refreshes.
      orderBy: [{ room: { name: 'asc' } }, { guestName: 'asc' }],
      include: SUMMARY_INCLUDE,
    });

    const arrivals: BookingSummary[] = [];
    const departures: BookingSummary[] = [];

    for (const row of rows) {
      const booking = toSummary(row);
      if (booking.arrival === date) arrivals.push(booking);
      if (booking.departure === date) departures.push(booking);
    }

    return { timezone: business.timezone, today, date, arrivals, departures };
  }
  /**
   * The room timeline: every room, and every stay that holds a night in a
   * stretch of days.
   *
   * The stretch is the half-open range `[from, from + days)`: `from` is the
   * first night shown, and the day after the last one is not part of it. A
   * stay is in it when it holds at least one of those nights, by the same
   * half-open overlap the exclusion constraint uses, so a stay that left on
   * `from` is not drawn and one that arrives on the last day is.
   *
   * Every room comes back, booked or not, in the order the rooms screen
   * uses: an empty row is the answer the desk is looking for. Only CONFIRMED
   * stays are drawn, because a cancelled one holds no nights.
   *
   * `from` defaults to today on the property's own calendar, and `today`
   * comes back beside it so the screen marks the right column wherever the
   * browser is. Both reads run together: they answer one question, and two
   * round trips to Singapore would make the screen feel slow for nothing.
   */
  async calendar(
    businessId: string,
    requestedFrom: IsoDate | null,
    days: number,
  ): Promise<{
    timezone: string;
    today: IsoDate;
    from: IsoDate;
    to: IsoDate;
    days: number;
    rooms: AvailableRoom[];
    bookings: BookingSummary[];
    blocks: RoomBlockSummary[];
  }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);
    const from = requestedFrom ?? today;
    const to = addDays(from, days);
    const villa = { businessId: business.id, kind: PropertyKind.VILLA };

    const [rooms, rows, blocks] = await Promise.all([
      this.prisma.room.findMany({
        where: { property: villa },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.booking.findMany({
        where: {
          property: villa,
          status: BookingStatus.CONFIRMED,
          arrivalDate: { lt: toDateColumn(to) },
          departureDate: { gt: toDateColumn(from) },
        },
        // Per room, in date order, so a row draws left to right. The guest
        // name only keeps the order stable between refreshes.
        orderBy: [{ roomId: 'asc' }, { arrivalDate: 'asc' }, { guestName: 'asc' }],
        include: SUMMARY_INCLUDE,
      }),
      // The nights taken off sale, by the same half-open overlap.
      this.prisma.roomBlock.findMany({
        where: {
          property: villa,
          startDate: { lt: toDateColumn(to) },
          endDate: { gt: toDateColumn(from) },
        },
        orderBy: [{ roomId: 'asc' }, { startDate: 'asc' }],
        include: BLOCK_INCLUDE,
      }),
    ]);

    return {
      timezone: business.timezone,
      today,
      from,
      to,
      days,
      rooms,
      bookings: rows.map(toSummary),
      blocks: blocks.map(toBlockSummary),
    };
  }

  /**
   * The rooms free for the whole stay.
   *
   * A room is offered only if nothing overlaps the entire range, so a room
   * that is free for two nights of a three-night stay is not on the list.
   * The overlap test is the half-open one the database constraint uses -
   * `arrival < their departure AND departure > their arrival` - which is why
   * a departure and the next arrival on the same day do not collide.
   *
   * An empty list is a real answer and is returned as one, with the dates
   * that produced it. It is not an error, and the screen must not show it as
   * one: "no rooms are free for those dates" and "we could not find out" ask
   * different things of the person reading.
   *
   * This read is never the protection against double booking. Between it and
   * the confirmation somebody else can take the room; the exclusion
   * constraint settles that, and it is what makes this list advice rather
   * than a promise.
   */
  async availability(
    businessId: string,
    arrival: IsoDate,
    departure: IsoDate,
  ): Promise<{
    arrival: IsoDate;
    departure: IsoDate;
    nights: number;
    rooms: AvailableRoom[];
  }> {
    const business = await this.requireVillaBusiness(businessId);
    this.requireStay(arrival, departure);

    const rooms = await this.prisma.room.findMany({
      where: {
        property: { businessId: business.id, kind: PropertyKind.VILLA },
        bookings: {
          none: {
            // The same set the exclusion constraint compares: a cancelled
            // stay holds no nights.
            status: BookingStatus.CONFIRMED,
            arrivalDate: { lt: toDateColumn(departure) },
            departureDate: { gt: toDateColumn(arrival) },
          },
        },
        // Nor a room taken off sale for any of those nights.
        blocks: {
          none: {
            startDate: { lt: toDateColumn(departure) },
            endDate: { gt: toDateColumn(arrival) },
          },
        },
      },
      // The order the rooms screen uses, so staff read one list of rooms in
      // one order throughout the product.
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true },
    });

    return {
      arrival,
      departure,
      nights: nightsBetween(arrival, departure),
      rooms,
    };
  }

  /**
   * Saves one stay.
   *
   * Three things can happen, and they are kept strictly apart because they
   * ask different things of whoever is at the desk:
   *
   *   - it is written, and comes back as the booking;
   *   - this submission was already written - a retry after a lost response,
   *     or a double press - and the original comes back, marked `duplicate`.
   *     Nothing is written twice and no second booking is made;
   *   - the room was taken for one of those nights while the guest's name was
   *     being typed, and it is refused with 409 and a sentence saying so.
   *
   * What makes the last two reliable is in PostgreSQL, not here:
   *
   *   - `booking_one_per_request_key`, unique on (property_id, request_key),
   *     is why a repeated submission cannot become two bookings. The insert
   *     carries ON CONFLICT DO NOTHING on it, so a repeat settles inside the
   *     database without raising anything;
   *   - `booking_one_room_per_night`, an exclusion constraint over the room
   *     and the half-open date range, is why two concurrent requests for the
   *     same room cannot both succeed. The second waits for the first to
   *     commit, then raises 23P01.
   *
   * The ordinary availability read above is kept as well, because it gives a
   * clear answer without relying on a database error - but it is not what
   * holds the rule, and a race is indistinguishable from an ordinary clash to
   * whoever is typing.
   */
  async create(
    actor: AuthUser,
    businessId: string,
    input: {
      roomId: string;
      guestName: string;
      arrival: IsoDate;
      departure: IsoDate;
      source: BookingSource;
      channelReference: string | null;
      guestPhone: string | null;
      requestKey: string;
    },
  ): Promise<{ booking: BookingSummary; duplicate: boolean }> {
    const business = await this.requireVillaBusiness(businessId);
    this.requireStay(input.arrival, input.departure);
    this.requireChannelReference(input.source, input.channelReference);

    // Room ownership, proved here and never taken from the request.
    // Membership of this business has already been established by the policy;
    // this is what stops a room id belonging to another property - or another
    // business entirely - from being booked through a workspace the caller
    // does legitimately belong to. 404 rather than 403: whether some other
    // tenant holds that id is not this caller's business to learn.
    const room = await this.prisma.room.findFirst({
      where: {
        id: input.roomId,
        property: { businessId: business.id, kind: PropertyKind.VILLA },
      },
      select: { id: true, name: true, propertyId: true },
    });

    if (!room) throw new NotFoundException('Room not found.');

    // The cheap path for a retry whose first attempt did commit: read the
    // booking this submission already made, before trying to write another.
    const already = await this.findByRequestKey(
      room.propertyId,
      input.requestKey,
    );
    if (already) return { booking: already, duplicate: true };

    const id = randomUUID();
    let blocked: Awaited<ReturnType<typeof blockOverlapping>> = null;

    try {
      await this.prisma.$transaction(async (tx) => {
        // A block is another table, which the exclusion constraint cannot
        // see: the room's lock serialises this against a block being written
        // for it, and the read below sees whatever that committed.
        await lockRoom(tx, room.id);
        blocked = await blockOverlapping(tx, room.id, input.arrival, input.departure);
        if (blocked) throw new Blocked();

        const inserted = await tx.$executeRaw`
          INSERT INTO "booking" (
            "id", "property_id", "room_id", "guest_name",
            "arrival_date", "departure_date", "source", "channel_reference",
            "request_key", "created_by_user_id", "guest_phone", "created_at", "updated_at"
          )
          VALUES (
            ${id}::uuid,
            ${room.propertyId}::uuid,
            ${room.id}::uuid,
            ${input.guestName},
            ${input.arrival}::date,
            ${input.departure}::date,
            ${input.source}::"booking_source",
            ${input.channelReference},
            ${input.requestKey},
            ${actor.id}::uuid,
            ${input.guestPhone},
            now(),
            now()
          )
          ON CONFLICT ("property_id", "request_key") DO NOTHING
        `;

        // Nothing was added: another copy of this same submission got there
        // first. Its booking is the answer, read outside this transaction.
        if (inserted === 0) throw new AlreadySubmitted();

        await this.audit.record(
          {
            action: 'booking.created',
            actorUserId: actor.id,
            businessId: business.id,
            metadata: {
              propertyId: room.propertyId,
              bookingId: id,
              roomId: room.id,
              arrival: input.arrival,
              departure: input.departure,
              source: input.source,
            },
          },
          tx,
        );
      });
    } catch (error) {
      if (error instanceof Blocked && blocked) {
        throw new ConflictException(blockedSentence(room.name, blocked));
      }

      // Either copy of a repeated submission may be the one that is refused,
      // so the DO NOTHING path and the exclusion violation ask the same
      // question first: is there already a booking for this request key? If
      // there is, it is this submission's own booking and the honest answer
      // is to return it. Only when there is not has the room genuinely gone
      // to somebody else.
      if (error instanceof AlreadySubmitted || isOverlapViolation(error)) {
        const ours = await this.findByRequestKey(
          room.propertyId,
          input.requestKey,
        );
        if (ours) return { booking: ours, duplicate: true };

        throw new ConflictException(TAKEN_MESSAGE);
      }

      throw error;
    }

    return { booking: await this.readBooking(id), duplicate: false };
  }

  /**
   * Cancels one stay, which frees its nights.
   *
   * The row is kept and marked CANCELLED rather than deleted. It still holds
   * its request key, so a retry of the submission that made it answers with
   * this cancelled booking instead of quietly booking the room again; and the
   * desk keeps a record of what happened to the guest.
   *
   * What frees the room is in PostgreSQL: `booking_one_room_per_night` is
   * partial on `status = 'CONFIRMED'`, so the moment this commits the same
   * nights can be let to somebody else.
   *
   * Safe to repeat. A booking that is already cancelled - by an earlier
   * press, or by a colleague at the same moment - comes back as it is with
   * `alreadyCancelled: true`, and nothing is written a second time. The
   * update is conditional on the row still being CONFIRMED, so two
   * concurrent cancellations write one audit entry between them.
   *
   * A stay that has already ended is refused: it is history, and cancelling
   * it now would rewrite what happened rather than free anything.
   */
  async cancel(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
  ): Promise<{ booking: BookingSummary; alreadyCancelled: boolean }> {
    const business = await this.requireVillaBusiness(businessId);

    // Ownership, proved here and never taken from the request: a booking id
    // of another business is a 404, the same answer as one that does not
    // exist, so ids cannot be probed through a workspace one does belong to.
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        property: { businessId: business.id, kind: PropertyKind.VILLA },
      },
      select: {
        id: true,
        propertyId: true,
        roomId: true,
        status: true,
        source: true,
        channelFeedId: true,
        arrivalDate: true,
        departureDate: true,
      },
    });

    if (!booking) throw new NotFoundException('Booking not found.');

    if (booking.status === BookingStatus.CANCELLED) {
      return { booking: await this.readBooking(booking.id), alreadyCancelled: true };
    }

    // A stay read from a channel's calendar belongs to that channel. Cancelled
    // here it would stay booked there, and the next sync would bring it
    // straight back; cancelled there, the next sync withdraws it here.
    if (booking.channelFeedId !== null) {
      throw new ConflictException(
        `This stay came from the ${SOURCE_NAMES[booking.source]} calendar. ` +
          `Cancel it on ${SOURCE_NAMES[booking.source]}; it leaves this list at the next sync.`,
      );
    }

    const today = todayInZone(business.timezone);
    if (toIsoDate(booking.departureDate) <= today) {
      throw new ConflictException(
        'This stay has already ended, so it cannot be cancelled.',
      );
    }

    const cancelled = await this.prisma.$transaction(async (tx) => {
      // The row is locked first, so a check-in being saved at this moment
      // either finishes before this reads it - and the cancellation is
      // refused - or waits until the stay is already cancelled. Each
      // statement after the lock sees what was committed while it waited.
      await tx.$queryRaw`SELECT 1 FROM "booking" WHERE "id" = ${booking.id}::uuid FOR UPDATE`;

      const checkedIn = await tx.guestCheckIn.findUnique({
        where: { bookingId: booking.id },
        select: { bookingId: true },
      });
      if (checkedIn) {
        throw new ConflictException(
          'This guest has already checked in, so the stay cannot be cancelled.',
        );
      }

      const changed = await tx.booking.updateMany({
        where: { id: booking.id, status: BookingStatus.CONFIRMED },
        data: {
          status: BookingStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelledByUserId: actor.id,
        },
      });

      // Somebody else cancelled it between the read and this write. Their
      // cancellation is the one that happened; this one changed nothing.
      if (changed.count === 0) return false;

      await this.audit.record(
        {
          action: 'booking.cancelled',
          actorUserId: actor.id,
          businessId: business.id,
          metadata: {
            propertyId: booking.propertyId,
            bookingId: booking.id,
            roomId: booking.roomId,
            arrival: toIsoDate(booking.arrivalDate),
            departure: toIsoDate(booking.departureDate),
          },
        },
        tx,
      );

      return true;
    });

    return {
      booking: await this.readBooking(booking.id),
      alreadyCancelled: !cancelled,
    };
  }

  // -------------------------------------------------------------------------
  // Shared
  // -------------------------------------------------------------------------

  /**
   * A stay of at least one night, in order.
   *
   * The same rule as the `booking_departure_after_arrival` check in the
   * database, said as a sentence so the person at the desk reads something
   * they can act on rather than a constraint name.
   */
  private requireStay(arrival: IsoDate, departure: IsoDate): void {
    // Both are already real dates in `YYYY-MM-DD`, and that form sorts in
    // calendar order, so the comparison needs no parsing.
    if (departure <= arrival) {
      throw new BadRequestException(
        'departure: must be at least one night after the arrival date',
      );
    }
  }

  /**
   * A channel confirmation number belongs to a channel.
   *
   * The same rule as `booking_direct_has_no_channel_reference` in the
   * database, said as a sentence. The reference itself is never validated
   * against a format: every channel numbers its reservations its own way, and
   * a pattern invented here would refuse a real confirmation number sooner or
   * later. It is somebody else's identifier, recorded as given.
   */
  private requireChannelReference(
    source: BookingSource,
    channelReference: string | null,
  ): void {
    if (source === BookingSource.DIRECT && channelReference !== null) {
      throw new BadRequestException(DIRECT_HAS_NO_REFERENCE);
    }
  }

  private async findByRequestKey(
    propertyId: string,
    requestKey: string,
  ): Promise<BookingSummary | null> {
    const booking = await this.prisma.booking.findUnique({
      where: { propertyId_requestKey: { propertyId, requestKey } },
      include: SUMMARY_INCLUDE,
    });

    return booking ? toSummary(booking) : null;
  }

  async readBooking(id: string): Promise<BookingSummary> {
    const booking = await this.prisma.booking.findUniqueOrThrow({
      where: { id },
      include: SUMMARY_INCLUDE,
    });

    return toSummary(booking);
  }

  /**
   * The business these bookings belong to, provided it is the kind that has
   * rooms to book at all.
   *
   * Membership has already been proved by the policy; this only decides
   * whether bookings exist here. A restaurant answers 404 on reading and on
   * writing alike, so a restaurant workspace keeps to its own features
   * whatever address is typed.
   */
  private async requireVillaBusiness(
    businessId: string,
  ): Promise<BookingsBusiness> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, type: true, timezone: true },
    });

    if (!business) throw new NotFoundException('Business not found.');

    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('This workspace does not have bookings.');
    }

    return { id: business.id, timezone: business.timezone };
  }
}

type BookingRow = {
  id: string;
  guestName: string;
  arrivalDate: Date;
  departureDate: Date;
  source: BookingSource;
  channelReference: string | null;
  status: BookingStatus;
  cancelledAt: Date | null;
  channelFeedId: string | null;
  createdAt: Date;
  room: { id: string; name: string };
  checkIn: { checkedInAt: Date; checkOut: { checkedOutAt: Date } | null } | null;
  guestPhone: string | null;
  messages: { kind: MessageKind }[];
};

/**
 * One row as the API shows it.
 *
 * The DATE columns become calendar dates again here, and the night count is
 * derived rather than stored, so it cannot drift from the dates it describes.
 */
function toSummary(booking: BookingRow): BookingSummary {
  const arrival = toIsoDate(booking.arrivalDate);
  const departure = toIsoDate(booking.departureDate);

  return {
    id: booking.id,
    roomId: booking.room.id,
    roomName: booking.room.name,
    guestName: booking.guestName,
    arrival,
    departure,
    nights: nightsBetween(arrival, departure),
    source: booking.source,
    channelReference: booking.channelReference,
    status: booking.status,
    cancelledAt: booking.cancelledAt,
    imported: booking.channelFeedId !== null,
    checkedInAt: booking.checkIn?.checkedInAt ?? null,
    checkedOutAt: booking.checkIn?.checkOut?.checkedOutAt ?? null,
    guestPhone: booking.guestPhone,
    messagesSent: [...new Set(booking.messages.map((message) => message.kind))],
    createdAt: booking.createdAt,
  };
}

/**
 * The room was already let for one of those nights.
 *
 * Classified on the SQLSTATE PostgreSQL reports - 23P01, an exclusion
 * constraint violation - and never on the text of the message. A raw query
 * that fails reaches Prisma as P2010 with the original code in `meta`, which
 * is the one thing in there worth trusting: the only exclusion constraint on
 * this table is `booking_one_room_per_night`, so that code alone says what
 * happened.
 */
function isOverlapViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code !== 'P2010') return false;

  return (error.meta as { code?: string } | undefined)?.code === '23P01';
}
