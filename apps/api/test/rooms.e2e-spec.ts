import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  addProperty,
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  firstPropertyId,
  inviteReception,
  resetDatabase,
  startTestApp,
  uniqueEmail,
  type Client,
  type TestApp,
} from './harness.js';

/**
 * Rooms: creation and listing.
 *
 * Everything is asserted through the HTTP API, because that is the boundary
 * that decides what is allowed. A hidden button proves nothing, so every rule
 * is checked by calling the route the way a client could.
 *
 * Each case starts from a truncated database and builds its own business,
 * property and people, so no case can read or depend on another's rooms.
 */
describe('rooms', () => {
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

  /** The rooms route for one business and property. */
  const roomsPath = (businessId: string, propertyId: string) =>
    `/businesses/${businessId}/properties/${propertyId}/rooms`;

  describe('an owner adding the first room', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let propertyId: string;

    beforeEach(async () => {
      owner = await createOwnerWithBusiness(ctx, { name: 'Hiriketiya Villa', type: 'VILLA' });
      propertyId = await firstPropertyId(ctx, owner.businessId);
    });

    it('starts with no rooms, rather than with an error', async () => {
      const response = await owner.client.get(roomsPath(owner.businessId, propertyId));

      expect(response.status).toBe(200);
      expect(response.body.rooms).toEqual([]);
    });

    it('adds a room and reads it back on a fresh request', async () => {
      const created = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 01',
      });

      expect(created.status).toBe(201);
      expect(created.body.room.name).toBe('Room 01');

      // A second, independent request: this is what a page refresh does, and
      // it is the only thing that proves the room was actually written.
      const listed = await owner.client.get(roomsPath(owner.businessId, propertyId));

      expect(listed.status).toBe(200);
      expect(listed.body.rooms.map((room: { name: string }) => room.name)).toEqual(['Room 01']);
      expect(listed.body.rooms[0].id).toBe(created.body.room.id);
    });

    it('keeps rooms in the order they were added', async () => {
      for (const name of ['Room 01', 'Ocean Suite', 'Room 10', 'Room 2']) {
        const response = await owner.client.post(roomsPath(owner.businessId, propertyId), { name });
        expect(response.status).toBe(201);
      }

      const listed = await owner.client.get(roomsPath(owner.businessId, propertyId));

      expect(listed.body.rooms.map((room: { name: string }) => room.name)).toEqual([
        'Room 01',
        'Ocean Suite',
        'Room 10',
        'Room 2',
      ]);
    });

    it('trims the name and stores what the list will show', async () => {
      const created = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: '   Garden Room   ',
      });

      expect(created.status).toBe(201);
      expect(created.body.room.name).toBe('Garden Room');

      const row = await ctx.prisma.room.findUnique({ where: { id: created.body.room.id } });
      expect(row?.name).toBe('Garden Room');
    });

    it('refuses a name that is empty or only whitespace', async () => {
      const empty = await owner.client.post(roomsPath(owner.businessId, propertyId), { name: '' });
      const spaces = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: '     ',
      });
      const missing = await owner.client.post(roomsPath(owner.businessId, propertyId), {});

      expect(empty.status).toBe(400);
      expect(spaces.status).toBe(400);
      expect(missing.status).toBe(400);

      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(0);
    });

    it('refuses a name longer than the field allows', async () => {
      const response = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'R'.repeat(61),
      });

      expect(response.status).toBe(400);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(0);
    });
  });

  describe('duplicate names', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let propertyId: string;

    beforeEach(async () => {
      owner = await createOwnerWithBusiness(ctx, { name: 'Duplicate Villa', type: 'VILLA' });
      propertyId = await firstPropertyId(ctx, owner.businessId);
      const first = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 01',
      });
      expect(first.status).toBe(201);
    });

    it('refuses the same name again', async () => {
      const again = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 01',
      });

      expect(again.status).toBe(409);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(1);
    });

    it('refuses the same name in a different case', async () => {
      const lower = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'room 01',
      });
      const upper = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'ROOM 01',
      });

      expect(lower.status).toBe(409);
      expect(upper.status).toBe(409);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(1);
    });

    it('refuses the same name padded with whitespace', async () => {
      const padded = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: '  Room 01  ',
      });

      expect(padded.status).toBe(409);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(1);
    });

    it('says what is wrong in a sentence a person can act on', async () => {
      const again = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 01',
      });

      // Not a field rule and not an internal code: this one is shown as-is.
      expect(String(again.body.message)).toMatch(/already exists/i);
    });

    /**
     * The case the application check alone cannot answer.
     *
     * Both requests read an empty property, both decide the name is free, and
     * both insert. Only `room_one_name_per_property` decides which stands.
     */
    it('lets exactly one of three concurrent submissions of the same name win', async () => {
      const second = await addProperty(ctx, owner.businessId, { name: 'Race Property' });

      const results = await Promise.all([
        owner.client.post(roomsPath(owner.businessId, second), { name: 'Room 07' }),
        owner.client.post(roomsPath(owner.businessId, second), { name: 'Room 07' }),
        owner.client.post(roomsPath(owner.businessId, second), { name: 'room 07' }),
      ]);

      const created = results.filter((result) => result.status === 201);
      const refused = results.filter((result) => result.status === 409);

      expect(created).toHaveLength(1);
      expect(refused).toHaveLength(2);
      expect(await ctx.prisma.room.count({ where: { propertyId: second } })).toBe(1);
    });

    it('accepts the same name at another property of the same business', async () => {
      const second = await addProperty(ctx, owner.businessId, { name: 'Garden Wing' });

      const response = await owner.client.post(roomsPath(owner.businessId, second), {
        name: 'Room 01',
      });

      expect(response.status).toBe(201);
      expect(await ctx.prisma.room.count({ where: { propertyId: second } })).toBe(1);
    });

    it('accepts the same name at another business', async () => {
      const other = await createOwnerWithBusiness(ctx, { name: 'Dickwella Villa', type: 'VILLA' });
      const otherProperty = await firstPropertyId(ctx, other.businessId);

      const response = await other.client.post(roomsPath(other.businessId, otherProperty), {
        name: 'Room 01',
      });

      expect(response.status).toBe(201);

      // Each property sees its own room and only its own.
      const mine = await owner.client.get(roomsPath(owner.businessId, propertyId));
      const theirs = await other.client.get(roomsPath(other.businessId, otherProperty));

      expect(mine.body.rooms).toHaveLength(1);
      expect(theirs.body.rooms).toHaveLength(1);
      expect(mine.body.rooms[0].id).not.toBe(theirs.body.rooms[0].id);
    });
  });

  describe('Reception', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let propertyId: string;
    let reception: Client;

    beforeEach(async () => {
      owner = await createOwnerWithBusiness(ctx, { name: 'Staffed Villa', type: 'VILLA' });
      propertyId = await firstPropertyId(ctx, owner.businessId);

      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });
      reception = staff.client;
    });

    it('reads the rooms the owner added', async () => {
      await owner.client.post(roomsPath(owner.businessId, propertyId), { name: 'Room 01' });

      const response = await reception.get(roomsPath(owner.businessId, propertyId));

      expect(response.status).toBe(200);
      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual(['Room 01']);
    });

    it('reads an empty list without an error when there are no rooms yet', async () => {
      const response = await reception.get(roomsPath(owner.businessId, propertyId));

      expect(response.status).toBe(200);
      expect(response.body.rooms).toEqual([]);
    });

    it('cannot add a room', async () => {
      const response = await reception.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 02',
      });

      expect(response.status).toBe(403);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(0);
    });

    it('cannot add a room by claiming a role in the body', async () => {
      const response = await reception.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 02',
        role: 'OWNER',
      });

      expect(response.status).toBe(403);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(0);
    });
  });

  describe('another business', () => {
    let villa: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let villaProperty: string;
    let other: Awaited<ReturnType<typeof createOwnerWithBusiness>>;

    beforeEach(async () => {
      villa = await createOwnerWithBusiness(ctx, { name: 'Private Villa', type: 'VILLA' });
      villaProperty = await firstPropertyId(ctx, villa.businessId);
      await villa.client.post(roomsPath(villa.businessId, villaProperty), { name: 'Room 01' });

      other = await createOwnerWithBusiness(ctx, { name: 'Other Villa', type: 'VILLA' });
    });

    it('cannot list the rooms of another business through that business workspace', async () => {
      const response = await other.client.get(roomsPath(villa.businessId, villaProperty));
      expect(response.status).toBe(403);
    });

    it('cannot add a room to the property of another business', async () => {
      const response = await other.client.post(roomsPath(villa.businessId, villaProperty), {
        name: 'Intruder Room',
      });

      expect(response.status).toBe(403);
      expect(await ctx.prisma.room.count({ where: { propertyId: villaProperty } })).toBe(1);
    });

    /**
     * The attack the business-level check alone would miss: a caller who is a
     * legitimate member of their own business, naming somebody else's property
     * in the path.
     */
    it('cannot reach another business property through its own workspace', async () => {
      const read = await other.client.get(roomsPath(other.businessId, villaProperty));
      const write = await other.client.post(roomsPath(other.businessId, villaProperty), {
        name: 'Smuggled Room',
      });

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(await ctx.prisma.room.count({ where: { propertyId: villaProperty } })).toBe(1);
    });

    it('refuses an anonymous caller', async () => {
      const anonymous = createClient(ctx.baseUrl);

      const read = await anonymous.get(roomsPath(villa.businessId, villaProperty));
      const write = await anonymous.post(roomsPath(villa.businessId, villaProperty), {
        name: 'Anonymous Room',
      });

      expect(read.status).toBe(401);
      expect(write.status).toBe(401);
    });

    it('refuses a property id that does not exist', async () => {
      const response = await villa.client.get(
        roomsPath(villa.businessId, '00000000-0000-4000-8000-000000000000'),
      );

      expect(response.status).toBe(404);
    });

    it('refuses a property id that is not an id at all', async () => {
      const response = await villa.client.get(roomsPath(villa.businessId, 'not-a-uuid'));
      expect(response.status).toBe(400);
    });
  });

  describe('restaurant workspaces stay focused on their own features', () => {
    it('has no rooms on a restaurant property', async () => {
      const cafe = await createOwnerWithBusiness(ctx, {
        name: 'Dickwella Cafe',
        type: 'RESTAURANT',
      });
      const propertyId = await firstPropertyId(ctx, cafe.businessId);

      const read = await cafe.client.get(roomsPath(cafe.businessId, propertyId));
      const write = await cafe.client.post(roomsPath(cafe.businessId, propertyId), {
        name: 'Room 01',
      });

      expect(read.status).toBe(404);
      expect(write.status).toBe(404);
      expect(await ctx.prisma.room.count({ where: { propertyId } })).toBe(0);
    });
  });

  describe('a suspended business', () => {
    it('is locked out of rooms, from an already-open session', async () => {
      const owner = await createOwnerWithBusiness(ctx, { name: 'Suspended Villa', type: 'VILLA' });
      const propertyId = await firstPropertyId(ctx, owner.businessId);

      await ctx.prisma.business.update({
        where: { id: owner.businessId },
        data: { status: 'SUSPENDED' },
      });

      const read = await owner.client.get(roomsPath(owner.businessId, propertyId));
      const write = await owner.client.post(roomsPath(owner.businessId, propertyId), {
        name: 'Room 01',
      });

      expect(read.status).toBe(403);
      expect(write.status).toBe(403);
    });
  });

  describe('a removed member', () => {
    it('loses rooms access on the next request', async () => {
      const owner = await createOwnerWithBusiness(ctx, { name: 'Revoking Villa', type: 'VILLA' });
      const propertyId = await firstPropertyId(ctx, owner.businessId);

      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });

      const before = await staff.client.get(roomsPath(owner.businessId, propertyId));
      expect(before.status).toBe(200);

      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      // Same session, same cookie: membership is resolved on every request.
      const after = await staff.client.get(roomsPath(owner.businessId, propertyId));
      expect(after.status).toBe(403);
    });
  });
});
