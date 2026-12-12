import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  formatLongDate,
  nightsBetween,
  toDateColumn,
  toIsoDate,
  todayInZone,
  type IsoDate,
} from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { RoomPricesService, type Repriced } from '../billing/room-prices.service.js';
import type { StayQuote } from '../billing/pricing.js';
import type { Currency } from '../common/money.js';
import { BLOCK_INCLUDE, toBlockSummary, type RoomBlockSummary } from './room-blocks.service.js';
import {
  blockedSentence,
  blockOverlapping,
  lockRoom,
  staysOverlapping,
} from './room-nights.js';

/** The longest stretch the calendar reads at once: two months. */
export const CALENDAR_MAX_DAYS = 62;

/** A room a guest can be put in, as the availability answer carries it. */
export type AvailableRoom = {
  id: string;
  name: string;
};

/** A free room with what the stay would cost in it at the room prices. */
export type PricedRoom = AvailableRoom & { price: StayQuote | null };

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

/** A refusal decided inside a transaction, carried out of it as a 409. */
class Refused extends Error {}

/** What a change to a stay may set. Anything left out stays as it is. */
export type StayChange = {
  roomId?: string;
  arrival?: IsoDate;
  departure?: IsoDate;
  guestName?: string;
};

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly prices: RoomPricesService,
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
   * A stay that arrived before that day and leaves after it is `staying`:
   * a guest mid-stay, who neither arrives nor leaves but is in the villa,
   * and whom the desk still needs to see - for the bill, a message, or a
   * check-in that never happened.
   *
   * A stay can never be both an arrival and a departure, because a booking
   * is at least one night, so no row is counted twice. The same *room* can be in both, which is a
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
    staying: BookingSummary[];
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
        OR: [
          { arrivalDate: column },
          { departureDate: column },
          // Mid-stay: arrived before this day and leaving after it.
          { arrivalDate: { lt: column }, departureDate: { gt: column } },
        ],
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
    const staying: BookingSummary[] = [];

    for (const row of rows) {
      const booking = toSummary(row);
      if (booking.arrival === date) arrivals.push(booking);
      else if (booking.departure === date) departures.push(booking);
      else staying.push(booking);
    }

    return { timezone: business.timezone, today, date, arrivals, departures, staying };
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
    excludeBookingId: string | null = null,
  ): Promise<{
    arrival: IsoDate;
    departure: IsoDate;
    nights: number;
    rooms: PricedRoom[];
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
            // A stay being moved does not stand in its own way.
            ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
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
      select: { id: true, name: true, propertyId: true },
    });

    // What each would cost, so the desk can quote while it chooses. One
    // villa per business today, but the rooms say which property they are in.
    const quotes = new Map<string, StayQuote>();
    for (const propertyId of new Set(rooms.map((room) => room.propertyId))) {
      const ids = rooms.filter((room) => room.propertyId === propertyId).map((room) => room.id);
      for (const [id, quote] of await this.prices.quoteRooms(
        this.prisma,
        propertyId,
        ids,
        arrival,
        departure,
      )) {
        quotes.set(id, quote);
      }
    }

    return {
      arrival,
      departure,
      nights: nightsBetween(arrival, departure),
      rooms: rooms.map((room) => ({
        id: room.id,
        name: room.name,
        price: quotes.get(room.id) ?? null,
      })),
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
    options: { mayRecordPast?: boolean } = {},
  ): Promise<{ booking: BookingSummary; duplicate: boolean }> {
    const business = await this.requireVillaBusiness(businessId);
    this.requireStay(input.arrival, input.departure);
    this.requireChannelReference(input.source, input.channelReference);

    // A stay whose last night has passed is a past stay being recorded after
    // the fact, and only the Owner records those (`recordPastStays`). A guest
    // who arrived yesterday and is still here is an ordinary booking.
    if (
      input.departure <= todayInZone(business.timezone) &&
      !options.mayRecordPast
    ) {
      throw new ForbiddenException(
        'This stay has already ended. Only the Owner can record a past stay.',
      );
    }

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

        // A direct stay's bill starts now, priced at today's room prices: the
        // price the guest was quoted is the one kept, whatever the prices
        // say later.
        if (input.source === BookingSource.DIRECT) {
          await this.prices.startBill(tx, {
            id,
            businessId: business.id,
            propertyId: room.propertyId,
            roomId: room.id,
            source: input.source,
            arrival: input.arrival,
            departure: input.departure,
          });
        }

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
      },
      // A round trip per statement, to a database that may be a continent
      // away, and the bill is opened in here too: the default five seconds
      // is too close (see check-out). The work is a fixed handful of
      // statements, so a longer ceiling only matters when the database is slow.
      { maxWait: 10_000, timeout: 20_000 },
    );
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
    options: { mayRecordPast?: boolean } = {},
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

    // An ended stay is history. The Owner may still cancel one nobody
    // checked in - a past stay recorded by mistake, or a guest who never
    // came - and the check-in test below refuses any other.
    const today = todayInZone(business.timezone);
    const ended = toIsoDate(booking.departureDate) <= today;
    if (ended && !options.mayRecordPast) {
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
            ...(ended ? { pastStay: true } : {}),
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

  /**
   * Changes a stay: its room, its dates, or the name it is under.
   *
   * What may change depends on where the stay stands, and every refusal is a
   * sentence the desk can act on:
   *
   *   - a cancelled stay, a stay from a channel's calendar (changed on the
   *     channel, and the next sync moves it here), a checked-out stay, and a
   *     stay whose bill is final (reopen the bill first) cannot change;
   *   - a guest who has checked in keeps their arrival date - they are here -
   *     but may move room, stay longer or leave sooner, though not before
   *     today;
   *   - a stay not yet checked in may move anywhere from today on, keeping
   *     its arrival date if that has already passed and only the departure
   *     moves; one that has already ended is history and is refused.
   *
   * The nights are held to the same two rules as a new booking: no other
   * confirmed stay (`booking_one_room_per_night`, the authority) and no room
   * block (read under the room's lock, as every writer does). A clash names
   * what is in the way.
   *
   * The booking row is locked first, then the bill row, then the room: the
   * order the check-out takes, so the two cannot deadlock. Everything that
   * decides the answer is read after those locks, so a check-in, a
   * cancellation or a bill being finalised at the same moment is either
   * seen or waits.
   *
   * Sending what the stay already is changes nothing and is not an error:
   * `changed` is false.
   *
   * A room charge worked out from the room prices follows the stay: it is
   * priced again for the new room and nights, and `billRepriced` says from
   * what to what. `billNeedsReview` is true when the number of nights changed
   * and the bill carries a charge that was typed for the whole stay (or the
   * new nights have no price), which is not recalculated here.
   */
  async change(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    input: StayChange,
  ): Promise<{
    booking: BookingSummary;
    changed: boolean;
    billNeedsReview: boolean;
    billRepriced: Repriced | null;
  }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);
    const villa = { businessId: business.id, kind: PropertyKind.VILLA };

    const found = await this.prisma.booking.findFirst({
      where: { id: bookingId, property: villa },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Booking not found.');

    // The room asked for, proved to be this villa's own before anything is
    // locked. 404 like a booking of another business.
    const targetRoom = input.roomId
      ? await this.prisma.room.findFirst({
          where: { id: input.roomId, property: villa },
          select: { id: true, name: true },
        })
      : null;
    if (input.roomId && !targetRoom)
      throw new NotFoundException('Room not found.');

    let refusal = '';
    let blocked: Awaited<ReturnType<typeof blockOverlapping>> = null;
    let clash: Awaited<ReturnType<typeof staysOverlapping>> = [];
    let roomName = '';

    const refuse = (sentence: string): never => {
      refusal = sentence;
      throw new Refused();
    };

    let outcome: {
      changed: boolean;
      billNeedsReview: boolean;
      billRepriced: Repriced | null;
    };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "booking" WHERE "id" = ${found.id}::uuid FOR UPDATE`;

        const current = await tx.booking.findUniqueOrThrow({
          where: { id: found.id },
          select: {
            id: true,
            propertyId: true,
            roomId: true,
            guestName: true,
            arrivalDate: true,
            departureDate: true,
            status: true,
            source: true,
            channelFeedId: true,
            room: { select: { name: true } },
            checkIn: {
              select: {
                checkedInAt: true,
                checkOut: { select: { bookingId: true } },
              },
            },
          },
        });
        const bill = (
          await tx.$queryRaw<
            {
              status: string;
              invoice_number: string | null;
              room_amount: number | null;
              room_currency: string;
              room_from_prices: boolean;
            }[]
          >`
            SELECT "status", "invoice_number", "room_amount", "room_currency", "room_from_prices"
            FROM "bill"
            WHERE "booking_id" = ${found.id}::uuid
            FOR UPDATE
          `
        )[0];

        const was = {
          roomId: current.roomId,
          arrival: toIsoDate(current.arrivalDate),
          departure: toIsoDate(current.departureDate),
          guestName: current.guestName,
        };
        const next = {
          roomId: targetRoom?.id ?? was.roomId,
          arrival: input.arrival ?? was.arrival,
          departure: input.departure ?? was.departure,
          guestName: input.guestName ?? was.guestName,
        };
        roomName = targetRoom?.name ?? current.room.name;

        const moved = {
          room: next.roomId !== was.roomId,
          arrival: next.arrival !== was.arrival,
          departure: next.departure !== was.departure,
          name: next.guestName !== was.guestName,
        };
        if (!moved.room && !moved.arrival && !moved.departure && !moved.name) {
          return { changed: false, billNeedsReview: false, billRepriced: null };
        }

        if (current.status !== BookingStatus.CONFIRMED) {
          refuse('This booking has been cancelled, so it cannot be changed.');
        }
        if (current.channelFeedId !== null) {
          const channel = SOURCE_NAMES[current.source];
          refuse(
            `This stay came from the ${channel} calendar. Change it on ${channel}; ` +
              'the next sync moves it here.',
          );
        }
        if (current.checkIn?.checkOut) {
          refuse('This guest has checked out, so the stay cannot be changed.');
        }
        if (bill?.status === 'FINAL') {
          refuse(
            `The bill for this stay is final (invoice ${bill.invoice_number ?? ''}). ` +
              'Reopen the bill before changing the stay.',
          );
        }

        this.requireStay(next.arrival, next.departure);

        const checkedIn = current.checkIn !== null;
        if (checkedIn) {
          if (moved.arrival) {
            refuse(
              `${current.guestName} checked in on ${formatLongDate(was.arrival)}, ` +
                'so the arrival date cannot change.',
            );
          }
          if (moved.departure && next.departure < today) {
            throw new BadRequestException(
              'departure: cannot be a day that has passed',
            );
          }
        } else {
          if (
            was.departure <= today &&
            (moved.room || moved.arrival || moved.departure)
          ) {
            refuse('This stay has already ended, so it cannot be moved.');
          }
          if (moved.arrival && next.arrival < today) {
            throw new BadRequestException(
              'arrival: a stay cannot be moved to a day that has passed',
            );
          }
          if (moved.departure && next.departure <= today) {
            throw new BadRequestException('departure: must be after today');
          }
        }

        const nightsMoved = moved.room || moved.arrival || moved.departure;
        if (nightsMoved) {
          await lockRoom(tx, next.roomId);

          blocked = await blockOverlapping(
            tx,
            next.roomId,
            next.arrival,
            next.departure,
          );
          if (blocked) throw new Blocked();

          clash = await staysOverlapping(
            tx,
            next.roomId,
            next.arrival,
            next.departure,
            current.id,
          );
          if (clash.length > 0) throw new Refused();
        }

        await tx.$executeRaw`
          UPDATE "booking"
          SET "room_id" = ${next.roomId}::uuid,
              "arrival_date" = ${next.arrival}::date,
              "departure_date" = ${next.departure}::date,
              "guest_name" = ${next.guestName},
              "updated_at" = now()
          WHERE "id" = ${current.id}::uuid
        `;

        await this.audit.record(
          {
            action: 'booking.changed',
            actorUserId: actor.id,
            businessId: business.id,
            metadata: {
              propertyId: current.propertyId,
              bookingId: current.id,
              from: was,
              to: next,
            },
          },
          tx,
        );

        const nightsChanged =
          nightsBetween(was.arrival, was.departure) !==
          nightsBetween(next.arrival, next.departure);

        // A room charge worked out from the room prices follows the stay; one
        // typed by hand is left for a person to look at.
        let billRepriced: Repriced | null = null;
        let followed = false;
        if (bill && nightsMoved && bill.room_from_prices) {
          const result = await this.prices.reprice(
            tx,
            {
              id: current.id,
              businessId: business.id,
              propertyId: current.propertyId,
              roomId: next.roomId,
              source: current.source,
              arrival: next.arrival,
              departure: next.departure,
            },
            {
              roomAmount: bill.room_amount,
              roomCurrency: bill.room_currency as Currency,
            },
          );
          if (result === 'unpriced') followed = false;
          else {
            followed = true;
            billRepriced = result === 'unchanged' ? null : result;
          }
        }
        return {
          changed: true,
          billNeedsReview:
            !followed &&
            nightsChanged &&
            bill !== undefined &&
            bill.room_amount !== null,
          billRepriced,
        };
      },
      // A round trip per statement, to a database that may be a continent
      // away, and the bill is repriced in here too: the default five seconds
      // is too close (see check-out). The work is a fixed handful of
      // statements, so a longer ceiling only matters when the database is slow.
      { maxWait: 10_000, timeout: 20_000 },
    );
    } catch (error) {
      if (error instanceof Blocked && blocked) {
        throw new ConflictException(blockedSentence(roomName, blocked));
      }
      if (error instanceof Refused && refusal)
        throw new ConflictException(refusal);
      if (
        (error instanceof Refused && clash.length > 0) ||
        isOverlapViolation(error)
      ) {
        const first = clash[0];
        throw new ConflictException(
          first
            ? `${roomName} is booked for some of those nights: ${first.guestName}, ` +
                `${formatLongDate(first.arrival)} to ${formatLongDate(first.departure)}.`
            : `${roomName} has just been booked for some of those nights by someone else.`,
        );
      }
      throw error;
    }

    return { booking: await this.readBooking(found.id), ...outcome };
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
