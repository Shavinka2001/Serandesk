import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BusinessType, Prisma, PropertyKind } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

export type RoomSummary = {
  id: string;
  name: string;
  createdAt: Date;
};

export type PropertySummary = {
  id: string;
  name: string;
};

/** The sentence a person sees when the name is already taken at this property. */
const DUPLICATE_MESSAGE =
  'A room with that name already exists at this property.';

/** The business this workspace is for, as the rooms routes need it. */
type RoomsBusiness = {
  id: string;
  displayName: string;
  slug: string;
};

@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Workspace-scoped: the single-property pilot, where the screen knows a
  // business and not a property.
  // -------------------------------------------------------------------------

  /**
   * The rooms of this workspace's villa, and the property they belong to.
   *
   * Strictly read-only, including when there is no property yet: opening or
   * refreshing a screen must never write. A workspace whose property has not
   * been created reports `property: null` with an empty list, which is what
   * lets the screen offer the owner a first room instead of a dead end.
   */
  async listForBusiness(
    businessId: string,
  ): Promise<{ property: PropertySummary | null; rooms: RoomSummary[] }> {
    const business = await this.requireVillaBusiness(businessId);
    const property = await this.findVillaProperty(this.prisma, business.id);

    if (!property) return { property: null, rooms: [] };

    return {
      property: { id: property.id, name: property.name },
      rooms: await this.roomsOf(property.id),
    };
  }

  /**
   * Adds a room to this workspace, creating the property it needs if the
   * workspace has none.
   *
   * Both writes happen in one transaction, so a workspace can never be left
   * holding a property that was created for a room that was then refused.
   *
   * The property is found through the business relationship — its
   * `business_id` — and never by matching a name against anything. A business
   * that already has a villa property always reuses it; only a workspace with
   * none gets one created, named after the business it belongs to.
   *
   * Two things make this safe to repeat, which matters because the thing that
   * triggers it is somebody pressing a button:
   *
   *   - the property is inserted with ON CONFLICT DO NOTHING on its unique key
   *     (business_id, slug), so concurrent saves settle inside Postgres
   *     without raising anything: the second waits for the first to commit,
   *     adds nothing, and reads the row that is now there;
   *   - the room is held to one name per property by
   *     `room_one_name_per_property`, so a double submission adds one room and
   *     reports the second as a duplicate.
   *
   * Because the property cannot raise a unique violation, a P2002 in here is
   * always the room name: there is no error to classify and nothing to retry.
   */
  async createForBusiness(
    actor: AuthUser,
    businessId: string,
    name: string,
  ): Promise<{
    property: PropertySummary;
    room: RoomSummary;
    createdProperty: boolean;
  }> {
    const business = await this.requireVillaBusiness(businessId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await this.findVillaProperty(tx, business.id);
        const property =
          existing ?? (await this.ensureDefaultProperty(tx, business));

        // Read first so the ordinary duplicate gets a clear answer without
        // relying on a database error. The index behind it is what settles
        // two concurrent submissions of the same name.
        const taken = await tx.room.findFirst({
          where: {
            propertyId: property.id,
            name: { equals: name, mode: 'insensitive' },
          },
          select: { id: true },
        });
        if (taken) throw new ConflictException(DUPLICATE_MESSAGE);

        const room = await tx.room.create({
          data: { propertyId: property.id, name },
        });

        await this.audit.record(
          {
            action: 'room.created',
            actorUserId: actor.id,
            businessId: business.id,
            metadata: {
              propertyId: property.id,
              roomId: room.id,
              name: room.name,
              createdProperty: existing === null,
            },
          },
          tx,
        );

        return {
          property: { id: property.id, name: property.name },
          room: { id: room.id, name: room.name, createdAt: room.createdAt },
          createdProperty: existing === null,
        };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(DUPLICATE_MESSAGE);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Property-scoped: the shape a business with more than one property needs.
  // -------------------------------------------------------------------------

  /**
   * The rooms of one property, oldest first.
   *
   * Ordered by creation rather than by name: "Room 10" sorts before "Room 2"
   * alphabetically, and a list that reorders itself as rooms are added is
   * harder to scan mid-shift than one that simply grows at the bottom.
   */
  async listForProperty(
    businessId: string,
    propertyId: string,
  ): Promise<RoomSummary[]> {
    await this.requireRoomsProperty(businessId, propertyId);
    return this.roomsOf(propertyId);
  }

  /**
   * Adds one room to a named property of the caller's business.
   *
   * `name` arrives already trimmed from the controller's validator. Duplicate
   * names are refused twice over: a case-insensitive read first, so the
   * ordinary case gets a clear answer without relying on a database error,
   * and the unique index on (property_id, lower(name)) behind it, which is
   * what settles two concurrent submissions of the same name. Both paths end
   * in the same 409 and the same sentence, so a race is indistinguishable
   * from a plain duplicate to whoever is typing.
   */
  async create(
    actor: AuthUser,
    businessId: string,
    propertyId: string,
    name: string,
  ): Promise<RoomSummary> {
    await this.requireRoomsProperty(businessId, propertyId);

    const taken = await this.prisma.room.findFirst({
      where: { propertyId, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) throw new ConflictException(DUPLICATE_MESSAGE);

    try {
      const room = await this.prisma.$transaction(async (tx) => {
        const created = await tx.room.create({ data: { propertyId, name } });

        await this.audit.record(
          {
            action: 'room.created',
            actorUserId: actor.id,
            businessId,
            metadata: { propertyId, roomId: created.id, name: created.name },
          },
          tx,
        );

        return created;
      });

      return { id: room.id, name: room.name, createdAt: room.createdAt };
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException(DUPLICATE_MESSAGE);
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // Shared
  // -------------------------------------------------------------------------

  private async roomsOf(propertyId: string): Promise<RoomSummary[]> {
    const rooms = await this.prisma.room.findMany({
      where: { propertyId },
      orderBy: { createdAt: 'asc' },
    });

    return rooms.map((room) => ({
      id: room.id,
      name: room.name,
      createdAt: room.createdAt,
    }));
  }

  /**
   * This workspace's villa property, found by its business relationship.
   *
   * Deliberately not filtered by `isActive`: a property somebody has
   * deactivated still holds its rooms, and skipping it here would quietly
   * create a second property beside it. Oldest first, so a business that
   * somehow holds two always resolves to the same one.
   */
  private async findVillaProperty(
    client: Prisma.TransactionClient | PrismaService,
    businessId: string,
  ) {
    return client.property.findFirst({
      where: { businessId, kind: PropertyKind.VILLA },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * The workspace's default property, created only if it is not already there.
   *
   * INSERT ... ON CONFLICT DO NOTHING, then read it back. That is the whole
   * concurrency story for the property:
   *
   *   - the slug is derived from the business, so two racing saves aim at the
   *     same unique key and cannot both insert;
   *   - the second blocks until the first commits, then adds nothing, and the
   *     read that follows sees the committed row;
   *   - nothing is raised either way, so the caller has no unique violation to
   *     tell apart from a duplicate room name.
   *
   * Prisma's `upsert` was the obvious thing to reach for and is the wrong
   * tool here: with an empty update it does not compile to ON CONFLICT, so it
   * falls back to a read and an insert, and the race returns as a P2002 that
   * the caller can only classify by reading the error text. That guess is
   * what this replaces.
   */
  private async ensureDefaultProperty(
    tx: Prisma.TransactionClient,
    business: RoomsBusiness,
  ) {
    // A business whose own slug is already taken by a property of another kind
    // gets a distinct one, so this cannot resolve to a restaurant outlet and
    // hang rooms off it.
    const sameSlug = await tx.property.findUnique({
      where: {
        businessId_slug: { businessId: business.id, slug: business.slug },
      },
      select: { kind: true },
    });

    const slug =
      sameSlug && sameSlug.kind !== PropertyKind.VILLA
        ? `${business.slug}-villa`
        : business.slug;

    await tx.$executeRaw`
      INSERT INTO "property" (
        "id", "business_id", "name", "slug", "kind", "is_active", "created_at", "updated_at"
      )
      VALUES (
        ${randomUUID()}::uuid,
        ${business.id}::uuid,
        ${business.displayName},
        ${slug},
        ${PropertyKind.VILLA}::"property_kind",
        true,
        now(),
        now()
      )
      ON CONFLICT ("business_id", "slug") DO NOTHING
    `;

    return tx.property.findUniqueOrThrow({
      where: { businessId_slug: { businessId: business.id, slug } },
    });
  }

  /**
   * The business this workspace is for, provided it is the kind that has
   * rooms at all.
   *
   * Membership has already been proved by the policy; this only decides
   * whether rooms exist here. A restaurant answers 404 on both reading and
   * writing, so a restaurant workspace keeps to its own features whatever
   * address is typed.
   */
  private async requireVillaBusiness(
    businessId: string,
  ): Promise<RoomsBusiness> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { id: true, displayName: true, slug: true, type: true },
    });

    if (!business) throw new NotFoundException('Business not found.');

    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('This workspace does not have rooms.');
    }

    return {
      id: business.id,
      displayName: business.displayName,
      slug: business.slug,
    };
  }

  /**
   * The property these rooms belong to, provided it is this business's and is
   * the kind of property that has rooms at all.
   *
   * The business id has already been proved against a membership by the
   * policy; this is what stops a property id from another business, or a
   * restaurant outlet, from being reached through a workspace the caller does
   * legitimately belong to. Both answer 404 rather than 403: whether some
   * other tenant owns that id is not this caller's business to learn.
   */
  private async requireRoomsProperty(
    businessId: string,
    propertyId: string,
  ): Promise<void> {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, businessId },
      select: { kind: true },
    });

    if (!property) throw new NotFoundException('Property not found.');

    if (property.kind !== PropertyKind.VILLA) {
      throw new NotFoundException('This property does not have rooms.');
    }
  }
}

/**
 * A unique violation.
 *
 * On the rooms paths the only unique key that can be violated is
 * `room_one_name_per_property`: the property is inserted with ON CONFLICT DO
 * NOTHING and raises nothing. So this needs no knowledge of which constraint
 * it was, and never goes reading error text to guess.
 */
function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
