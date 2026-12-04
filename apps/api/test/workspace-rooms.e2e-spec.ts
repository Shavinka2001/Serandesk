import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  inviteReception,
  resetDatabase,
  startTestApp,
  uniqueEmail,
  type Client,
  type TestApp,
} from './harness.js';

/**
 * The workspace-scoped rooms routes: the screen knows a business, not a
 * property.
 *
 * The case this exists for is a villa onboarded before business creation
 * wrote a property row. Such a workspace has a villa, an owner and no
 * property, and the Rooms screen used to be a dead end there. Here it is
 * reproduced by deleting the property the API now creates, which leaves
 * exactly the rows an older workspace has.
 *
 * Everything is asserted through the HTTP API, and every case builds its own
 * business and people from a truncated database.
 */
describe('workspace rooms', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await startTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.mail.clear();
  });

  const path = (businessId: string) => `/businesses/${businessId}/rooms`;

  /** Exactly the rows an older workspace has: a business, an owner, no property. */
  async function makeLegacyWorkspace(name: string) {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    await ctx.prisma.property.deleteMany({ where: { businessId: owner.businessId } });

    expect(await ctx.prisma.property.count({ where: { businessId: owner.businessId } })).toBe(0);

    return owner;
  }

  const counts = (businessId: string) =>
    Promise.all([
      ctx.prisma.property.count({ where: { businessId } }),
      ctx.prisma.room.count({ where: { property: { businessId } } }),
    ]);

  describe('an older villa workspace with no property', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;

    beforeEach(async () => {
      owner = await makeLegacyWorkspace('Legacy Villa');
    });

    it('reports no property and no rooms, instead of refusing the screen', async () => {
      const response = await owner.client.get(path(owner.businessId));

      expect(response.status).toBe(200);
      expect(response.body.property).toBeNull();
      expect(response.body.rooms).toEqual([]);
    });

    /** The dead end was here: opening the screen must not be a write. */
    it('writes nothing when the screen is opened or refreshed', async () => {
      await owner.client.get(path(owner.businessId));
      await owner.client.get(path(owner.businessId));
      await owner.client.get(path(owner.businessId));

      expect(await counts(owner.businessId)).toEqual([0, 0]);
    });

    it('creates the property and the first room together when the owner saves', async () => {
      const created = await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      expect(created.status).toBe(201);
      expect(created.body.room.name).toBe('Room 01');
      expect(created.body.createdProperty).toBe(true);
      expect(created.body.property.id).toBeTruthy();

      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('shows the room after a refresh, with exactly one property and one room', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      // A second, independent request: the same thing a page refresh does.
      const refreshed = await owner.client.get(path(owner.businessId));

      expect(refreshed.status).toBe(200);
      expect(refreshed.body.property).not.toBeNull();
      expect(refreshed.body.rooms.map((room: { name: string }) => room.name)).toEqual(['Room 01']);

      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('names the new property after the business, not after anything typed', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      const property = await ctx.prisma.property.findFirstOrThrow({
        where: { businessId: owner.businessId },
      });

      expect(property.name).toBe('Legacy Villa');
      expect(property.kind).toBe('VILLA');
      expect(property.isActive).toBe(true);
    });

    it('reuses the property it created for the second room', async () => {
      const first = await owner.client.post(path(owner.businessId), { name: 'Room 01' });
      const second = await owner.client.post(path(owner.businessId), { name: 'Room 02' });

      expect(second.status).toBe(201);
      expect(second.body.createdProperty).toBe(false);
      expect(second.body.property.id).toBe(first.body.property.id);

      expect(await counts(owner.businessId)).toEqual([1, 2]);
    });

    /** A retry, or an impatient second press on a slow connection. */
    it('adds one room and one property when the same name is submitted twice', async () => {
      const first = await owner.client.post(path(owner.businessId), { name: 'Room 01' });
      const again = await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      expect(first.status).toBe(201);
      expect(again.status).toBe(409);

      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    /**
     * The case application code alone cannot answer: both requests find no
     * property, so both try to create one. Only the unique key on
     * (business_id, slug) decides which stands.
     */
    it('creates one property when two saves of the same name race', async () => {
      const results = await Promise.all([
        owner.client.post(path(owner.businessId), { name: 'Room 01' }),
        owner.client.post(path(owner.businessId), { name: 'Room 01' }),
      ]);

      const created = results.filter((result) => result.status === 201);
      const refused = results.filter((result) => result.status === 409);

      expect(created).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('creates one property when three saves of different names race', async () => {
      const results = await Promise.all([
        owner.client.post(path(owner.businessId), { name: 'Room 01' }),
        owner.client.post(path(owner.businessId), { name: 'Room 02' }),
        owner.client.post(path(owner.businessId), { name: 'Room 03' }),
      ]);

      expect(results.every((result) => result.status === 201)).toBe(true);

      const ids = new Set(results.map((result) => result.body.property.id));
      expect(ids.size).toBe(1);

      expect(await counts(owner.businessId)).toEqual([1, 3]);
    });

    it('writes neither a property nor a room when the name is rejected', async () => {
      const blank = await owner.client.post(path(owner.businessId), { name: '   ' });
      const missing = await owner.client.post(path(owner.businessId), {});
      const long = await owner.client.post(path(owner.businessId), { name: 'R'.repeat(61) });

      expect(blank.status).toBe(400);
      expect(missing.status).toBe(400);
      expect(long.status).toBe(400);

      expect(await counts(owner.businessId)).toEqual([0, 0]);
    });

    it('trims the name before storing it', async () => {
      const created = await owner.client.post(path(owner.businessId), { name: '  Ocean Suite  ' });

      expect(created.status).toBe(201);
      expect(created.body.room.name).toBe('Ocean Suite');
    });

    it('refuses the same name in another case', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });
      const cased = await owner.client.post(path(owner.businessId), { name: 'ROOM 01' });

      expect(cased.status).toBe(409);
      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });
  });

  describe('a villa workspace that already has a property', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let propertyId: string;

    beforeEach(async () => {
      owner = await createOwnerWithBusiness(ctx, { name: 'Current Villa', type: 'VILLA' });
      const property = await ctx.prisma.property.findFirstOrThrow({
        where: { businessId: owner.businessId },
      });
      propertyId = property.id;
    });

    it('reports the property it already has, with no rooms yet', async () => {
      const response = await owner.client.get(path(owner.businessId));

      expect(response.status).toBe(200);
      expect(response.body.property.id).toBe(propertyId);
      expect(response.body.rooms).toEqual([]);
    });

    it('reuses that property rather than creating a second one', async () => {
      const created = await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      expect(created.status).toBe(201);
      expect(created.body.createdProperty).toBe(false);
      expect(created.body.property.id).toBe(propertyId);

      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('shows the room after a refresh, with exactly one property and one room', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      const refreshed = await owner.client.get(path(owner.businessId));

      expect(refreshed.body.property.id).toBe(propertyId);
      expect(refreshed.body.rooms.map((room: { name: string }) => room.name)).toEqual(['Room 01']);

      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('adds one room when the same name is submitted twice', async () => {
      const first = await owner.client.post(path(owner.businessId), { name: 'Room 01' });
      const again = await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      expect(first.status).toBe(201);
      expect(again.status).toBe(409);
      expect(await counts(owner.businessId)).toEqual([1, 1]);
    });

    it('creates no property when two saves race', async () => {
      const results = await Promise.all([
        owner.client.post(path(owner.businessId), { name: 'Room 01' }),
        owner.client.post(path(owner.businessId), { name: 'Room 02' }),
      ]);

      expect(results.every((result) => result.status === 201)).toBe(true);
      expect(await counts(owner.businessId)).toEqual([1, 2]);
    });

    it('is the same list the property-scoped route returns', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      const workspace = await owner.client.get(path(owner.businessId));
      const scoped = await owner.client.get(
        `/businesses/${owner.businessId}/properties/${propertyId}/rooms`,
      );

      expect(scoped.status).toBe(200);
      expect(scoped.body.rooms.map((room: { id: string }) => room.id)).toEqual(
        workspace.body.rooms.map((room: { id: string }) => room.id),
      );
    });
  });

  describe('Reception', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let reception: Client;

    beforeEach(async () => {
      owner = await makeLegacyWorkspace('Reception Villa');

      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });
      reception = staff.client;
    });

    it('reads the empty workspace without creating anything', async () => {
      const response = await reception.get(path(owner.businessId));

      expect(response.status).toBe(200);
      expect(response.body.property).toBeNull();
      expect(response.body.rooms).toEqual([]);
      expect(await counts(owner.businessId)).toEqual([0, 0]);
    });

    it('cannot add a room, and so cannot create a property either', async () => {
      const response = await reception.post(path(owner.businessId), { name: 'Room 01' });

      expect(response.status).toBe(403);
      expect(await counts(owner.businessId)).toEqual([0, 0]);
    });

    it('cannot add a room by claiming a role in the body', async () => {
      const response = await reception.post(path(owner.businessId), {
        name: 'Room 01',
        role: 'OWNER',
      });

      expect(response.status).toBe(403);
      expect(await counts(owner.businessId)).toEqual([0, 0]);
    });

    it('reads the rooms once the owner has added them', async () => {
      await owner.client.post(path(owner.businessId), { name: 'Room 01' });

      const response = await reception.get(path(owner.businessId));

      expect(response.status).toBe(200);
      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual(['Room 01']);
    });
  });

  describe('tenant isolation', () => {
    let villa: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let other: Awaited<ReturnType<typeof createOwnerWithBusiness>>;

    beforeEach(async () => {
      villa = await makeLegacyWorkspace('Private Villa');
      other = await createOwnerWithBusiness(ctx, { name: 'Other Villa', type: 'VILLA' });
    });

    it('does not let another business read this workspace rooms', async () => {
      const response = await other.client.get(path(villa.businessId));
      expect(response.status).toBe(403);
    });

    it('does not let another business add a room or create a property here', async () => {
      const response = await other.client.post(path(villa.businessId), { name: 'Intruder Room' });

      expect(response.status).toBe(403);
      expect(await counts(villa.businessId)).toEqual([0, 0]);
    });

    it('keeps each workspace property and rooms to itself', async () => {
      await villa.client.post(path(villa.businessId), { name: 'Room 01' });
      await other.client.post(path(other.businessId), { name: 'Room 01' });

      const mine = await villa.client.get(path(villa.businessId));
      const theirs = await other.client.get(path(other.businessId));

      expect(mine.body.property.id).not.toBe(theirs.body.property.id);
      expect(mine.body.rooms[0].id).not.toBe(theirs.body.rooms[0].id);

      expect(await counts(villa.businessId)).toEqual([1, 1]);
      expect(await counts(other.businessId)).toEqual([1, 1]);
    });

    it('refuses an anonymous caller', async () => {
      const anonymous = createClient(ctx.baseUrl);

      const read = await anonymous.get(path(villa.businessId));
      const write = await anonymous.post(path(villa.businessId), { name: 'Anonymous Room' });

      expect(read.status).toBe(401);
      expect(write.status).toBe(401);
      expect(await counts(villa.businessId)).toEqual([0, 0]);
    });

    it('loses access on the next request when the member is removed', async () => {
      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, villa.client, villa.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });

      expect((await staff.client.get(path(villa.businessId))).status).toBe(200);

      await villa.client.del(`/businesses/${villa.businessId}/team/members/${staff.userId}`);

      expect((await staff.client.get(path(villa.businessId))).status).toBe(403);
    });

    it('locks out a suspended business, from an already-open session', async () => {
      await ctx.prisma.business.update({
        where: { id: villa.businessId },
        data: { status: 'SUSPENDED' },
      });

      const read = await villa.client.get(path(villa.businessId));
      const write = await villa.client.post(path(villa.businessId), { name: 'Room 01' });

      expect(read.status).toBe(403);
      expect(write.status).toBe(403);
      expect(await counts(villa.businessId)).toEqual([0, 0]);
    });
  });

  describe('restaurant workspaces keep to their own flow', () => {
    it('has no rooms, and never has a villa property created for it', async () => {
      const cafe = await createOwnerWithBusiness(ctx, {
        name: 'Dickwella Cafe',
        type: 'RESTAURANT',
      });

      const read = await cafe.client.get(path(cafe.businessId));
      const write = await cafe.client.post(path(cafe.businessId), { name: 'Room 01' });

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);

      // Its own restaurant property is untouched, and no villa was added.
      const properties = await ctx.prisma.property.findMany({
        where: { businessId: cafe.businessId },
      });
      expect(properties).toHaveLength(1);
      expect(properties[0].kind).toBe('RESTAURANT');
      expect(await ctx.prisma.room.count()).toBe(0);
    });

    it('is refused even with no property at all', async () => {
      const cafe = await createOwnerWithBusiness(ctx, { name: 'Bare Cafe', type: 'RESTAURANT' });
      await ctx.prisma.property.deleteMany({ where: { businessId: cafe.businessId } });

      const read = await cafe.client.get(path(cafe.businessId));
      const write = await cafe.client.post(path(cafe.businessId), { name: 'Room 01' });

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(await counts(cafe.businessId)).toEqual([0, 0]);
    });
  });
});
