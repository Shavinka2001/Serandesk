import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BookingSource,
  BookingStatus,
  BusinessStatus,
  BusinessType,
  Prisma,
  PropertyKind,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { addDays, toDateColumn, toIsoDate, todayInZone, type IsoDate } from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FeedError, fetchCalendar } from './feed-fetch.js';
import { parseCalendar, renderCalendar, type CalendarEvent } from './ical.js';
import type { AuthUser } from '../auth/auth.types.js';
import { blockOverlapping, lockRoom } from '../bookings/room-nights.js';

/** Raised inside a write when a room block holds one of the event's nights. */
class BlockedByRoomBlock extends Error {}

/** The channels a calendar can be imported from: every source but DIRECT. */
export const CHANNELS = ['AIRBNB', 'BOOKING_COM', 'AGODA', 'EXPEDIA', 'OTHER'] as const;
export type Channel = (typeof CHANNELS)[number];

/** A stay in a channel's calendar that clashes with one already here. */
export type FeedConflict = {
  uid: string;
  arrival: IsoDate;
  departure: IsoDate;
  summary: string;
};

/** One imported calendar, as the owner's screen shows it. */
export type FeedSummary = {
  id: string;
  channel: Channel;
  url: string;
  lastSyncedAt: Date | null;
  lastAttemptAt: Date | null;
  lastError: string | null;
  conflicts: FeedConflict[];
  /** Stays from this calendar still to come, or in the villa now. */
  upcomingStays: number;
  /**
   * The address to give this channel in return: the room's calendar without
   * the stays that came from this same channel, which it already knows.
   */
  exportUrl: string;
};

/** What one read of a calendar changed. */
export type SyncOutcome = {
  ok: boolean;
  added: number;
  moved: number;
  withdrawn: number;
  conflicts: number;
};

/** The name an imported stay is shown under. iCal carries no guest name. */
const IMPORTED_NAME: Record<Channel, string> = {
  AIRBNB: 'Airbnb booking',
  BOOKING_COM: 'Booking.com booking',
  AGODA: 'Agoda booking',
  EXPEDIA: 'Expedia booking',
  OTHER: 'Channel booking',
};

/** The path segment a channel's own export address ends in. */
function channelSlug(channel: Channel): string {
  return channel.toLowerCase().replace('_', '-');
}

function channelFromSlug(slug: string): Channel | null {
  return CHANNELS.find((channel) => channelSlug(channel) === slug) ?? null;
}

type FeedRoom = {
  id: string;
  name: string;
  propertyId: string;
  icalExportToken: string;
  timezone: string;
};

/**
 * iCal channel sync: a room's calendar out, the channels' calendars in.
 *
 * Out: every room has a secret address serving its confirmed stays as
 * "Not available" all-day events. The owner pastes it into Airbnb,
 * Booking.com, Agoda or Expedia, which then close those nights.
 *
 * In: the owner pastes each channel's own export address for the room. On a
 * timer, and on demand, each is read and applied:
 *
 *   - an event not seen before becomes a booking of the room, recorded as
 *     coming from that channel;
 *   - an event whose dates changed moves its booking;
 *   - a booking whose event has gone from the calendar - the channel's
 *     cancellation - is cancelled here, which frees its nights;
 *   - an event that clashes with a stay already here is not written. The
 *     exclusion constraint is what refuses it, exactly as it refuses a desk
 *     booking, and the clash is listed on the feed for the owner instead.
 *
 * iCal is a calendar, not a reservation feed: there are no guest names, no
 * prices, and the channels read each other's calendars on their own schedule,
 * often hourly. A double booking is still possible inside that delay, and
 * only the stays in here are protected by the database.
 */
@Injectable()
export class ChannelsService {
  private readonly logger = new Logger(ChannelsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  // -------------------------------------------------------------------------
  // The owner's screen
  // -------------------------------------------------------------------------

  /** The room's export address and the calendars imported into it. */
  async listForRoom(businessId: string, roomId: string) {
    const room = await this.requireRoom(businessId, roomId);

    const feeds = await this.prisma.channelFeed.findMany({
      where: { roomId: room.id },
      orderBy: { createdAt: 'asc' },
    });

    return {
      room: { id: room.id, name: room.name },
      exportUrl: this.exportUrl(room.icalExportToken, null),
      feeds: await Promise.all(feeds.map((feed) => this.summarise(feed, room))),
    };
  }

  /**
   * Adds a channel's calendar to a room and reads it straight away, so the
   * owner sees at once whether the address works.
   *
   * The feed is kept even when that first read fails - the channel may be
   * briefly down - and the error is on it to read.
   */
  async addFeed(
    actor: AuthUser,
    businessId: string,
    roomId: string,
    input: { channel: Channel; url: string },
  ): Promise<{ feed: FeedSummary }> {
    const room = await this.requireRoom(businessId, roomId);

    let feedId: string;
    try {
      const feed = await this.prisma.channelFeed.create({
        data: {
          roomId: room.id,
          channel: input.channel,
          url: input.url,
          createdByUserId: actor.id,
        },
      });
      feedId = feed.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('That calendar address is already added to this room.');
      }
      throw error;
    }

    await this.audit.record({
      action: 'channel_feed.added',
      actorUserId: actor.id,
      businessId,
      metadata: { roomId: room.id, feedId, channel: input.channel },
    });

    await this.syncFeed(feedId);

    return { feed: await this.readFeed(feedId, room) };
  }

  /** Reads one calendar now, outside the timer. */
  async syncNow(
    businessId: string,
    roomId: string,
    feedId: string,
  ): Promise<{ feed: FeedSummary; outcome: SyncOutcome }> {
    const room = await this.requireRoom(businessId, roomId);
    await this.requireFeed(room.id, feedId);

    const outcome = await this.syncFeed(feedId);
    return { feed: await this.readFeed(feedId, room), outcome };
  }

  /**
   * Removes a calendar from a room.
   *
   * The stays it brought in that are still to come are cancelled first:
   * nothing would ever update or withdraw them again, so leaving them would
   * hold the room shut on a channel's word that is no longer being read.
   * Stays already over are kept as they were.
   */
  async removeFeed(
    actor: AuthUser,
    businessId: string,
    roomId: string,
    feedId: string,
  ): Promise<{ removed: true; cancelledStays: number }> {
    const room = await this.requireRoom(businessId, roomId);
    const feed = await this.requireFeed(room.id, feedId);
    const today = todayInZone(room.timezone);

    const cancelledStays = await this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.booking.updateMany({
        where: {
          channelFeedId: feed.id,
          status: BookingStatus.CONFIRMED,
          departureDate: { gt: toDateColumn(today) },
        },
        data: {
          status: BookingStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelledByUserId: actor.id,
        },
      });

      await tx.channelFeed.delete({ where: { id: feed.id } });

      await this.audit.record(
        {
          action: 'channel_feed.removed',
          actorUserId: actor.id,
          businessId,
          metadata: {
            roomId: room.id,
            feedId: feed.id,
            channel: feed.channel,
            cancelledStays: cancelled.count,
          },
        },
        tx,
      );

      return cancelled.count;
    });

    return { removed: true, cancelledStays };
  }

  // -------------------------------------------------------------------------
  // The timer
  // -------------------------------------------------------------------------

  /**
   * Reads every calendar that has not been read for `minutes`.
   *
   * Each feed is claimed before it is read, by moving its `last_attempt_at`
   * forward only if nobody else has since this one looked. With more than one
   * API process, each feed is read by one of them per round - with no lock
   * held across the network calls, which a pooled connection could not keep.
   */
  async syncDue(minutes: number): Promise<number> {
    const cutoff = new Date(Date.now() - minutes * 60_000);

    const due = await this.prisma.channelFeed.findMany({
      where: {
        OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: cutoff } }],
        room: {
          property: {
            kind: PropertyKind.VILLA,
            business: { type: BusinessType.VILLA, status: BusinessStatus.ACTIVE },
          },
        },
      },
      select: { id: true, lastAttemptAt: true },
      orderBy: { lastAttemptAt: { sort: 'asc', nulls: 'first' } },
      take: 200,
    });

    let read = 0;

    for (const feed of due) {
      const claimed = await this.prisma.channelFeed.updateMany({
        where: { id: feed.id, lastAttemptAt: feed.lastAttemptAt },
        data: { lastAttemptAt: new Date() },
      });
      if (claimed.count === 0) continue;

      try {
        await this.syncFeed(feed.id);
        read += 1;
      } catch (error) {
        // One feed's fault must not stop the round.
        this.logger.error(`Calendar sync failed for feed ${feed.id}`, error as Error);
      }
    }

    return read;
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /**
   * A room's calendar, found by its secret token; null when there is none.
   *
   * `channelSlug` names the channel the address was given to, and leaves out
   * the stays that came from that channel's own calendar: it has them
   * already, and sent back as "Not available" they would outlive a
   * cancellation there by a round of syncing on both sides.
   */
  async exportCalendar(token: string, slug: string | null): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;

    const channel = slug === null ? null : channelFromSlug(slug);
    if (slug !== null && channel === null) return null;

    const room = await this.prisma.room.findUnique({
      where: { icalExportToken: token },
      select: {
        id: true,
        name: true,
        property: {
          select: {
            kind: true,
            business: { select: { timezone: true, status: true, type: true } },
          },
        },
      },
    });

    if (!room) return null;

    const business = room.property.business;
    // A suspended business publishes nothing, the same as it can read nothing.
    if (business.status !== BusinessStatus.ACTIVE) return null;

    const today = todayInZone(business.timezone);

    const stays = await this.prisma.booking.findMany({
      where: {
        roomId: room.id,
        status: BookingStatus.CONFIRMED,
        departureDate: { gt: toDateColumn(today) },
        // Spelled as an OR rather than a NOT, because NOT over a relation
        // that may be null would also drop every desk booking.
        ...(channel
          ? {
              OR: [
                { channelFeedId: null },
                { channelFeed: { is: { channel: { not: channel } } } },
              ],
            }
          : {}),
      },
      orderBy: { arrivalDate: 'asc' },
      select: { id: true, arrivalDate: true, departureDate: true },
    });

    // Nights the desk took the room off sale are closed on every channel
    // too, or a channel would sell a room with no working shower.
    const blocks = await this.prisma.roomBlock.findMany({
      where: { roomId: room.id, endDate: { gt: toDateColumn(today) } },
      orderBy: { startDate: 'asc' },
      select: { id: true, startDate: true, endDate: true },
    });

    const closed = [
      ...stays.map((stay) => ({
        id: stay.id,
        arrival: toIsoDate(stay.arrivalDate),
        departure: toIsoDate(stay.departureDate),
      })),
      ...blocks.map((block) => ({
        id: block.id,
        arrival: toIsoDate(block.startDate),
        departure: toIsoDate(block.endDate),
      })),
    ].sort((a, b) => (a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : 0));

    return renderCalendar(room.name, closed, new Date());
  }

  // -------------------------------------------------------------------------
  // One read of one calendar
  // -------------------------------------------------------------------------

  /**
   * Reads a calendar and applies it to the room.
   *
   * Withdrawals are applied before additions, so a stay the channel moved
   * into nights another of its stays has just given up is not refused for a
   * clash with something already gone.
   *
   * Only stays with nights still to come are touched. A stay that has ended
   * is history: it is neither imported nor withdrawn when the channel stops
   * publishing it, which most of them do the day after check-out.
   */
  async syncFeed(feedId: string): Promise<SyncOutcome> {
    const feed = await this.prisma.channelFeed.findUnique({
      where: { id: feedId },
      select: {
        id: true,
        url: true,
        channel: true,
        room: {
          select: {
            id: true,
            propertyId: true,
            property: { select: { businessId: true, business: { select: { timezone: true } } } },
          },
        },
      },
    });

    const failed: SyncOutcome = { ok: false, added: 0, moved: 0, withdrawn: 0, conflicts: 0 };
    if (!feed) return failed;

    const channel = feed.channel as Channel;
    const timezone = feed.room.property.business.timezone;
    const businessId = feed.room.property.businessId;

    let events: CalendarEvent[];
    try {
      events = parseCalendar(await fetchCalendar(feed.url), timezone);
    } catch (error) {
      const message =
        error instanceof FeedError ? error.message : 'The calendar could not be read.';
      if (!(error instanceof FeedError)) {
        this.logger.error(`Calendar read failed for feed ${feed.id}`, error as Error);
      }

      await this.prisma.channelFeed.update({
        where: { id: feed.id },
        data: { lastAttemptAt: new Date(), lastError: message },
      });
      return failed;
    }

    const today = todayInZone(timezone);
    const wanted = events
      .filter((event) => event.departure > today)
      .sort((a, b) => (a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : 0));
    const wantedUids = new Set(wanted.map((event) => event.uid));

    const existing = await this.prisma.booking.findMany({
      where: { channelFeedId: feed.id },
      select: {
        id: true,
        externalUid: true,
        status: true,
        arrivalDate: true,
        departureDate: true,
        checkIn: { select: { bookingId: true } },
      },
    });
    const byUid = new Map(existing.map((row) => [row.externalUid, row]));

    const outcome: SyncOutcome = { ok: true, added: 0, moved: 0, withdrawn: 0, conflicts: 0 };
    const conflicts: FeedConflict[] = [];

    // Withdrawn by the channel: confirmed here, still to come, and gone from
    // the calendar.
    //
    // A guest who has checked in is left alone whatever the calendar says:
    // they are in the room, and a channel's late change does not move them.
    const withdrawn = existing.filter(
      (row) =>
        row.checkIn === null &&
        row.status === BookingStatus.CONFIRMED &&
        toIsoDate(row.departureDate) > today &&
        !wantedUids.has(row.externalUid ?? ''),
    );

    if (withdrawn.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        const changed = await tx.booking.updateMany({
          where: {
            id: { in: withdrawn.map((row) => row.id) },
            status: BookingStatus.CONFIRMED,
          },
          data: { status: BookingStatus.CANCELLED, cancelledAt: new Date(), cancelledByUserId: null },
        });
        outcome.withdrawn = changed.count;

        for (const row of withdrawn) {
          await this.audit.record(
            {
              action: 'booking.cancelled',
              actorUserId: null,
              businessId,
              metadata: {
                bookingId: row.id,
                roomId: feed.room.id,
                feedId: feed.id,
                channel,
                reason: 'withdrawn from the channel calendar',
              },
            },
            tx,
          );
        }
      });
    }

    for (const event of wanted) {
      const row = byUid.get(event.uid);

      if (
        row &&
        row.status === BookingStatus.CONFIRMED &&
        toIsoDate(row.arrivalDate) === event.arrival &&
        toIsoDate(row.departureDate) === event.departure
      ) {
        continue;
      }

      // Checked in: the stay is what happened, not what the channel says now.
      if (row?.checkIn) continue;

      const result = row
        ? await this.reschedule(row.id, feed.room.id, event)
        : await this.insert(feed.id, feed.room.propertyId, feed.room.id, channel, event);

      if (result === 'written') {
        if (row) outcome.moved += 1;
        else outcome.added += 1;

        await this.audit.record({
          action: row ? 'booking.rescheduled' : 'booking.imported',
          actorUserId: null,
          businessId,
          metadata: {
            roomId: feed.room.id,
            feedId: feed.id,
            channel,
            arrival: event.arrival,
            departure: event.departure,
          },
        });
        continue;
      }

      if (result === 'clash') {
        // A clash that every night of which is already covered by stays here
        // is almost always this room's own calendar coming back: we export a
        // stay, the channel closes those nights, and its export then lists
        // them as its own. Nothing is double booked, so nothing is reported.
        if (await this.coveredByOtherStays(feed.room.id, feed.id, event)) continue;

        conflicts.push({
          uid: event.uid,
          arrival: event.arrival,
          departure: event.departure,
          summary: event.summary,
        });
      }
    }

    outcome.conflicts = conflicts.length;

    await this.prisma.channelFeed.update({
      where: { id: feed.id },
      data: {
        lastSyncedAt: new Date(),
        lastAttemptAt: new Date(),
        lastError: null,
        conflicts: conflicts as unknown as Prisma.InputJsonValue,
      },
    });

    return outcome;
  }

  /**
   * Writes a new imported stay.
   *
   * Raw SQL for the same reason as a desk booking: the exclusion constraint
   * is what decides a clash, and its SQLSTATE only reaches us intact from a
   * raw statement. The request key is derived from the feed and the event, so
   * two reads of the same feed racing each other cannot add it twice either.
   */
  private async insert(
    feedId: string,
    propertyId: string,
    roomId: string,
    channel: Channel,
    event: CalendarEvent,
  ): Promise<'written' | 'clash' | 'skipped'> {
    const requestKey = `ical:${feedId}:${createHash('sha256').update(event.uid).digest('hex').slice(0, 40)}`;

    try {
      const inserted = await this.prisma.$transaction(async (tx) => {
        await lockRoom(tx, roomId);
        if (await blockOverlapping(tx, roomId, event.arrival, event.departure)) {
          throw new BlockedByRoomBlock();
        }

        return tx.$executeRaw`
        INSERT INTO "booking" (
          "id", "property_id", "room_id", "guest_name",
          "arrival_date", "departure_date", "source", "channel_reference",
          "request_key", "created_by_user_id", "channel_feed_id", "external_uid",
          "created_at", "updated_at"
        )
        VALUES (
          ${randomUUID()}::uuid,
          ${propertyId}::uuid,
          ${roomId}::uuid,
          ${IMPORTED_NAME[channel]},
          ${event.arrival}::date,
          ${event.departure}::date,
          ${channel}::"booking_source",
          NULL,
          ${requestKey},
          NULL,
          ${feedId}::uuid,
          ${event.uid},
          now(),
          now()
        )
        ON CONFLICT ("channel_feed_id", "external_uid") DO NOTHING
      `;
      });

      return inserted === 1 ? 'written' : 'skipped';
    } catch (error) {
      // The desk blocked those nights: reported like any other clash.
      if (error instanceof BlockedByRoomBlock) return 'clash';
      // The arbiter above is named on purpose. A bare ON CONFLICT DO NOTHING
      // would also swallow the exclusion constraint, and a clash would
      // vanish instead of being reported.
      const state = sqlState(error);
      if (state === '23P01') return 'clash';
      // The derived request key, taken by a read racing this one.
      if (state === '23505') return 'skipped';
      throw error;
    }
  }

  /** Moves an imported stay to new dates, or brings a withdrawn one back. */
  private async reschedule(
    bookingId: string,
    roomId: string,
    event: CalendarEvent,
  ): Promise<'written' | 'clash'> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await lockRoom(tx, roomId);
        if (await blockOverlapping(tx, roomId, event.arrival, event.departure)) {
          throw new BlockedByRoomBlock();
        }

        await tx.$executeRaw`
        UPDATE "booking"
        SET "arrival_date" = ${event.arrival}::date,
            "departure_date" = ${event.departure}::date,
            "status" = 'CONFIRMED',
            "cancelled_at" = NULL,
            "cancelled_by_user_id" = NULL,
            "updated_at" = now()
        WHERE "id" = ${bookingId}::uuid
      `;
      });
      return 'written';
    } catch (error) {
      if (error instanceof BlockedByRoomBlock) return 'clash';
      if (sqlState(error) === '23P01') return 'clash';
      throw error;
    }
  }

  /**
   * True when every night of the event is already a confirmed stay here, or
   * a night the desk blocked: our own export coming back from the channel.
   */
  private async coveredByOtherStays(
    roomId: string,
    feedId: string,
    event: CalendarEvent,
  ): Promise<boolean> {
    const stays = await this.prisma.booking.findMany({
      where: {
        roomId,
        status: BookingStatus.CONFIRMED,
        arrivalDate: { lt: toDateColumn(event.departure) },
        departureDate: { gt: toDateColumn(event.arrival) },
        OR: [{ channelFeedId: null }, { channelFeedId: { not: feedId } }],
      },
      select: { arrivalDate: true, departureDate: true },
    });

    const blocks = await this.prisma.roomBlock.findMany({
      where: {
        roomId,
        startDate: { lt: toDateColumn(event.departure) },
        endDate: { gt: toDateColumn(event.arrival) },
      },
      select: { startDate: true, endDate: true },
    });

    const ranges = [
      ...stays.map((stay) => ({
        arrival: toIsoDate(stay.arrivalDate),
        departure: toIsoDate(stay.departureDate),
      })),
      ...blocks.map((block) => ({
        arrival: toIsoDate(block.startDate),
        departure: toIsoDate(block.endDate),
      })),
    ];

    for (let night = event.arrival; night < event.departure; night = addDays(night, 1)) {
      if (!ranges.some((range) => range.arrival <= night && night < range.departure)) {
        return false;
      }
    }

    return true;
  }

  // -------------------------------------------------------------------------
  // Shared
  // -------------------------------------------------------------------------

  /**
   * A room of this business's villa.
   *
   * Membership is proved by the policy; this proves the room is this
   * business's own. Another business's room is a 404, the same answer as one
   * that does not exist.
   */
  private async requireRoom(businessId: string, roomId: string): Promise<FeedRoom> {
    const room = await this.prisma.room.findFirst({
      where: {
        id: roomId,
        property: {
          businessId,
          kind: PropertyKind.VILLA,
          business: { type: BusinessType.VILLA },
        },
      },
      select: {
        id: true,
        name: true,
        propertyId: true,
        icalExportToken: true,
        property: { select: { business: { select: { timezone: true } } } },
      },
    });

    if (!room) throw new NotFoundException('Room not found.');

    return {
      id: room.id,
      name: room.name,
      propertyId: room.propertyId,
      icalExportToken: room.icalExportToken,
      timezone: room.property.business.timezone,
    };
  }

  private async requireFeed(roomId: string, feedId: string) {
    const feed = await this.prisma.channelFeed.findFirst({
      where: { id: feedId, roomId },
    });

    if (!feed) throw new NotFoundException('Calendar not found.');
    return feed;
  }

  private async readFeed(feedId: string, room: FeedRoom): Promise<FeedSummary> {
    const feed = await this.prisma.channelFeed.findUniqueOrThrow({ where: { id: feedId } });
    return this.summarise(feed, room);
  }

  private async summarise(
    feed: {
      id: string;
      channel: BookingSource;
      url: string;
      lastSyncedAt: Date | null;
      lastAttemptAt: Date | null;
      lastError: string | null;
      conflicts: Prisma.JsonValue;
    },
    room: FeedRoom,
  ): Promise<FeedSummary> {
    const today = todayInZone(room.timezone);
    const channel = feed.channel as Channel;

    const upcomingStays = await this.prisma.booking.count({
      where: {
        channelFeedId: feed.id,
        status: BookingStatus.CONFIRMED,
        departureDate: { gt: toDateColumn(today) },
      },
    });

    return {
      id: feed.id,
      channel,
      url: feed.url,
      lastSyncedAt: feed.lastSyncedAt,
      lastAttemptAt: feed.lastAttemptAt,
      lastError: feed.lastError,
      conflicts: Array.isArray(feed.conflicts)
        ? (feed.conflicts as unknown as FeedConflict[])
        : [],
      upcomingStays,
      exportUrl: this.exportUrl(room.icalExportToken, channel),
    };
  }

  /**
   * The public address of a room's calendar.
   *
   * `API_PUBLIC_URL` is where the channels can reach this API - not
   * localhost, which only this machine can. Until it is set, the address
   * works for testing on this machine and nowhere else.
   */
  private exportUrl(token: string, channel: Channel | null): string {
    const base = (
      this.config.get<string>('API_PUBLIC_URL') ??
      `http://localhost:${this.config.get<string>('PORT') ?? '4000'}`
    ).replace(/\/+$/, '');

    return channel
      ? `${base}/api/ical/${token}/${channelSlug(channel)}.ics`
      : `${base}/api/ical/${token}.ics`;
  }
}

/**
 * The SQLSTATE of a failed raw statement, which Prisma reports as P2010 with
 * PostgreSQL's own code in `meta`. Classified on the code, never the message.
 */
function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  if (error.code !== 'P2010') return undefined;
  return (error.meta as { code?: string } | undefined)?.code;
}
