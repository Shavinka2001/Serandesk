import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BusinessStatus, MembershipRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';

export type ResolvedMembership = {
  businessId: string;
  userId: string;
  role: MembershipRole;
  businessName: string;
  businessType: string;
  businessStatus: BusinessStatus;
};

/**
 * Resolves what a user may do in a given business.
 *
 * Every protected business request goes through here, on the request itself.
 * That is what makes removal and suspension take effect immediately: there is
 * no cached role on the session, so the next request sees the current rows.
 */
@Injectable()
export class MembershipsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Businesses this account can enter, with its role in each. */
  async listForUser(userId: string) {
    const rows = await this.prisma.membership.findMany({
      where: { userId },
      include: { business: true },
      orderBy: { createdAt: 'asc' },
    });

    return rows.map((row) => ({
      businessId: row.businessId,
      role: row.role,
      business: {
        id: row.business.id,
        displayName: row.business.displayName,
        slug: row.business.slug,
        type: row.business.type,
        status: row.business.status,
      },
    }));
  }

  /**
   * The membership, or null. Returns the business status alongside so callers
   * can tell "not a member" from "business suspended" without a second query.
   */
  async resolve(userId: string, businessId: string): Promise<ResolvedMembership | null> {
    const row = await this.prisma.membership.findUnique({
      where: { businessId_userId: { businessId, userId } },
      include: { business: true },
    });

    if (!row) return null;

    return {
      businessId: row.businessId,
      userId: row.userId,
      role: row.role,
      businessName: row.business.displayName,
      businessType: row.business.type,
      businessStatus: row.business.status,
    };
  }

  /**
   * The membership, provided the business is active.
   *
   * A non-member gets 404 rather than 403: confirming that a business id
   * exists would leak the tenant list to anyone who can guess an id.
   */
  async requireActive(userId: string, businessId: string): Promise<ResolvedMembership> {
    const membership = await this.resolve(userId, businessId);
    if (!membership) throw new NotFoundException('Business not found.');

    if (membership.businessStatus === BusinessStatus.SUSPENDED) {
      throw new ForbiddenException(
        'This business is suspended. Contact SeranDesk support to restore access.',
      );
    }

    return membership;
  }

  /** True when the business still has an owner other than `exceptUserId`. */
  async hasAnotherOwner(businessId: string, exceptUserId: string): Promise<boolean> {
    const count = await this.prisma.membership.count({
      where: { businessId, role: MembershipRole.OWNER, userId: { not: exceptUserId } },
    });
    return count > 0;
  }
}
