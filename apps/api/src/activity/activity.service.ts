import { Injectable, NotFoundException } from '@nestjs/common';
import { BookingStatus, Prisma } from '@prisma/client';
import { encodeCursor, type Cursor } from '../common/cursor.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { detailsOf, KIND_ACTIONS, referencesOf, type ActivityKind, type Details } from './activity.js';

export type ActivityEntry = {
  id: string;
  action: string;
  at: Date;
  /** Who did it; null for the channel sync, or an account since deleted. */
  actor: { id: string; name: string } | null;
  /** Nobody did it by hand: a channel's calendar did. */
  automatic: boolean;
  /** The stay it was about, by the guest's name as it is now. */
  booking: { id: string; guestName: string; status: BookingStatus } | null;
  room: { id: string; name: string } | null;
  /** The person it was about: an invitee, a removed member. */
  target: { name: string | null; email: string | null } | null;
  details: Details;
};

export type ActivityPage = {
  timezone: string;
  entries: ActivityEntry[];
  nextCursor: string | null;
  /** The workspace's members, for the "who" filter. */
  people: { id: string; name: string }[];
};

/**
 * The workspace's activity log, newest first: who took, changed and
 * cancelled which stay, took which payment, finalised which bill, moved
 * which room, and changed the prices, the team or the settings.
 *
 * Read from the audit table, which every one of those writes already
 * appends to in the same transaction as the change, so the log cannot say
 * something happened that did not. Names are read as they are now: a stay
 * renamed since shows its current guest, and the change itself says what it
 * was called before.
 */
@Injectable()
export class ActivityService {
  constructor(private readonly prisma: PrismaService) {}

  async page(
    businessId: string,
    options: { kind: ActivityKind | null; person: string | null; cursor: Cursor | null; limit: number },
  ): Promise<ActivityPage> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, timezone: true },
    });
    if (!business) throw new NotFoundException('Business not found.');

    const where: Prisma.AuditLogWhereInput = {
      businessId: business.id,
      ...(options.kind ? { action: { in: [...KIND_ACTIONS[options.kind]] } } : {}),
      ...(options.person ? { actorUserId: options.person } : {}),
      ...(options.cursor
        ? {
            OR: [
              { createdAt: { lt: options.cursor.at } },
              { createdAt: options.cursor.at, id: { lt: options.cursor.id } },
            ],
          }
        : {}),
    };

    const [rows, members] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: options.limit + 1,
      }),
      this.prisma.membership.findMany({
        where: { businessId: business.id },
        orderBy: { createdAt: 'asc' },
        select: { user: { select: { id: true, name: true } } },
      }),
    ]);
    const more = rows.length > options.limit;
    const shown = more ? rows.slice(0, options.limit) : rows;

    // Everything the rows point at, read once.
    const references = shown.map((row) => referencesOf(row.metadata));
    const userIds = new Set<string>();
    for (const row of shown) {
      if (row.actorUserId) userIds.add(row.actorUserId);
      if (row.targetUserId) userIds.add(row.targetUserId);
    }
    const bookingIds = [...new Set(references.flatMap((r) => (r.bookingId ? [r.bookingId] : [])))];
    const roomIds = [...new Set(references.flatMap((r) => r.roomIds))];
    const menuIds = [...new Set(references.flatMap((r) => (r.menuItemId ? [r.menuItemId] : [])))];

    // Every read is scoped to this business as well as to the ids, so an id
    // in somebody's metadata can never name another business's row.
    const [users, bookings, rooms, menuItems] = await Promise.all([
      userIds.size
        ? this.prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } })
        : [],
      bookingIds.length
        ? this.prisma.booking.findMany({
            where: { id: { in: bookingIds }, property: { businessId: business.id } },
            select: { id: true, guestName: true, status: true, room: { select: { id: true, name: true } } },
          })
        : [],
      roomIds.length
        ? this.prisma.room.findMany({
            where: { id: { in: roomIds }, property: { businessId: business.id } },
            select: { id: true, name: true },
          })
        : [],
      menuIds.length
        ? this.prisma.menuItem.findMany({
            where: { id: { in: menuIds }, businessId: business.id },
            select: { id: true, name: true },
          })
        : [],
    ]);
    const userById = new Map(users.map((user) => [user.id, user]));
    const bookingById = new Map(bookings.map((booking) => [booking.id, booking]));
    const roomById = new Map(rooms.map((room) => [room.id, room]));
    const menuById = new Map(menuItems.map((item) => [item.id, item.name]));

    const entries = shown.map((row, index): ActivityEntry => {
      const refs = references[index];
      const booking = refs.bookingId ? bookingById.get(refs.bookingId) : undefined;
      const roomId = refs.roomIds[0];
      const room = (roomId ? roomById.get(roomId) : undefined) ?? booking?.room ?? null;
      const target = row.targetUserId ? userById.get(row.targetUserId) : undefined;
      return {
        id: row.id,
        action: row.action,
        at: row.createdAt,
        actor: row.actorUserId ? (userById.get(row.actorUserId) ?? null) : null,
        automatic: row.actorUserId === null,
        booking: booking ? { id: booking.id, guestName: booking.guestName, status: booking.status } : null,
        room,
        target:
          target || row.targetEmail
            ? { name: target?.name ?? null, email: row.targetEmail ?? null }
            : null,
        details: detailsOf(
          row.action,
          row.metadata,
          (id) => roomById.get(id)?.name ?? null,
          (id) => menuById.get(id) ?? null,
        ),
      };
    });

    const last = shown[shown.length - 1];
    return {
      timezone: business.timezone,
      entries,
      nextCursor: more && last ? encodeCursor({ at: last.createdAt, id: last.id }) : null,
      people: members.map((member) => member.user),
    };
  }
}
