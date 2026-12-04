import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BusinessType, MenuSection } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { parseAmount } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

export const MENU_SECTIONS = [MenuSection.FREE_BREAKFAST, MenuSection.PAID] as const;

/** The most one dish may cost: LKR 1,000,000.00. */
const MAX_PRICE = 100_000_000;

export type MenuItemView = {
  id: string;
  section: MenuSection;
  name: string;
  description: string | null;
  /** Rupee cents; 0 on the free breakfast menu. */
  price: number;
  active: boolean;
};

const SELECT = {
  id: true,
  section: true,
  name: true,
  description: true,
  price: true,
  active: true,
} as const;

/**
 * The villa's menus: the free breakfast menu, which is listed for guests and
 * never charged, and the paid menu, whose dishes go on a bill.
 *
 * A dish is retired rather than deleted, so a bill that has it keeps saying
 * what it was.
 */
@Injectable()
export class MenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(businessId: string): Promise<{ items: MenuItemView[] }> {
    await this.requireVilla(businessId);
    const items = await this.prisma.menuItem.findMany({
      where: { businessId },
      orderBy: [{ section: 'asc' }, { active: 'desc' }, { name: 'asc' }],
      select: SELECT,
    });
    return { items };
  }

  async create(actor: AuthUser, businessId: string, body: unknown): Promise<{ item: MenuItemView }> {
    await this.requireVilla(businessId);
    const input = parseItem(body, null);

    const item = await this.prisma.$transaction(async (tx) => {
      const created = await tx.menuItem.create({
        data: {
          businessId,
          section: input.section!,
          name: input.name!,
          description: input.description ?? null,
          price: input.section === MenuSection.FREE_BREAKFAST ? 0 : input.price!,
        },
        select: SELECT,
      });
      await this.audit.record(
        {
          action: 'menu_item.added',
          actorUserId: actor.id,
          businessId,
          metadata: { menuItemId: created.id, section: created.section },
        },
        tx,
      );
      return created;
    });

    return { item };
  }

  /** Renames, reprices, or retires and restores a dish. The section is fixed. */
  async update(
    actor: AuthUser,
    businessId: string,
    itemId: string,
    body: unknown,
  ): Promise<{ item: MenuItemView }> {
    await this.requireVilla(businessId);
    const existing = await this.prisma.menuItem.findFirst({
      where: { id: itemId, businessId },
      select: { section: true },
    });
    if (!existing) throw new NotFoundException('That dish is not on this menu.');

    const input = parseItem(body, existing.section);

    const item = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.menuItem.update({
        where: { id: itemId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.price !== undefined && existing.section === MenuSection.PAID
            ? { price: input.price }
            : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
        },
        select: SELECT,
      });
      await this.audit.record(
        {
          action: 'menu_item.updated',
          actorUserId: actor.id,
          businessId,
          metadata: { menuItemId: itemId },
        },
        tx,
      );
      return updated;
    });

    return { item };
  }

  private async requireVilla(businessId: string): Promise<void> {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId, type: BusinessType.VILLA },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('This workspace does not have a menu.');
  }
}

/**
 * The fields of a dish, every fault at once. `section` is the dish's section
 * when updating (fields absent are left alone), or null when creating (the
 * section, name and - on the paid menu - price are required).
 */
function parseItem(
  body: unknown,
  section: MenuSection | null,
): {
  section?: MenuSection;
  name?: string;
  description?: string | null;
  price?: number;
  active?: boolean;
} {
  const source = (body ?? {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const creating = section === null;
  const out: ReturnType<typeof parseItem> = {};

  let resolved = section;
  if (creating) {
    const raw = typeof source.section === 'string' ? source.section.trim().toUpperCase() : '';
    if ((MENU_SECTIONS as readonly string[]).includes(raw)) {
      resolved = raw as MenuSection;
      out.section = resolved;
    } else {
      errors.section = 'Choose the free breakfast menu or the paid menu.';
    }
  }

  if (creating || source.name !== undefined) {
    const name = typeof source.name === 'string' ? source.name.trim().replace(/\s+/g, ' ') : '';
    if (!name) errors.name = 'Enter the dish’s name.';
    else if (name.length > 80) errors.name = 'Use at most 80 characters.';
    else out.name = name;
  }

  if (source.description !== undefined) {
    if (source.description === null || source.description === '') {
      out.description = null;
    } else if (typeof source.description !== 'string') {
      errors.description = 'Must be text.';
    } else {
      const text = source.description.trim().replace(/\s+/g, ' ');
      if (text.length > 200) errors.description = 'Use at most 200 characters.';
      else out.description = text || null;
    }
  }

  if (resolved === MenuSection.PAID && (creating || source.price !== undefined)) {
    const price = parseAmount(source.price, MAX_PRICE);
    if (price === null || price === 0) {
      errors.price = 'Enter the price in rupees, like 1500 or 1500.50.';
    } else {
      out.price = price;
    }
  }

  if (source.active !== undefined) {
    if (typeof source.active !== 'boolean') errors.active = 'Must be true or false.';
    else out.active = source.active;
  }

  const count = Object.keys(errors).length;
  if (count > 0) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: count === 1 ? Object.values(errors)[0] : `${count} details need attention.`,
      errors,
    });
  }

  return out;
}
