import { BookingStatus, Prisma, RoomBlockReason } from '@prisma/client';
import {
  formatLongDate,
  toDateColumn,
  toIsoDate,
  type IsoDate,
} from '../common/dates.js';

/**
 * The one rule that spans two tables: a stay and a room block never hold the
 * same night of the same room.
 *
 * Each table holds its own rule with an exclusion constraint, but no
 * constraint can compare rows of two tables. So every writer of either - a
 * desk booking, a channel's import, a new block - does the same three things
 * inside one transaction:
 *
 *   1. takes the room's row lock (`FOR NO KEY UPDATE`), which serialises it
 *      against every other writer of that room. NO KEY, so the foreign-key
 *      checks of ordinary inserts elsewhere are not held up by it;
 *   2. reads the other table for an overlap, seeing whatever the writer
 *      before it committed;
 *   3. writes.
 *
 * Two writers for different rooms never wait for each other.
 */

type Tx = Prisma.TransactionClient;

export async function lockRoom(tx: Tx, roomId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "room" WHERE "id" = ${roomId}::uuid FOR NO KEY UPDATE`;
}

/** The first block holding any night of `[start, end)` in the room, or null. */
export async function blockOverlapping(
  tx: Tx,
  roomId: string,
  start: IsoDate,
  end: IsoDate,
): Promise<{
  start: IsoDate;
  end: IsoDate;
  reason: RoomBlockReason;
  note: string | null;
} | null> {
  const block = await tx.roomBlock.findFirst({
    where: {
      roomId,
      startDate: { lt: toDateColumn(end) },
      endDate: { gt: toDateColumn(start) },
    },
    orderBy: { startDate: 'asc' },
    select: { startDate: true, endDate: true, reason: true, note: true },
  });

  return block
    ? {
        start: toIsoDate(block.startDate),
        end: toIsoDate(block.endDate),
        reason: block.reason,
        note: block.note,
      }
    : null;
}

/**
 * The confirmed stays holding any night of `[start, end)` in the room,
 * leaving out `exceptBookingId` (a stay being moved is not in its own way).
 */
export async function staysOverlapping(
  tx: Tx,
  roomId: string,
  start: IsoDate,
  end: IsoDate,
  exceptBookingId?: string,
): Promise<{ guestName: string; arrival: IsoDate; departure: IsoDate }[]> {
  const stays = await tx.booking.findMany({
    where: {
      roomId,
      status: BookingStatus.CONFIRMED,
      arrivalDate: { lt: toDateColumn(end) },
      departureDate: { gt: toDateColumn(start) },
      ...(exceptBookingId ? { id: { not: exceptBookingId } } : {}),
    },
    orderBy: { arrivalDate: 'asc' },
    select: { guestName: true, arrivalDate: true, departureDate: true },
  });

  return stays.map((stay) => ({
    guestName: stay.guestName,
    arrival: toIsoDate(stay.arrivalDate),
    departure: toIsoDate(stay.departureDate),
  }));
}

/** Why a room is off sale, as a person says it. */
export const BLOCK_REASON_TEXT: Record<RoomBlockReason, string> = {
  MAINTENANCE: 'maintenance',
  OWNER_USE: 'the owner’s use',
  OTHER: 'another reason',
};

/** "Room 2 is blocked for maintenance from Thu 10 Dec 2026 to Sun 13 Dec 2026." */
export function blockedSentence(
  roomName: string,
  block: {
    start: IsoDate;
    end: IsoDate;
    reason: RoomBlockReason;
    note: string | null;
  },
): string {
  const why =
    block.reason === RoomBlockReason.OTHER && block.note
      ? `(${block.note})`
      : `for ${BLOCK_REASON_TEXT[block.reason]}`;
  return (
    `${roomName} is blocked ${why} from ${formatLongDate(block.start)} ` +
    `to ${formatLongDate(block.end)}. Pick another room, or change the dates.`
  );
}
