import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  BusinessType,
  HousekeepingStatus,
  Prisma,
  PropertyKind,
  RoomBlockReason,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import {
  toDateColumn,
  toIsoDate,
  todayInZone,
  type IsoDate,
} from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Housekeeping: whether each room is ready for the next guest.
 *
 * A room is DIRTY, CLEANING or CLEAN. A check-out makes it DIRTY in the same
 * transaction that records the guest leaving, so the board can never show a
 * room as ready that a guest has just walked out of. After that, people move
 * it along: Housekeeping as they work, the desk when it has looked.
 *
 * The board says what today means for each room - a guest arriving, one
 * leaving, one staying, a block - without naming anybody. Housekeeping may
 * read it and is refused the bookings themselves, so nothing here may carry
 * a guest's name, phone or bill.
 */

export const HOUSEKEEPING_STATUSES = ['DIRTY', 'CLEANING', 'CLEAN'] as const;
export const HOUSEKEEPING_NOTE_MAX = 200;

export type HousekeepingRoom = {
  id: string;
  name: string;
  status: HousekeepingStatus;
  /** When the status last changed; null for a room nobody has touched. */
  changedAt: string | null;
  /** The name of whoever changed it last, when they still have an account. */
  changedBy: string | null;
  note: string | null;
  /** A stay leaving today: whether the guest has gone yet, and when. */
  leaving: { checkedOut: boolean; at: string | null } | null;
  /** A stay arriving today: whether the guest is in yet. */
  arriving: { checkedIn: boolean } | null;
  /** A guest is checked in and has not checked out: somebody is in the room. */
  occupied: boolean;
  /** A checked-in guest stays tonight and is not leaving today. */
  staying: boolean;
  /** The room is off sale today. `end` is the first night it is free again. */
  blocked: { reason: RoomBlockReason; end: IsoDate } | null;
  /** The next day a guest arrives, after today. */
  nextArrival: IsoDate | null;
};

export type HousekeepingBoard = {
  today: IsoDate;
  timezone: string;
  rooms: HousekeepingRoom[];
};

export type HousekeepingChange = {
  status?: HousekeepingStatus;
  /** What the person saw: a different status now means somebody got there first. */
  from?: HousekeepingStatus;
  /** Present to change the note; null clears it. */
  note?: string | null;
};

const STATUS_WORD: Record<HousekeepingStatus, string> = {
  DIRTY: 'to be cleaned',
  CLEANING: 'being cleaned',
  CLEAN: 'clean',
};

const ROOM_SELECT = {
  id: true,
  name: true,
  housekeepingStatus: true,
  housekeepingChangedAt: true,
  housekeepingNote: true,
  housekeepingChangedBy: { select: { name: true } },
} satisfies Prisma.RoomSelect;

/**
 * Marks a room as needing cleaning, inside the caller's transaction. A
 * check-out calls this as it records the guest leaving.
 */
export async function markRoomDirty(
  tx: Prisma.TransactionClient,
  roomId: string,
  actorId: string,
): Promise<void> {
  await tx.room.update({
    where: { id: roomId },
    data: {
      housekeepingStatus: HousekeepingStatus.DIRTY,
      housekeepingChangedAt: new Date(),
      housekeepingChangedById: actorId,
    },
    select: { id: true },
  });
}

/** "10:42", on the property's own clock. */
function clockTime(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(instant);
}

@Injectable()
export class HousekeepingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async board(businessId: string): Promise<{ board: HousekeepingBoard }> {
    const villa = await this.requireVilla(businessId);
    return { board: await this.read(villa) };
  }

  /**
   * Moves one room along, or changes its note.
   *
   * With `from`, the change is refused when the room is no longer in that
   * state: two people tapping the same room both see what the first did,
   * rather than the second quietly undoing it.
   */
  async change(
    actor: AuthUser,
    businessId: string,
    roomId: string,
    input: HousekeepingChange,
  ): Promise<{ board: HousekeepingBoard; changed: boolean }> {
    const villa = await this.requireVilla(businessId);

    const changed = await this.prisma.$transaction(
      async (tx) => {
        const [room] = await tx.$queryRaw<
          {
            name: string;
            status: HousekeepingStatus;
            note: string | null;
            changed_at: Date | null;
            changed_by: string | null;
          }[]
        >`
          SELECT r."name", r."housekeeping_status" AS "status",
                 r."housekeeping_note" AS "note",
                 r."housekeeping_changed_at" AS "changed_at",
                 u."name" AS "changed_by"
          FROM "room" r
          JOIN "property" p ON p."id" = r."property_id"
          LEFT JOIN "user" u ON u."id" = r."housekeeping_changed_by_id"
          WHERE r."id" = ${roomId}::uuid
            AND p."business_id" = ${villa.id}::uuid
            AND p."kind" = 'VILLA'
          FOR UPDATE OF r
        `;
        if (!room) throw new NotFoundException('Room not found.');

        if (
          input.status !== undefined &&
          input.from !== undefined &&
          room.status !== input.from &&
          room.status !== input.status
        ) {
          const who = room.changed_by ? `${room.changed_by} marked it` : 'It was marked';
          const when = room.changed_at
            ? ` at ${clockTime(room.changed_at, villa.timezone)}`
            : '';
          throw new ConflictException(
            `${room.name} is already ${STATUS_WORD[room.status]}. ${who} so${when}.`,
          );
        }

        const data: Prisma.RoomUpdateInput = {};
        const moved = input.status !== undefined && input.status !== room.status;
        const noted = input.note !== undefined && input.note !== room.note;
        if (!moved && !noted) return false;

        if (moved) {
          data.housekeepingStatus = input.status;
          data.housekeepingChangedAt = new Date();
          data.housekeepingChangedBy = { connect: { id: actor.id } };
        }
        if (noted) data.housekeepingNote = input.note;

        await tx.room.update({ where: { id: roomId }, data, select: { id: true } });

        if (moved) {
          await this.audit.record(
            {
              action: 'room.housekeeping_changed',
              actorUserId: actor.id,
              businessId: villa.id,
              metadata: { roomId, from: room.status, to: input.status },
            },
            tx,
          );
        }
        if (noted) {
          await this.audit.record(
            {
              action: 'room.housekeeping_note',
              actorUserId: actor.id,
              businessId: villa.id,
              metadata: { roomId, note: input.note ?? null },
            },
            tx,
          );
        }
        return true;
      },
      // A round trip per statement to a database that may be far away; see
      // check-out for why five seconds is too close.
      { maxWait: 10_000, timeout: 20_000 },
    );

    return { board: await this.read(villa), changed };
  }

  /* -------------------------------------------------------------- */

  private async read(villa: {
    id: string;
    timezone: string;
  }): Promise<HousekeepingBoard> {
    const today = todayInZone(villa.timezone);
    const column = toDateColumn(today);
    const ofVilla = { property: { businessId: villa.id, kind: PropertyKind.VILLA } };

    // Independent reads, side by side: one round trip's wait, not four.
    const [rooms, stays, blocks, upcoming] = await Promise.all([
      this.prisma.room.findMany({
        where: ofVilla,
        orderBy: { createdAt: 'asc' },
        select: ROOM_SELECT,
      }),
      this.prisma.booking.findMany({
        where: {
          room: ofVilla,
          status: BookingStatus.CONFIRMED,
          OR: [
            // Today touches the stay: arriving, staying or leaving.
            { arrivalDate: { lte: column }, departureDate: { gte: column } },
            // A guest still in the room after their last night: someone is
            // in there whatever the dates say.
            { checkIn: { isNot: null, is: { checkOut: null } } },
          ],
        },
        select: {
          roomId: true,
          arrivalDate: true,
          departureDate: true,
          checkIn: {
            select: { checkOut: { select: { checkedOutAt: true } } },
          },
        },
      }),
      this.prisma.roomBlock.findMany({
        where: {
          room: ofVilla,
          startDate: { lte: column },
          endDate: { gt: column },
        },
        select: { roomId: true, reason: true, endDate: true },
      }),
      this.prisma.booking.groupBy({
        by: ['roomId'],
        where: {
          room: ofVilla,
          status: BookingStatus.CONFIRMED,
          arrivalDate: { gt: column },
        },
        _min: { arrivalDate: true },
      }),
    ]);

    const board = new Map<string, HousekeepingRoom>(
      rooms.map((room) => [
        room.id,
        {
          id: room.id,
          name: room.name,
          status: room.housekeepingStatus,
          changedAt: room.housekeepingChangedAt?.toISOString() ?? null,
          changedBy: room.housekeepingChangedBy?.name ?? null,
          note: room.housekeepingNote,
          leaving: null,
          arriving: null,
          occupied: false,
          staying: false,
          blocked: null,
          nextArrival: null,
        },
      ]),
    );

    for (const stay of stays) {
      const room = board.get(stay.roomId);
      if (!room) continue;
      const arrival = toIsoDate(stay.arrivalDate);
      const departure = toIsoDate(stay.departureDate);
      const checkedIn = stay.checkIn !== null;
      const checkedOutAt = stay.checkIn?.checkOut?.checkedOutAt ?? null;

      if (checkedIn && checkedOutAt === null) room.occupied = true;
      if (departure === today) {
        room.leaving = {
          checkedOut: checkedOutAt !== null,
          at: checkedOutAt?.toISOString() ?? null,
        };
      }
      if (arrival === today) room.arriving = { checkedIn };
      // In the house tonight and not leaving today: the room is lived in.
      if (checkedIn && checkedOutAt === null && departure > today) {
        room.staying = true;
      }
    }
    for (const block of blocks) {
      const room = board.get(block.roomId);
      if (room) room.blocked = { reason: block.reason, end: toIsoDate(block.endDate) };
    }
    for (const next of upcoming) {
      const room = board.get(next.roomId);
      if (room && next._min.arrivalDate) {
        room.nextArrival = toIsoDate(next._min.arrivalDate);
      }
    }

    return { today, timezone: villa.timezone, rooms: [...board.values()] };
  }

  /** A restaurant has no rooms to clean: 404, as for bookings. */
  private async requireVilla(
    businessId: string,
  ): Promise<{ id: string; timezone: string }> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, type: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('This workspace has no rooms to look after.');
    }
    return { id: business.id, timezone: business.timezone };
  }
}
