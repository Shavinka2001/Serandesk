import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

/** Actions worth attributing to a person. */
export type AuditAction =
  | 'business.created'
  | 'business.activated'
  | 'business.suspended'
  | 'business.updated'
  | 'business.logo_set'
  | 'business.logo_removed'
  | 'member.invited'
  | 'member.invite_resent'
  | 'member.invite_cancelled'
  | 'member.joined'
  | 'member.removed'
  | 'room.created'
  | 'booking.created'
  | 'booking.cancelled'
  | 'booking.changed'
  | 'booking.imported'
  | 'booking.rescheduled'
  | 'booking.checked_in'
  | 'booking.check_in_corrected'
  | 'booking.checked_out'
  | 'booking.check_out_undone'
  | 'room_block.created'
  | 'room_block.removed'
  | 'room_block.ended'
  | 'room.housekeeping_changed'
  | 'room.housekeeping_note'
  | 'room_prices.changed'
  | 'rate_season.created'
  | 'rate_season.changed'
  | 'rate_season.removed'
  | 'channel_feed.added'
  | 'channel_feed.removed'
  | 'message_template.updated'
  | 'message_template.reset'
  | 'menu_item.added'
  | 'menu_item.updated'
  | 'exchange_rate.house_set'
  | 'exchange_rate.house_cleared'
  | 'bill.payment_recorded'
  | 'bill.payment_removed'
  | 'bill.finalized'
  | 'bill.reopened';

export type AuditEntry = {
  action: AuditAction;
  actorUserId?: string | null;
  businessId?: string | null;
  targetUserId?: string | null;
  targetEmail?: string | null;
  metadata?: Record<string, unknown>;
};

/**
 * Append-only trail of who changed team membership or business status.
 *
 * Never record a password, a session id or an invite token here: the table is
 * read by support staff, and an invite token in it would be a working link.
 * Only the invitation's id is ever stored.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes inside the caller's transaction when one is passed, so the record
   * and the change it describes commit together.
   */
  async record(entry: AuditEntry, tx?: Prisma.TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    try {
      await client.auditLog.create({
        data: {
          action: entry.action,
          actorUserId: entry.actorUserId ?? null,
          businessId: entry.businessId ?? null,
          targetUserId: entry.targetUserId ?? null,
          targetEmail: entry.targetEmail ?? null,
          metadata: (entry.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (error) {
      if (tx) throw error;
      // Outside a transaction, losing the trail must not fail the user action.
      this.logger.error(
        `Could not write audit entry ${entry.action}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
