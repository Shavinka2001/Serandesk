import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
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
 * Recording a past stay: a direct booking that nobody entered while the
 * guest was here, written into the system after they left.
 *
 * The Owner alone may do it (`recordPastStays`): book a stay whose departure
 * has passed, check it in after the fact, and cancel one nobody checked in.
 * Reception keeps every rule it had. The check-out that finishes the record
 * leaves the housekeeping board alone, because that room was cleaned long ago.
 */
describe('past stays', () => {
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

  function day(offset: number): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Colombo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const base = new Date(`${parts}T00:00:00.000Z`);
    base.setUTCDate(base.getUTCDate() + offset);
    return base.toISOString().slice(0, 10);
  }

  const checkInForm = {
    fullName: 'Anna Müller',
    nationality: 'DE',
    documentType: 'PASSPORT',
    documentNumber: 'C01X00T47',
    adults: 2,
    children: 0,
    companions: [],
  };

  async function makeVilla() {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Past Villa', type: 'VILLA' });
    const room = await owner.client.post(`/businesses/${owner.businessId}/rooms`, {
      name: 'Room 01',
    });
    expect(room.status).toBe(201);

    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, owner.client, owner.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    const accepted = await reception.client.post('/invitations/accept', { token });
    expect(accepted.status).toBe(200);

    return { ...owner, reception: reception.client, roomId: room.body.room.id as string };
  }

  const bookings = (businessId: string) => `/businesses/${businessId}/bookings`;

  function book(
    client: Client,
    businessId: string,
    roomId: string,
    arrival: string,
    departure: string,
  ) {
    return client.post(bookings(businessId), {
      roomId,
      guestName: 'Anna',
      arrival,
      departure,
      source: 'DIRECT',
      requestKey: randomUUID(),
    });
  }

  it('lets the Owner record a whole past stay, leaving housekeeping alone', async () => {
    const villa = await makeVilla();

    // The room is ready now: somebody cleaned it after the guest left.
    const before = await ctx.prisma.room.findUniqueOrThrow({ where: { id: villa.roomId } });
    expect(before.housekeepingStatus).toBe('CLEAN');

    const booked = await book(villa.client, villa.businessId, villa.roomId, day(-5), day(-2));
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const path = `${bookings(villa.businessId)}/${booked.body.booking.id}`;

    const checkedIn = await villa.client.put(`${path}/check-in`, checkInForm);
    expect(checkedIn.status, JSON.stringify(checkedIn.body)).toBe(200);
    expect(checkedIn.body.firstCheckIn).toBe(true);

    const room = await villa.client.put(`${path}/bill/room`, {
      amount: '30000',
      currency: 'LKR',
      collectedBy: 'VILLA',
    });
    expect(room.status, JSON.stringify(room.body)).toBe(200);
    const paid = await villa.client.post(`${path}/bill/payments`, {
      amount: '30000',
      method: 'CASH',
      requestKey: randomUUID(),
    });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);

    const out = await villa.client.post(`${path}/check-out`, {});
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.bill.status).toBe('FINAL');
    expect(out.body.checkOut.balanceDue).toBe(0);

    const after = await ctx.prisma.room.findUniqueOrThrow({ where: { id: villa.roomId } });
    expect(after.housekeepingStatus).toBe('CLEAN');

    const entries = await ctx.prisma.auditLog.findMany({
      where: { action: { in: ['booking.checked_in', 'booking.checked_out'] } },
    });
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect((entry.metadata as Record<string, unknown>).pastStay).toBe(true);
    }
  });

  it('refuses Reception a booking whose stay has already ended', async () => {
    const villa = await makeVilla();

    const refused = await book(villa.reception, villa.businessId, villa.roomId, day(-5), day(-2));
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/Only the Owner/);
    expect(await ctx.prisma.booking.count()).toBe(0);

    // Leaving today is over too: the last night was last night.
    const today = await book(villa.reception, villa.businessId, villa.roomId, day(-2), day(0));
    expect(today.status).toBe(403);
  });

  it('still lets Reception book a guest who arrived earlier and is here tonight', async () => {
    const villa = await makeVilla();

    const booked = await book(villa.reception, villa.businessId, villa.roomId, day(-2), day(1));
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);

    const path = `${bookings(villa.businessId)}/${booked.body.booking.id}`;
    const checkedIn = await villa.reception.put(`${path}/check-in`, checkInForm);
    expect(checkedIn.status, JSON.stringify(checkedIn.body)).toBe(200);
  });

  it('refuses a past stay over nights another guest held', async () => {
    const villa = await makeVilla();

    const first = await book(villa.client, villa.businessId, villa.roomId, day(-6), day(-3));
    expect(first.status).toBe(201);

    const clash = await book(villa.client, villa.businessId, villa.roomId, day(-4), day(-1));
    expect(clash.status).toBe(409);
  });

  it('lets the Owner cancel a past stay nobody checked in, and not one checked in', async () => {
    const villa = await makeVilla();

    const mistake = await book(villa.client, villa.businessId, villa.roomId, day(-5), day(-3));
    expect(mistake.status).toBe(201);
    const mistakePath = `${bookings(villa.businessId)}/${mistake.body.booking.id}`;

    // The desk may not; the Owner may.
    expect((await villa.reception.post(`${mistakePath}/cancel`)).status).toBe(409);
    const cancelled = await villa.client.post(`${mistakePath}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body.booking.status).toBe('CANCELLED');

    const stayed = await book(villa.client, villa.businessId, villa.roomId, day(-3), day(-1));
    expect(stayed.status).toBe(201);
    const stayedPath = `${bookings(villa.businessId)}/${stayed.body.booking.id}`;
    expect((await villa.client.put(`${stayedPath}/check-in`, checkInForm)).status).toBe(200);

    const refused = await villa.client.post(`${stayedPath}/cancel`);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/checked in/);
  });

  it('still marks the room dirty for a guest leaving today', async () => {
    const villa = await makeVilla();

    const booked = await book(villa.client, villa.businessId, villa.roomId, day(-2), day(0));
    expect(booked.status).toBe(201);
    const path = `${bookings(villa.businessId)}/${booked.body.booking.id}`;
    expect((await villa.client.put(`${path}/check-in`, checkInForm)).status).toBe(200);
    await villa.client.put(`${path}/bill/room`, { amount: '10000', currency: 'LKR', collectedBy: 'VILLA' });
    await villa.client.post(`${path}/bill/payments`, {
      amount: '10000',
      method: 'CASH',
      requestKey: randomUUID(),
    });

    const out = await villa.client.post(`${path}/check-out`, {});
    expect(out.status, JSON.stringify(out.body)).toBe(200);

    const room = await ctx.prisma.room.findUniqueOrThrow({ where: { id: villa.roomId } });
    expect(room.housekeepingStatus).toBe('DIRTY');
  });
});
