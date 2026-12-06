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
 * The cancelled stays list (Owner and Reception) and the activity log
 * (Owner): both read what is already recorded - cancelled bookings kept as
 * records, and the audit trail every change writes in its own transaction.
 */
describe('cancelled stays and the activity log', () => {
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

  async function makeVilla(name = 'Record Villa') {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const roomName of ['Garden', 'Ocean']) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name: roomName });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    const bookings = `/businesses/${owner.businessId}/bookings`;
    const book = async (roomId: string, guestName: string, arrival: number, departure: number, extra = {}) => {
      const created = await owner.client.post(bookings, {
        roomId,
        guestName,
        arrival: day(arrival),
        departure: day(departure),
        requestKey: randomUUID(),
        ...extra,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return created.body.booking as { id: string };
    };
    const cancel = async (bookingId: string, client: Client = owner.client) => {
      const cancelled = await client.post(`${bookings}/${bookingId}/cancel`);
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    };
    const cancelledList = (query = '', client: Client = owner.client) =>
      client.get(`${bookings}/cancelled${query}`);
    const activity = (query = '', client: Client = owner.client) =>
      client.get(`/businesses/${owner.businessId}/activity${query}`);
    return { ...owner, rooms, bookings, book, cancel, cancelledList, activity };
  }

  async function join(villa: { client: Client; businessId: string }, role: 'RECEPTION' | 'HOUSEKEEPING', name: string) {
    const member = await createVerifiedUser(ctx, { name });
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

  it('lists cancelled stays, latest first, with who cancelled and what was paid', async () => {
    const villa = await makeVilla();
    const [garden, ocean] = villa.rooms;
    const reception = await join(villa, 'RECEPTION', 'Nimal Desk');

    const kept = await villa.book(garden.id, 'Kept Guest', 1, 3);
    const first = await villa.book(garden.id, 'Asha Perera', 5, 8, { guestPhone: '+94771234567' });
    // Asha paid a deposit before cancelling.
    expect(
      (
        await villa.client.post(`${villa.bookings}/${first.id}/bill/payments`, {
          amount: '5000',
          method: 'BANK_TRANSFER',
          requestKey: randomUUID(),
        })
      ).status,
    ).toBe(201);
    await villa.cancel(first.id);
    const second = await villa.book(ocean.id, 'Ben Walker', 2, 4, {
      source: 'BOOKING_COM',
      channelReference: '4123.456.789',
    });
    await villa.cancel(second.id, reception.client);

    // Reception reads it too.
    const listed = await villa.cancelledList('', reception.client);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(listed.body.total).toBe(2);
    expect(listed.body.nextCursor).toBeNull();
    expect(listed.body.bookings.map((b: { guestName: string }) => b.guestName)).toEqual(['Ben Walker', 'Asha Perera']);
    expect(listed.body.bookings[0]).toMatchObject({
      id: second.id,
      room: { id: ocean.id, name: 'Ocean' },
      arrival: day(2),
      departure: day(4),
      nights: 2,
      source: 'BOOKING_COM',
      channelReference: '4123.456.789',
      cancelledBy: { name: 'Nimal Desk' },
      withdrawnByChannel: false,
      bookedBy: { name: 'Test Person' },
      paid: 0,
      invoiceNumber: null,
    });
    expect(listed.body.bookings[1]).toMatchObject({ guestName: 'Asha Perera', paid: 500_000, cancelledBy: { name: 'Test Person' } });
    expect(Date.parse(listed.body.bookings[0].cancelledAt)).toBeGreaterThanOrEqual(
      Date.parse(listed.body.bookings[1].cancelledAt),
    );
    // No phone number on the list, and the kept stay is not on it.
    expect(JSON.stringify(listed.body)).not.toMatch(/94771234567|Kept Guest/);
    expect(kept.id).toBeTruthy();

    // A channel's withdrawal reads as such.
    await ctx.prisma.booking.update({
      where: { id: second.id },
      data: { externalUid: 'uid-1@booking.com', cancelledByUserId: null },
    });
    expect((await villa.cancelledList()).body.bookings[0]).toMatchObject({ withdrawnByChannel: true, cancelledBy: null });

    // Search: a name, part of a name, a confirmation number, nothing.
    expect((await villa.cancelledList('?q=asha')).body.bookings.map((b: { id: string }) => b.id)).toEqual([first.id]);
    expect((await villa.cancelledList('?q=456.7')).body.bookings.map((b: { id: string }) => b.id)).toEqual([second.id]);
    const none = await villa.cancelledList('?q=nobody');
    expect(none.body).toMatchObject({ total: 0, bookings: [], nextCursor: null });

    // A page at a time.
    const one = await villa.cancelledList('?limit=1');
    expect(one.body.bookings).toHaveLength(1);
    expect(one.body.total).toBe(2);
    expect(one.body.nextCursor).toEqual(expect.any(String));
    const two = await villa.cancelledList(`?limit=1&cursor=${one.body.nextCursor}`);
    expect(two.body.bookings.map((b: { id: string }) => b.id)).toEqual([first.id]);
    expect(two.body.nextCursor).toBeNull();
  });

  it('refuses a bad page, Housekeeping, another business and a restaurant', async () => {
    const villa = await makeVilla();
    const housekeeping = await join(villa, 'HOUSEKEEPING', 'Kumari Clean');
    const other = await makeVilla('Other Villa');

    expect((await villa.cancelledList('?cursor=nonsense')).status).toBe(400);
    expect((await villa.cancelledList('?limit=500')).status).toBe(400);
    expect((await villa.cancelledList(`?q=${'x'.repeat(101)}`)).status).toBe(400);
    expect((await villa.cancelledList('', housekeeping.client)).status).toBe(403);
    expect((await villa.cancelledList('', other.client)).status).toBe(403);

    const restaurant = await createOwnerWithBusiness(ctx, { name: 'Kitchen', type: 'RESTAURANT' });
    expect((await restaurant.client.get(`/businesses/${restaurant.businessId}/bookings/cancelled`)).status).toBe(404);
  });

  it('logs who did what, newest first, in words the screen can say', async () => {
    const villa = await makeVilla();
    const [garden, ocean] = villa.rooms;
    const reception = await join(villa, 'RECEPTION', 'Nimal Desk');

    const stay = await villa.book(garden.id, 'Asha Perera', 3, 5);
    const moved = await villa.client.patch(`${villa.bookings}/${stay.id}`, { roomId: ocean.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(
      (
        await reception.client.post(`${villa.bookings}/${stay.id}/bill/payments`, {
          amount: '2500.50',
          method: 'CASH',
          requestKey: randomUUID(),
        })
      ).status,
    ).toBe(201);
    await villa.cancel(stay.id, reception.client);

    const response = await villa.activity();
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const { entries, people, timezone, nextCursor } = response.body;
    expect(timezone).toBe('Asia/Colombo');
    expect(nextCursor).toBeNull();
    expect(people.map((p: { name: string }) => p.name)).toEqual(['Test Person', 'Nimal Desk']);
    expect(entries.slice(0, 4).map((e: { action: string }) => e.action)).toEqual([
      'booking.cancelled',
      'bill.payment_recorded',
      'booking.changed',
      'booking.created',
    ]);
    const [cancelled, payment, change, created] = entries;
    expect(cancelled).toMatchObject({
      actor: { name: 'Nimal Desk' },
      automatic: false,
      booking: { id: stay.id, guestName: 'Asha Perera', status: 'CANCELLED' },
      room: { name: 'Ocean' },
      details: { arrival: day(3), departure: day(5) },
    });
    expect(payment).toMatchObject({ actor: { name: 'Nimal Desk' }, details: { amount: 250_050, method: 'CASH' } });
    expect(change).toMatchObject({ actor: { name: 'Test Person' }, details: { fromRoom: 'Garden', toRoom: 'Ocean' } });
    expect(created.details).toEqual({ arrival: day(3), departure: day(5), source: 'DIRECT' });
    // The team and the rooms are in it too.
    const actions = entries.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['member.joined', 'member.invited', 'room.created', 'business.created']));
    const invite = entries.find((e: { action: string }) => e.action === 'member.invited');
    expect(invite).toMatchObject({ target: { email: expect.stringContaining('@') }, details: { role: 'RECEPTION' } });
    // Never the raw metadata.
    expect(JSON.stringify(entries)).not.toMatch(/requestKey|invitationId|propertyId/);

    // Filters: a kind, a person, both.
    const money = await villa.activity('?kind=money');
    expect(money.body.entries.map((e: { action: string }) => e.action)).toEqual(['bill.payment_recorded']);
    const byNimal = await villa.activity(`?person=${people[1].id}`);
    expect(byNimal.body.entries.map((e: { action: string }) => e.action)).toEqual([
      'booking.cancelled',
      'bill.payment_recorded',
      'member.joined',
    ]);
    const bookingsByOwner = await villa.activity(`?kind=bookings&person=${people[0].id}`);
    expect(bookingsByOwner.body.entries.map((e: { action: string }) => e.action)).toEqual([
      'booking.changed',
      'booking.created',
    ]);

    // A page at a time, with nothing repeated or skipped.
    const all = entries.map((e: { id: string }) => e.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const pageResponse = await villa.activity(`?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      expect(pageResponse.status).toBe(200);
      seen.push(...pageResponse.body.entries.map((e: { id: string }) => e.id));
      cursor = pageResponse.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
  });

  it('is the Owner’s alone, and holds only this business', async () => {
    const villa = await makeVilla();
    const reception = await join(villa, 'RECEPTION', 'Nimal Desk');
    const other = await makeVilla('Other Villa');
    await other.book(other.rooms[0].id, 'Other Guest', 2, 3);

    expect((await villa.activity('', reception.client)).status).toBe(403);
    expect((await villa.activity('', other.client)).status).toBe(403);
    expect(JSON.stringify((await villa.activity()).body)).not.toMatch(/Other Guest|Other Villa/);

    expect((await villa.activity('?kind=everything')).status).toBe(400);
    expect((await villa.activity('?person=not-an-id')).status).toBe(400);
    expect((await villa.activity('?cursor=abc')).status).toBe(400);
    expect((await villa.activity('?limit=0')).status).toBe(400);
  });
});
