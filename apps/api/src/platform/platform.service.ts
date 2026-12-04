import { Injectable, NotFoundException } from '@nestjs/common';
import { BusinessStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * Platform administration.
 *
 * Deliberately narrow: it lists businesses and switches them between active
 * and suspended. It exposes no guest data, no bookings and no team member
 * details, because platform administration is kept separate from access to
 * customer data. A Super Admin who needs to see inside a workspace has to be
 * invited to it like anyone else.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listBusinesses() {
    const rows = await this.prisma.business.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        displayName: true,
        slug: true,
        type: true,
        status: true,
        createdAt: true,
        // Counts only, never the people themselves.
        _count: { select: { memberships: true, invitations: true } },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      slug: row.slug,
      type: row.type,
      status: row.status,
      createdAt: row.createdAt,
      memberCount: row._count.memberships,
      invitationCount: row._count.invitations,
    }));
  }

  /**
   * Activates or suspends a business.
   *
   * Suspension takes effect on the next request of every existing session,
   * because business access is resolved per request and the policy treats a
   * suspended business as no access. It also blocks pending invitations from
   * being accepted while it lasts.
   */
  async setStatus(
    actor: AuthUser,
    businessId: string,
    status: BusinessStatus,
  ): Promise<{ id: string; status: BusinessStatus }> {
    const business = await this.prisma.business.findUnique({ where: { id: businessId } });
    if (!business) throw new NotFoundException('Business not found.');

    if (business.status === status) {
      return { id: business.id, status: business.status };
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.business.update({ where: { id: businessId }, data: { status } });

      await this.audit.record(
        {
          action: status === BusinessStatus.SUSPENDED ? 'business.suspended' : 'business.activated',
          actorUserId: actor.id,
          businessId,
          metadata: { from: business.status, to: status },
        },
        tx,
      );

      return next;
    });

    return { id: updated.id, status: updated.status };
  }
}
