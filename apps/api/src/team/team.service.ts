import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { MembershipsService } from '../memberships/memberships.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

@Injectable()
export class TeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberships: MembershipsService,
    private readonly audit: AuditService,
  ) {}

  async listMembers(businessId: string) {
    const rows = await this.prisma.membership.findMany({
      where: { businessId },
      include: {
        user: { select: { id: true, email: true, name: true, emailVerified: true } },
        invitedBy: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });

    return rows.map((row) => ({
      userId: row.user.id,
      email: row.user.email,
      name: row.user.name,
      emailVerified: row.user.emailVerified,
      role: row.role,
      joinedAt: row.createdAt,
      invitedBy: row.invitedBy
        ? { id: row.invitedBy.id, name: row.invitedBy.name, email: row.invitedBy.email }
        : null,
    }));
  }

  /**
   * Revokes a member's access to this business.
   *
   * The membership row is deleted, which is what makes the revocation take
   * effect on the member's next request: every protected request resolves
   * membership from the database, so an already-open session loses access
   * without needing to be signed out.
   *
   * The account itself, its memberships at other businesses and its past
   * actions in the audit trail are all left untouched.
   *
   * The last remaining Owner cannot be removed, or a workspace would be left
   * with nobody able to manage it.
   */
  async removeMember(actor: AuthUser, businessId: string, targetUserId: string): Promise<void> {
    const membership = await this.prisma.membership.findUnique({
      where: { businessId_userId: { businessId, userId: targetUserId } },
      include: { user: { select: { email: true } } },
    });

    if (!membership) throw new NotFoundException('That person is not a member of this business.');

    if (membership.role === MembershipRole.OWNER) {
      const anotherOwner = await this.memberships.hasAnotherOwner(businessId, targetUserId);
      if (!anotherOwner) {
        throw new ConflictException(
          'This is the last owner of the business. Add another owner before removing this one.',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      // Guarded delete: if a concurrent request removed the same membership,
      // this one reports the conflict instead of logging a second removal.
      const { count } = await tx.membership.deleteMany({
        where: { businessId, userId: targetUserId },
      });
      if (count === 0) throw new NotFoundException('That person is not a member of this business.');

      await this.audit.record(
        {
          action: 'member.removed',
          actorUserId: actor.id,
          businessId,
          targetUserId,
          targetEmail: membership.user.email,
          metadata: { role: membership.role },
        },
        tx,
      );
    });
  }
}
