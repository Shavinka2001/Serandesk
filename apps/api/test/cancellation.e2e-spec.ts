import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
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
 * Cancelling a booking.
 *
 * A cancelled stay is kept and marked CANCELLED, and stops holding its
 * nights: the partial exclusion constraint is what frees them, so the same
 * room can be let again for the same dates straight away.
 */
describe('booking cancellation', () => {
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

  const MAR_1 = '2027-03-01';
  const MAR_3 = '2027-03-03';

  const bookings = (businessId: string) => `/businesses/${businessId}/bookings`;
  const cancel = (businessId: string, bookingId: string) =>
    `${bookings(businessId)}/${bookingId}/cancel`;

  async function makeVilla(name = 'Cancel Villa') {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const room = await owner.client.post(`/businesses/${owner.businessId}/rooms`, {
      name: 'Room 01',
    });
    expect(room.status).toBe(201);
    return { ...owner, roomId: room.body.room.id as string };
  }

  async function book(
    client: Client,
    businessId: string,
    roomId: string,
    guestName = 'Nimali Perera',
    requestKey = randomUUID(),
  ) {
    const response = await client.post(bookings(businessId), {
      roomId,
      guestName,
      arrival: MAR_1,
      departure: MAR_3,
      requestKey,
    });
    expect(response.status).toBe(201);
    return response.body.booking as { id: string; status: string };
  }

  it('cancels a stay, keeps it as a record and frees its nights', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);
    expect(booking.status).toBe('CONFIRMED');

    const cancelled = await villa.client.post(cancel(villa.businessId, booking.id));
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.alreadyCancelled).toBe(false);
    expect(cancelled.body.booking).toMatchObject({ id: booking.id, status: 'CANCELLED' });
    expect(cancelled.body.booking.cancelledAt).toBeTruthy();

    // Off the upcoming list.
    const list = await villa.client.get(bookings(villa.businessId));
    expect(list.body.bookings).toEqual([]);

    // Kept in the table, with who cancelled it.
    const row = await ctx.prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(row.status).toBe('CANCELLED');
    expect(row.cancelledByUserId).toBe(villa.userId);

    // The room is offered, and can be let, for the same nights.
    const free = await villa.client.get(
      `${bookings(villa.businessId)}/availability?arrival=${MAR_1}&departure=${MAR_3}`,
    );
    expect(free.body.rooms.map((room: { id: string }) => room.id)).toEqual([villa.roomId]);

    const again = await book(villa.client, villa.businessId, villa.roomId, 'Kasun Silva');
    expect(again.status).toBe('CONFIRMED');
  });

  it('keeps a cancelled stay off the front desk', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);
    await villa.client.post(cancel(villa.businessId, booking.id));

    const arrivals = await villa.client.get(`${bookings(villa.businessId)}/day?date=${MAR_1}`);
    const departures = await villa.client.get(`${bookings(villa.businessId)}/day?date=${MAR_3}`);

    expect(arrivals.body.arrivals).toEqual([]);
    expect(departures.body.departures).toEqual([]);
  });

  it('is safe to repeat, and audits one cancellation', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const first = await villa.client.post(cancel(villa.businessId, booking.id));
    const second = await villa.client.post(cancel(villa.businessId, booking.id));

    expect(first.body.alreadyCancelled).toBe(false);
    expect(second.status).toBe(200);
    expect(second.body.alreadyCancelled).toBe(true);
    expect(second.body.booking.status).toBe('CANCELLED');

    const audits = await ctx.prisma.auditLog.count({ where: { action: 'booking.cancelled' } });
    expect(audits).toBe(1);
  });

  it('writes one cancellation when two arrive at once', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const answers = await Promise.all([
      villa.client.post(cancel(villa.businessId, booking.id)),
      villa.client.post(cancel(villa.businessId, booking.id)),
      villa.client.post(cancel(villa.businessId, booking.id)),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(answers.filter((answer) => answer.body.alreadyCancelled === false)).toHaveLength(1);

    const audits = await ctx.prisma.auditLog.count({ where: { action: 'booking.cancelled' } });
    expect(audits).toBe(1);
  });

  it('answers a retry of the original submission with the cancelled booking, not a new one', async () => {
    const villa = await makeVilla();
    const requestKey = randomUUID();
    const booking = await book(villa.client, villa.businessId, villa.roomId, 'Nimali', requestKey);
    await villa.client.post(cancel(villa.businessId, booking.id));

    const retry = await villa.client.post(bookings(villa.businessId), {
      roomId: villa.roomId,
      guestName: 'Nimali',
      arrival: MAR_1,
      departure: MAR_3,
      requestKey,
    });

    expect(retry.status).toBe(201);
    expect(retry.body.duplicate).toBe(true);
    expect(retry.body.booking).toMatchObject({ id: booking.id, status: 'CANCELLED' });
    expect(await ctx.prisma.booking.count()).toBe(1);
  });

  it('lets Reception cancel', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    expect((await reception.client.post('/invitations/accept', { token })).status).toBe(200);

    const response = await reception.client.post(cancel(villa.businessId, booking.id));
    expect(response.status).toBe(200);
    expect(response.body.booking.status).toBe('CANCELLED');
  });

  it("answers 404 for another business's booking, and leaves it alone", async () => {
    const mine = await makeVilla('Mine');
    const theirs = await makeVilla('Theirs');
    const booking = await book(theirs.client, theirs.businessId, theirs.roomId);

    const response = await mine.client.post(cancel(mine.businessId, booking.id));
    expect(response.status).toBe(404);

    // Through their business id, without being a member: refused by policy.
    const intruding = await mine.client.post(cancel(theirs.businessId, booking.id));
    expect(intruding.status).toBe(403);

    const row = await ctx.prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(row.status).toBe('CONFIRMED');
  });

  it('refuses Reception a stay that has already ended', async () => {
    const villa = await makeVilla();
    const propertyId = (
      await ctx.prisma.room.findUniqueOrThrow({ where: { id: villa.roomId } })
    ).propertyId;

    const past = await ctx.prisma.booking.create({
      data: {
        propertyId,
        roomId: villa.roomId,
        guestName: 'Long Gone',
        arrivalDate: new Date('2020-01-01T00:00:00.000Z'),
        departureDate: new Date('2020-01-03T00:00:00.000Z'),
        requestKey: randomUUID(),
      },
    });

    // The Owner may cancel a past stay nobody checked in (past-stays spec);
    // the desk may not.
    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    await reception.client.post('/invitations/accept', { token });

    const response = await reception.client.post(cancel(villa.businessId, past.id));
    expect(response.status).toBe(409);

    const row = await ctx.prisma.booking.findUniqueOrThrow({ where: { id: past.id } });
    expect(row.status).toBe('CONFIRMED');
  });

  it('needs a session and a valid id', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const anonymous = createClient(ctx.baseUrl);
    expect((await anonymous.post(cancel(villa.businessId, booking.id))).status).toBe(401);

    expect((await villa.client.post(cancel(villa.businessId, 'not-an-id'))).status).toBe(400);
  });

  it('is enforced by the database: two confirmed stays still cannot share a night', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    // Bringing a cancelled stay back over a new one is refused by the
    // constraint itself, whatever writes it.
    await villa.client.post(cancel(villa.businessId, booking.id));
    await book(villa.client, villa.businessId, villa.roomId, 'Kasun Silva');

    await expect(
      ctx.prisma.$executeRaw`
        UPDATE "booking" SET "status" = 'CONFIRMED', "cancelled_at" = NULL
        WHERE "id" = ${booking.id}::uuid
      `,
    ).rejects.toThrow();
  });
});
