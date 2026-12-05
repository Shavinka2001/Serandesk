import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createOwnerWithBusiness,
  createVerifiedUser,
  resetDatabase,
  startTestApp,
  tokenFromMail,
  type Client,
  type TestApp,
} from './harness.js';

/**
 * Reports: a villa's month in figures, for the Owner. Nights belong to the
 * month they are slept in and the room charge is split with them; a block
 * takes nights off sale; a dollar charge counts at the villa's rate; extras
 * and payments count on the day they happened.
 */
describe('reports', () => {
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

  /** Today on the villa's calendar, "2026-12-06". */
  function today(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Colombo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  /** "YYYY-MM", `offset` months from this one. */
  function monthFromNow(offset: number): string {
    const [year, month] = today().split('-').map(Number);
    const at = new Date(Date.UTC(year, month - 1 + offset, 1));
    return at.toISOString().slice(0, 7);
  }

  const daysIn = (month: string) => {
    const [year, index] = month.split('-').map(Number);
    return new Date(Date.UTC(year, index, 0)).getUTCDate();
  };

  async function makeVilla() {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Counting Villa', type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const name of ['Garden', 'Lake', 'Hill']) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    const bookings = `/businesses/${owner.businessId}/bookings`;
    const book = async (
      roomId: string,
      arrival: string,
      departure: string,
      extra: Record<string, unknown> = {},
    ) => {
      const created = await owner.client.post(bookings, {
        roomId,
        guestName: 'Asha Perera',
        arrival,
        departure,
        requestKey: randomUUID(),
        ...extra,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return created.body.booking as { id: string };
    };
    const bill = (bookingId: string) => `${bookings}/${bookingId}/bill`;
    const charge = async (bookingId: string, amount: string, currency: 'LKR' | 'USD', collectedBy: 'VILLA' | 'CHANNEL') => {
      const set = await owner.client.put(`${bill(bookingId)}/room`, { amount, currency, collectedBy });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
    };
    const report = async (month?: string, client: Client = owner.client) => {
      const path = `/businesses/${owner.businessId}/reports${month === undefined ? '' : `?month=${month}`}`;
      return client.get(path);
    };
    return { ...owner, rooms, bookings, book, bill, charge, report };
  }

  async function join(villa: { client: Client; businessId: string }, role: 'RECEPTION' | 'HOUSEKEEPING') {
    const member = await createVerifiedUser(ctx, { name: 'Nimal Silva' });
    const invited = await villa.client.post(`/businesses/${villa.businessId}/team/invitations`, {
      email: member.email,
      role,
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const token = tokenFromMail(ctx.mail, member.email, 'invite');
    expect((await member.client.post('/invitations/accept', { token })).status).toBe(200);
    return member;
  }

  // -------------------------------------------------------------------------

  it('adds up a month the way hotels count, beside the month before', async () => {
    const villa = await makeVilla();
    const [garden, lake, hill] = villa.rooms;
    const month = monthFromNow(2);
    const before = monthFromNow(1);
    const day = (n: number) => `${month}-${String(n).padStart(2, '0')}`;
    const lastOfBefore = `${before}-${String(daysIn(before)).padStart(2, '0')}`;

    // A dollar rate of 300.
    expect(
      (await villa.client.put(`/businesses/${villa.businessId}/exchange-rate/house`, { rate: '300' })).status,
    ).toBe(200);

    // Garden: three nights direct, LKR 30,000, the villa collects.
    const direct = await villa.book(garden.id, day(3), day(6));
    await villa.charge(direct.id, '30000', 'LKR', 'VILLA');
    // Lake: Booking.com, $100 the channel collects, across the turn of the month.
    const channel = await villa.book(lake.id, lastOfBefore, day(2), { source: 'BOOKING_COM' });
    await villa.charge(channel.id, '100', 'USD', 'CHANNEL');
    // Lake: five nights off sale.
    expect(
      (
        await villa.client.post(`/businesses/${villa.businessId}/room-blocks`, {
          roomId: lake.id,
          start: day(10),
          end: day(15),
          reason: 'MAINTENANCE',
          requestKey: randomUUID(),
        })
      ).status,
    ).toBe(201);
    // Hill: two nights with no room charge yet.
    const unpriced = await villa.book(hill.id, day(20), day(22), { source: 'AIRBNB' });
    await ctx.prisma.bill.updateMany({ where: { bookingId: unpriced.id }, data: { roomAmount: null } });
    // A cancelled stay holds nothing.
    const gone = await villa.book(hill.id, day(7), day(9));
    expect((await villa.client.post(`${villa.bookings}/${gone.id}/cancel`)).status).toBe(200);

    const response = await villa.report(month);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const report = response.body;
    const days = daysIn(month);

    expect(report).toMatchObject({
      month,
      from: day(1),
      days,
      phase: 'future',
      currency: 'LKR',
      timezone: 'Asia/Colombo',
      rate: 3_000_000,
      rooms: 3,
      occupancy: {
        roomNights: 3 * days,
        blockedNights: 5,
        sellableNights: 3 * days - 5,
        soldNights: 3 + 1 + 2,
      },
      revenue: {
        // LKR 30,000 + half of $100 at 300.
        room: 3_000_000 + 1_500_000,
        extras: 0,
        total: 4_500_000,
        collectedByVilla: 3_000_000,
        collectedByChannel: 1_500_000,
        unpriced: { stays: 1, nights: 2, needRate: 0 },
        adr: Math.round(4_500_000 / 4),
        revpar: Math.round(4_500_000 / (3 * days - 5)),
      },
      stays: { count: 3, arrivals: 2 },
    });
    expect(report.occupancy.rate).toBeCloseTo(6 / (3 * days - 5), 10);
    expect(report.sources.map((s: { source: string }) => s.source)).toEqual(['DIRECT', 'AIRBNB', 'BOOKING_COM']);
    expect(report.byRoom).toEqual([
      expect.objectContaining({ name: 'Garden', soldNights: 3, blockedNights: 0, revenue: 3_000_000 }),
      expect.objectContaining({ name: 'Lake', soldNights: 1, blockedNights: 5, revenue: 1_500_000 }),
      expect.objectContaining({ name: 'Hill', soldNights: 2, blockedNights: 0, revenue: 0 }),
    ]);
    expect(report.daily).toHaveLength(days);
    expect(report.daily[0]).toEqual({ date: day(1), sold: 1, blocked: 0 });
    expect(report.daily[9]).toEqual({ date: day(10), sold: 0, blocked: 1 });
    // The month before holds the channel stay's other night.
    expect(report.previous).toMatchObject({ month: before, soldNights: 1, roomRevenue: 1_500_000 });
    // Names no guest.
    expect(JSON.stringify(report)).not.toMatch(/Asha/);
  }, 120_000);

  it('counts this month’s extras, payments and cancellations on the day they happened', async () => {
    const villa = await makeVilla();
    const now = today();
    const booking = await villa.book(villa.rooms[0].id, now, monthFromNow(1) + '-02');
    await villa.charge(booking.id, '20000', 'LKR', 'VILLA');
    expect(
      (
        await villa.client.post(`${villa.bill(booking.id)}/lines`, {
          description: 'Airport pickup',
          unitPrice: '4500',
          quantity: 2,
          requestKey: randomUUID(),
        })
      ).status,
    ).toBe(201);
    for (const [amount, method] of [
      ['10000', 'CASH'],
      ['2500.50', 'CARD'],
    ]) {
      expect(
        (
          await villa.client.post(`${villa.bill(booking.id)}/payments`, {
            amount,
            method,
            requestKey: randomUUID(),
          })
        ).status,
      ).toBe(201);
    }
    const gone = await villa.book(villa.rooms[1].id, now, monthFromNow(1) + '-05');
    expect((await villa.client.post(`${villa.bookings}/${gone.id}/cancel`)).status).toBe(200);

    // No month: this one.
    const response = await villa.report();
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      month: now.slice(0, 7),
      phase: 'current',
      revenue: { extras: 900_000 },
      payments: { total: 1_250_050, byMethod: { CASH: 1_000_000, CARD: 250_050, BANK_TRANSFER: 0, OTHER: 0 } },
      stays: { count: 1, arrivals: 1, cancellations: 1 },
    });
    expect((await villa.report('')).body.month).toBe(now.slice(0, 7));

    // Next month: the stay's last night, none of the money.
    const next = (await villa.report(monthFromNow(1))).body;
    expect(next).toMatchObject({
      revenue: { extras: 0 },
      payments: { total: 0 },
      stays: { count: 1, arrivals: 0, cancellations: 0 },
      occupancy: { soldNights: 1 },
    });
  });

  it('is the Owner’s alone, for a villa, and wants a real month', async () => {
    const villa = await makeVilla();
    const reception = await join(villa, 'RECEPTION');
    const housekeeping = await join(villa, 'HOUSEKEEPING');
    const stranger = await createOwnerWithBusiness(ctx, { name: 'Other Villa', type: 'VILLA' });

    expect((await villa.report(undefined, reception.client)).status).toBe(403);
    expect((await villa.report(undefined, housekeeping.client)).status).toBe(403);
    expect((await villa.report(undefined, stranger.client)).status).toBe(403);

    for (const bad of ['2026-13', '2026-1', 'december', '1999-12']) {
      const refused = await villa.report(bad);
      expect(refused.status, bad).toBe(400);
      expect(refused.body.message).toMatch(/month like 2026-12/);
    }

    const restaurant = await createOwnerWithBusiness(ctx, { name: 'Kitchen', type: 'RESTAURANT' });
    const none = await restaurant.client.get(`/businesses/${restaurant.businessId}/reports`);
    expect(none.status).toBe(404);
    expect(none.body.message).toMatch(/Reports are for a villa/);

    // An empty villa's month is zeros, not an error.
    const empty = await villa.report(monthFromNow(-1));
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({
      phase: 'past',
      occupancy: { soldNights: 0, rate: 0 },
      revenue: { room: 0, total: 0, adr: null },
      sources: [],
    });
  });
});
