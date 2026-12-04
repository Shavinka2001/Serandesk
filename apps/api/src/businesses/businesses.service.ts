import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { BusinessType, MembershipRole, Prisma, PropertyKind } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

@Injectable()
export class BusinessesService {
  private readonly logger = new Logger(BusinessesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates a business and its founding Owner membership in one transaction,
   * so a workspace can never exist without an owner.
   *
   * Idempotent on purpose. A double-click or a retry must land on the same
   * workspace, which is enforced in two layers:
   *
   *   1. an up-front check for an existing Owner membership, and
   *   2. the partial unique index `membership_one_owner_per_user`, which
   *      settles a genuine race. The loser reads back the winner's business
   *      and returns it, so both requests answer with the same workspace.
   *
   * The name is never used to find an existing business. A new account that
   * registers "YARA RETREAT" gets its own, separate business, and cannot
   * attach itself to a pre-existing record that happens to share the name.
   */
  async createForOwner(
    user: AuthUser,
    input: { name: string; type: BusinessType },
  ): Promise<{ business: BusinessSummary; created: boolean }> {
    const existing = await this.findOwnedBusiness(user.id);
    if (existing) return { business: existing, created: false };

    try {
      const business = await this.prisma.$transaction(async (tx) => {
        const slug = await this.allocateSlug(tx, input.name);

        const created = await tx.business.create({
          data: {
            displayName: input.name,
            slug,
            type: input.type,
          },
        });

        // The founding property, in the same transaction as the business and
        // its owner. Rooms, and everything later that describes a physical
        // place, hang off a Property rather than off the Business, so a
        // workspace with no property is a workspace where none of that can be
        // entered. The name is the business's own to begin with; a business
        // that grows a second outlet renames or adds properties later.
        //
        // The property slug is unique per business, so reusing the business
        // slug here cannot collide.
        await tx.property.create({
          data: {
            businessId: created.id,
            name: input.name,
            slug,
            kind:
              input.type === BusinessType.RESTAURANT
                ? PropertyKind.RESTAURANT
                : PropertyKind.VILLA,
          },
        });

        await tx.membership.create({
          data: {
            businessId: created.id,
            userId: user.id,
            role: MembershipRole.OWNER,
          },
        });

        await this.audit.record(
          {
            action: 'business.created',
            actorUserId: user.id,
            businessId: created.id,
            metadata: { type: input.type },
          },
          tx,
        );

        return created;
      });

      return { business: this.toSummary({ ...business, logo: null }), created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Lost the race for the one-owner-per-user index. The other request
        // created the workspace; return that one rather than erroring.
        const settled = await this.findOwnedBusiness(user.id);
        if (settled) return { business: settled, created: false };
      }
      throw error;
    }
  }

  async findOwnedBusiness(userId: string): Promise<BusinessSummary | null> {
    const membership = await this.prisma.membership.findFirst({
      where: { userId, role: MembershipRole.OWNER },
      include: { business: { include: { logo: { select: LOGO_SELECT } } } },
    });

    return membership ? this.toSummary(membership.business) : null;
  }

  async findById(businessId: string): Promise<BusinessSummary | null> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      include: { logo: { select: LOGO_SELECT } },
    });
    return business ? this.toSummary(business) : null;
  }

  /**
   * A slug that is free right now. The unique index is still the authority:
   * a collision between this read and the insert surfaces as P2002 and is
   * retried by the caller with a random suffix.
   */
  private async allocateSlug(tx: Prisma.TransactionClient, name: string): Promise<string> {
    const base = slugify(name) || 'business';

    for (const candidate of [base, ...[1, 2, 3].map((n) => `${base}-${n + 1}`)]) {
      const taken = await tx.business.findUnique({ where: { slug: candidate } });
      if (!taken) return candidate;
    }

    return `${base}-${randomBytes(3).toString('hex')}`;
  }

  private toSummary(business: {
    id: string;
    displayName: string;
    slug: string;
    type: BusinessType;
    status: string;
    timezone: string;
    currency: string;
    address: string | null;
    contactPhone: string | null;
    contactEmail: string | null;
    logo: { key: string; width: number; height: number } | null;
  }): BusinessSummary {
    return {
      id: business.id,
      displayName: business.displayName,
      slug: business.slug,
      type: business.type,
      status: business.status,
      timezone: business.timezone,
      currency: business.currency,
      address: business.address,
      contactPhone: business.contactPhone,
      contactEmail: business.contactEmail,
      logo: business.logo,
    };
  }
}

/** What a business summary carries about its logo: never the bytes. */
export const LOGO_SELECT = { key: true, width: true, height: true } as const;

export type BusinessSummary = {
  id: string;
  displayName: string;
  slug: string;
  type: BusinessType;
  status: string;
  timezone: string;
  currency: string;
  /** Printed on the guest's bill; null when not set. */
  address: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  /** Served at `/api/public/logos/:key`; null when there is none. */
  logo: { key: string; width: number; height: number } | null;
};

/** Lower-cased, hyphenated, ASCII-safe. Accents are stripped, not transliterated. */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}
