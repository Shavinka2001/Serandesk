import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BusinessType,
  Prisma,
  PropertyKind,
  RoomBlockReason,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service.js';
import {
  formatLongDate,
  nightsBetween,
  toDateColumn,
  toIsoDate,
  todayInZone,
  type IsoDate,
} from '../common/dates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { blockOverlapping, lockRoom, staysOverlapping } from './room-nights.js';

/** The longest a room can be taken off sale in one go: a year. */
export const BLOCK_MAX_NIGHTS = 366;

/** One room block, as every response carries it. */
export type RoomBlockSummary = {
  id: string;
  roomId: string;
  roomName: string;
  /** First night off sale. */
  start: IsoDate;
  /** The first night free again. */
  end: IsoDate;
  nights: number;
  reason: RoomBlockReason;
  note: string | null;
  /** Who blocked it, or null once that account is gone. */
  createdByName: string | null;
  createdAt: Date;
};

export const BLOCK_INCLUDE = {
  room: { select: { id: true, name: true } },
  createdBy: { select: { name: true } },
} as const;

type BlockRow = {
  id: string;
  startDate: Date;
  endDate: Date;
  reason: RoomBlockReason;
  note: string | null;
  createdAt: Date;
  room: { id: string; name: string };
  createdBy: { name: string } | null;
};

export function toBlockSummary(row: BlockRow): RoomBlockSummary {
  const start = toIsoDate(row.startDate);
  const end = toIsoDate(row.endDate);
  return {
    id: row.id,
    roomId: row.room.id,
    roomName: row.room.name,
    start,
    end,
    nights: nightsBetween(start, end),
    reason: row.reason,
    note: row.note,
    createdByName: row.createdBy?.name ?? null,
    createdAt: row.createdAt,
  };
}

/** Raised inside the transaction when the nights already have a guest. */
class HasStays extends Error {}

/** Raised inside the transaction when the nights are already blocked. */
class AlreadyBlocked extends Error {}

/**
 * Nights a room is taken off sale without a guest.
 *
 * A block is the desk's own word that a room cannot be let: the calendar
 * draws it, the availability search leaves the room out, a booking for those
 * nights is refused with a sentence naming the block, and every channel the
 * room's iCal address is given to sees the nights as "Not available".
 */
@Injectable()
export class RoomBlocksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Blocks nights of one room.
   *
   * Refused, each with a sentence the desk can act on:
   *   - a night that has already passed (400): history is not rewritten;
   *   - more than a year in one go (400);
   *   - a night a guest is booked into (409, naming the guest and dates):
   *     the stay is moved or cancelled first, deliberately;
   *   - a night already blocked (409).
   *
   * Safe to repeat: the same `requestKey` answers with the block it made,
   * marked `duplicate`.
   */
  async create(
    actor: AuthUser,
    businessId: string,
    input: {
      roomId: string;
      start: IsoDate;
      end: IsoDate;
      reason: RoomBlockReason;
      note: string | null;
      requestKey: string;
    },
  ): Promise<{ block: RoomBlockSummary; duplicate: boolean }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);

    if (input.end <= input.start) {
      throw new BadRequestException(
        'end: must be at least one night after the first night',
      );
    }
    if (input.start < today) {
      throw new BadRequestException(
        'start: a night that has already passed cannot be blocked',
      );
    }
    if (nightsBetween(input.start, input.end) > BLOCK_MAX_NIGHTS) {
      throw new BadRequestException(
        `end: a room can be blocked for at most ${BLOCK_MAX_NIGHTS} nights at a time`,
      );
    }
    if (input.reason === RoomBlockReason.OTHER && input.note === null) {
      throw new BadRequestException('note: say what the room is blocked for');
    }

    const room = await this.prisma.room.findFirst({
      where: {
        id: input.roomId,
        property: { businessId: business.id, kind: PropertyKind.VILLA },
      },
      select: { id: true, name: true, propertyId: true },
    });
    if (!room) throw new NotFoundException('Room not found.');

    const already = await this.findByRequestKey(
      room.propertyId,
      input.requestKey,
    );
    if (already) return { block: already, duplicate: true };

    const id = randomUUID();
    let stays: Awaited<ReturnType<typeof staysOverlapping>> = [];

    try {
      await this.prisma.$transaction(async (tx) => {
        await lockRoom(tx, room.id);

        stays = await staysOverlapping(tx, room.id, input.start, input.end);
        if (stays.length > 0) throw new HasStays();

        // Every block writer holds the lock, so this read is exact; the
        // exclusion constraint stays behind it for any other writer.
        if (await blockOverlapping(tx, room.id, input.start, input.end)) {
          throw new AlreadyBlocked();
        }

        await tx.roomBlock.create({
          data: {
            id,
            propertyId: room.propertyId,
            roomId: room.id,
            startDate: toDateColumn(input.start),
            endDate: toDateColumn(input.end),
            reason: input.reason,
            note: input.note,
            requestKey: input.requestKey,
            createdByUserId: actor.id,
          },
        });

        await this.audit.record(
          {
            action: 'room_block.created',
            actorUserId: actor.id,
            businessId: business.id,
            metadata: {
              propertyId: room.propertyId,
              blockId: id,
              roomId: room.id,
              start: input.start,
              end: input.end,
              reason: input.reason,
            },
          },
          tx,
        );
      });
    } catch (error) {
      if (error instanceof HasStays) {
        const first = stays[0];
        const more = stays.length > 1 ? ` and ${stays.length - 1} more` : '';
        throw new ConflictException(
          `${room.name} has a guest on those nights: ${first.guestName}, ` +
            `${formatLongDate(first.arrival)} to ${formatLongDate(first.departure)}${more}. ` +
            'Move or cancel the stay first, or block other nights.',
        );
      }

      // The same submission, written by a copy of it a moment ago: that copy
      // held the room's lock first, so this one sees its block as a clash.
      if (
        isUniqueViolation(error) ||
        error instanceof AlreadyBlocked ||
        isExclusionViolation(error)
      ) {
        const ours = await this.findByRequestKey(
          room.propertyId,
          input.requestKey,
        );
        if (ours) return { block: ours, duplicate: true };
      }

      if (error instanceof AlreadyBlocked || isExclusionViolation(error)) {
        throw new ConflictException(
          `${room.name} is already blocked for some of those nights.`,
        );
      }

      throw error;
    }

    return { block: await this.read(id), duplicate: false };
  }

  /**
   * Puts a room back on sale.
   *
   * A block that has not started yet is deleted. One that is under way is
   * ended today: the nights already past stay on record, the rest are freed.
   * One that is already over is history, and is refused.
   */
  async remove(
    actor: AuthUser,
    businessId: string,
    blockId: string,
  ): Promise<{ outcome: 'deleted' | 'ended'; block: RoomBlockSummary }> {
    const business = await this.requireVillaBusiness(businessId);
    const today = todayInZone(business.timezone);

    const row = await this.prisma.roomBlock.findFirst({
      where: {
        id: blockId,
        property: { businessId: business.id, kind: PropertyKind.VILLA },
      },
      include: BLOCK_INCLUDE,
    });
    if (!row) throw new NotFoundException('That block is not there any more.');

    const block = toBlockSummary(row);

    if (block.end <= today) {
      throw new ConflictException(
        'This block is already over, so there is nothing to free.',
      );
    }

    const outcome = block.start >= today ? 'deleted' : 'ended';

    await this.prisma.$transaction(async (tx) => {
      if (outcome === 'deleted') {
        await tx.roomBlock.deleteMany({ where: { id: block.id } });
      } else {
        await tx.roomBlock.updateMany({
          where: { id: block.id },
          data: { endDate: toDateColumn(today) },
        });
      }

      await this.audit.record(
        {
          action:
            outcome === 'deleted' ? 'room_block.removed' : 'room_block.ended',
          actorUserId: actor.id,
          businessId: business.id,
          metadata: {
            blockId: block.id,
            roomId: block.roomId,
            start: block.start,
            end: block.end,
            ...(outcome === 'ended' ? { endedOn: today } : {}),
          },
        },
        tx,
      );
    });

    return {
      outcome,
      block:
        outcome === 'deleted'
          ? block
          : { ...block, end: today, nights: nightsBetween(block.start, today) },
    };
  }

  private async read(id: string): Promise<RoomBlockSummary> {
    return toBlockSummary(
      await this.prisma.roomBlock.findUniqueOrThrow({
        where: { id },
        include: BLOCK_INCLUDE,
      }),
    );
  }

  private async findByRequestKey(
    propertyId: string,
    requestKey: string,
  ): Promise<RoomBlockSummary | null> {
    const row = await this.prisma.roomBlock.findUnique({
      where: { propertyId_requestKey: { propertyId, requestKey } },
      include: BLOCK_INCLUDE,
    });
    return row ? toBlockSummary(row) : null;
  }

  private async requireVillaBusiness(businessId: string) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, type: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException(
        'This workspace does not have rooms to block.',
      );
    }
    return business;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

/**
 * `room_block_one_per_night`. Through the query builder, an exclusion
 * violation is not a known request error with its own code, so the
 * constraint is recognised by its name in the message as well as by the
 * SQLSTATE where Prisma passes it on.
 */
function isExclusionViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { code?: string } | undefined;
    if (meta?.code === '23P01') return true;
  }
  const message = error instanceof Error ? error.message : '';
  return (
    message.includes('room_block_one_per_night') || message.includes('23P01')
  );
}
