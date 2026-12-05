import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  inviteReception,
  resetDatabase,
  startTestApp,
  type TestApp,
} from './harness.js';

/**
 * Room prices: each room's usual nightly price, seasons that price some
 * nights differently, and the room charge a direct stay's bill gets from
 * them - kept when the prices change later, followed when the stay moves,
 * and left alone once someone types their own. Dates are far ahead.
 */
describe('room prices', () => {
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

  async function makeVilla(roomNames = ['Room 01', 'Room 02', 'Room 03']) {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Price Villa', type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const name of roomNames) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    const prices = `/businesses/${owner.businessId}/room-prices`;
    const bookings = `/businesses/${owner.businessId}/bookings`;
    const book = async (
      roomId: string,
      arrival: string,
      departure: string,
      extra: Record<string, unknown> = {},
    ) => {
      const created = await owner.client.post(bookings, {
        roomId,
        guestName: 'Asha',
        arrival,
        departure,
        requestKey: randomUUID(),
        ...extra,
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return created.body.booking as { id: string };
    };
    const billOf = async (bookingId: string) => {
      const read = await owner.client.get(`${bookings}/${bookingId}/bill`);
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      return read.body.bill;
    };
    return { ...owner, rooms, prices, bookings, book, billOf };
  }

  // -------------------------------------------------------------------------

  it('sets, reads and clears usual prices, all checked before any is saved', async () => {
    const villa = await makeVilla();
    const [one, two, three] = villa.rooms;

    const empty = await villa.client.get(villa.prices);
    expect(empty.status).toBe(200);
    expect(empty.body.prices).toMatchObject({
      currency: 'LKR',
      seasons: [],
      rooms: [
        { id: one.id, nightlyRate: null },
        { id: two.id, nightlyRate: null },
        { id: three.id, nightlyRate: null },
      ],
    });

    const saved = await villa.client.put(villa.prices, {
      currency: 'usd',
      rooms: [
        { roomId: one.id, nightlyRate: '120' },
        { roomId: two.id, nightlyRate: 95.5 },
      ],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.prices.currency).toBe('USD');
    expect(saved.body.prices.rooms.map((room: { nightlyRate: number | null }) => room.nightlyRate)).toEqual([
      12_000,
      9_550,
      null,
    ]);

    // One bad price: nothing saved, and the error names the room.
    const bad = await villa.client.put(villa.prices, {
      rooms: [
        { roomId: one.id, nightlyRate: '130' },
        { roomId: three.id, nightlyRate: '-5' },
      ],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toEqual({
      [`room:${three.id}`]: 'Enter a price for one night, like 25000 or 180.50.',
    });
    expect((await villa.client.get(villa.prices)).body.prices.rooms[0].nightlyRate).toBe(12_000);

    for (const nightlyRate of ['0', 'abc', '1.234']) {
      const refused = await villa.client.put(villa.prices, { rooms: [{ roomId: one.id, nightlyRate }] });
      expect(refused.status, nightlyRate).toBe(400);
    }
    expect((await villa.client.put(villa.prices, { currency: 'EUR', rooms: [] })).status).toBe(400);

    const cleared = await villa.client.put(villa.prices, { rooms: [{ roomId: two.id, nightlyRate: null }] });
    expect(cleared.body.prices.rooms[1].nightlyRate).toBeNull();

    // A room of another villa is not this villa's to price.
    const other = await makeVilla(['Elsewhere']);
    const foreign = await villa.client.put(villa.prices, {
      rooms: [{ roomId: other.rooms[0].id, nightlyRate: '10' }],
    });
    expect(foreign.status).toBe(404);

    const audit = await ctx.prisma.auditLog.findMany({ where: { action: 'room_prices.changed' } });
    expect(audit.length).toBe(2);
  });

  it('keeps seasons apart, half-open, and checks their shape', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const seasons = `${villa.prices}/seasons`;

    const high = await villa.client.post(seasons, {
      name: '  High season ',
      start: '2028-12-20',
      end: '2029-01-05',
      rates: [{ roomId: one.id, amount: '40000' }],
    });
    expect(high.status, JSON.stringify(high.body)).toBe(201);
    expect(high.body.season).toMatchObject({
      name: 'High season',
      start: '2028-12-20',
      end: '2029-01-05',
      nights: 16,
      rates: [{ roomId: one.id, amount: 4_000_000 }],
    });

    const overlapping = await villa.client.post(seasons, {
      name: 'Christmas',
      start: '2028-12-24',
      end: '2028-12-27',
      rates: [{ roomId: two.id, amount: '50000' }],
    });
    expect(overlapping.status).toBe(409);
    expect(overlapping.body.message).toMatch(/^Those dates overlap High season \(.+20.+ to .+4.+\)\./);

    // Ends where the other starts: the nights do not touch.
    const before = await villa.client.post(seasons, {
      name: 'Shoulder',
      start: '2028-12-01',
      end: '2028-12-20',
      rates: [{ roomId: two.id, amount: '30000' }],
    });
    expect(before.status, JSON.stringify(before.body)).toBe(201);

    const shapes: [Record<string, unknown>, RegExp][] = [
      [{ name: 'X', start: '2029-02-02', end: '2029-02-02', rates: [{ roomId: one.id, amount: '1' }] }, /^end:/],
      [{ name: 'X', start: '2029-01-01', end: '2030-01-03', rates: [{ roomId: one.id, amount: '1' }] }, /at most 366/],
      [{ name: 'X', start: '2029-02-01', end: '2029-02-03', rates: [] }, /^rates:/],
      [{ name: '', start: '2029-02-01', end: '2029-02-03', rates: [{ roomId: one.id, amount: '1' }] }, /^name:/],
      [{ name: 'X'.repeat(41), start: '2029-02-01', end: '2029-02-03', rates: [{ roomId: one.id, amount: '1' }] }, /^name:/],
      [{ name: 'X', start: '2029-02-01', end: '2029-02-03', rates: [{ roomId: one.id, amount: '0' }] }, /price for one night/],
    ];
    for (const [body, message] of shapes) {
      const refused = await villa.client.post(seasons, body);
      expect(refused.status, JSON.stringify(body)).toBe(400);
      expect(refused.body.message).toMatch(message);
    }

    // Changing a season may move it onto its own nights, not another's.
    const id = high.body.season.id as string;
    const moved = await villa.client.put(`${seasons}/${id}`, {
      name: 'Peak',
      start: '2028-12-22',
      end: '2029-01-10',
      rates: [
        { roomId: one.id, amount: '45000' },
        { roomId: two.id, amount: '41000' },
      ],
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.season).toMatchObject({ name: 'Peak', nights: 19, rates: [{ amount: 4_500_000 }, { amount: 4_100_000 }] });
    const intoShoulder = await villa.client.put(`${seasons}/${id}`, {
      name: 'Peak',
      start: '2028-12-15',
      end: '2029-01-10',
      rates: [{ roomId: one.id, amount: '45000' }],
    });
    expect(intoShoulder.status).toBe(409);
    expect(intoShoulder.body.message).toMatch(/overlap Shoulder/);

    const removed = await villa.client.del(`${seasons}/${id}`);
    expect(removed.status).toBe(200);
    expect(removed.body.prices.seasons.map((season: { name: string }) => season.name)).toEqual(['Shoulder']);
    expect((await villa.client.del(`${seasons}/${id}`)).status).toBe(404);

    const other = await makeVilla(['Elsewhere']);
    expect((await other.client.del(`${other.prices}/seasons/${before.body.season.id}`)).status).toBe(404);
  });

  it('quotes a stay night by night, and says when a night has no price', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    await villa.client.put(villa.prices, { rooms: [{ roomId: one.id, nightlyRate: '25000' }] });
    await villa.client.post(`${villa.prices}/seasons`, {
      name: 'High season',
      start: '2028-12-20',
      end: '2029-01-05',
      rates: [{ roomId: one.id, amount: '40000' }],
    });

    const quote = await villa.client.get(
      `${villa.prices}/quote?roomId=${one.id}&arrival=2028-12-18&departure=2028-12-22`,
    );
    expect(quote.status, JSON.stringify(quote.body)).toBe(200);
    expect(quote.body.quote).toMatchObject({
      currency: 'LKR',
      nights: 4,
      total: 2 * 2_500_000 + 2 * 4_000_000,
      missingNights: 0,
      runs: [
        { from: '2028-12-18', nights: 2, amount: 2_500_000, season: null },
        { from: '2028-12-20', nights: 2, amount: 4_000_000, season: { name: 'High season' } },
      ],
    });

    const unpriced = await villa.client.get(
      `${villa.prices}/quote?roomId=${two.id}&arrival=2028-12-18&departure=2028-12-22`,
    );
    expect(unpriced.body.quote).toMatchObject({ total: null, missingNights: 4 });

    const availability = await villa.client.get(
      `${villa.bookings}/availability?arrival=2028-12-19&departure=2028-12-21`,
    );
    expect(availability.status).toBe(200);
    const byId = Object.fromEntries(
      availability.body.rooms.map((room: { id: string; price: { total: number | null } }) => [room.id, room.price]),
    );
    expect(byId[one.id]).toMatchObject({ total: 2_500_000 + 4_000_000, currency: 'LKR' });
    expect(byId[two.id]).toMatchObject({ total: null, missingNights: 2 });

    expect(
      (await villa.client.get(`${villa.prices}/quote?roomId=${one.id}&arrival=2028-12-22&departure=2028-12-22`)).status,
    ).toBe(400);
  });

  it('prices a direct stay’s bill when it is booked, and keeps that price', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    await villa.client.put(villa.prices, { rooms: [{ roomId: one.id, nightlyRate: '25000' }] });

    const stay = await villa.book(one.id, '2028-03-01', '2028-03-04');
    const bill = await villa.billOf(stay.id);
    expect(bill.room).toMatchObject({ amount: 7_500_000, currency: 'LKR', fromPrices: true });
    expect(bill.room.quote).toMatchObject({ total: 7_500_000 });

    // The prices go up: the booked stay keeps what it was quoted, and the
    // bill shows what it would be now.
    await villa.client.put(villa.prices, { rooms: [{ roomId: one.id, nightlyRate: '30000' }] });
    const later = await villa.billOf(stay.id);
    expect(later.room).toMatchObject({ amount: 7_500_000, fromPrices: true });
    expect(later.room.quote.total).toBe(9_000_000);

    // A room with no price starts with no charge, as before.
    const unpriced = await villa.book(two.id, '2028-03-01', '2028-03-03');
    expect((await villa.billOf(unpriced.id)).room).toMatchObject({ amount: null, fromPrices: false });

    // A channel's stay is priced by the channel.
    const channel = await villa.book(one.id, '2028-04-01', '2028-04-03', {
      source: 'BOOKING_COM',
      channelReference: 'BC-1',
    });
    expect((await villa.billOf(channel.id)).room).toMatchObject({
      amount: null,
      currency: 'USD',
      fromPrices: false,
      quote: null,
    });

    // The guest's own bill shows the charge, not the desk's arithmetic.
    const shown = await createClient(ctx.baseUrl).get(`/public/bills/${bill.publicToken}`);
    expect(shown.status).toBe(200);
    expect(shown.body.bill.room.amount).toBe(7_500_000);
    expect(JSON.stringify(shown.body)).not.toMatch(/quote|fromPrices|runs/);
  });

  it('follows a moved stay with the prices, until someone types a charge', async () => {
    const villa = await makeVilla();
    const [one, two, three] = villa.rooms;
    await villa.client.put(villa.prices, {
      rooms: [
        { roomId: one.id, nightlyRate: '25000' },
        { roomId: two.id, nightlyRate: '32000' },
      ],
    });
    const stay = await villa.book(one.id, '2028-05-01', '2028-05-03');
    const path = `${villa.bookings}/${stay.id}`;

    const longer = await villa.client.patch(path, { departure: '2028-05-05' });
    expect(longer.status, JSON.stringify(longer.body)).toBe(200);
    expect(longer.body).toMatchObject({
      billNeedsReview: false,
      billRepriced: { amount: 10_000_000, currency: 'LKR', previous: { amount: 5_000_000, currency: 'LKR' } },
    });

    const otherRoom = await villa.client.patch(path, { roomId: two.id });
    expect(otherRoom.body.billRepriced).toMatchObject({ amount: 12_800_000 });

    // Same price, new dates: nothing to say.
    const shifted = await villa.client.patch(path, { arrival: '2028-05-02', departure: '2028-05-06' });
    expect(shifted.body).toMatchObject({ billRepriced: null, billNeedsReview: false });

    // A room with no price: the charge stays, and the desk is told to look.
    const unpriced = await villa.client.patch(path, { roomId: three.id, departure: '2028-05-07' });
    expect(unpriced.body).toMatchObject({ billRepriced: null, billNeedsReview: true });
    expect((await villa.billOf(stay.id)).room).toMatchObject({ amount: 12_800_000, fromPrices: true });

    // Typed by hand: the desk's own, never repriced.
    await villa.client.patch(path, { roomId: two.id, arrival: '2028-05-02', departure: '2028-05-06' });
    const typed = await villa.client.put(`${path}/bill/room`, { amount: '100000' });
    expect(typed.status, JSON.stringify(typed.body)).toBe(200);
    expect(typed.body.bill.room).toMatchObject({ amount: 10_000_000, fromPrices: false });
    const after = await villa.client.patch(path, { departure: '2028-05-08' });
    expect(after.body).toMatchObject({ billRepriced: null, billNeedsReview: true });
    expect((await villa.billOf(stay.id)).room.amount).toBe(10_000_000);

    // "Use the room prices" puts it back on them.
    const back = await villa.client.put(`${path}/bill/room`, { usePrices: true });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.bill.room).toMatchObject({ amount: 6 * 3_200_000, fromPrices: true });

    const both = await villa.client.put(`${path}/bill/room`, { usePrices: true, amount: '5' });
    expect(both.status).toBe(400);

    await villa.client.patch(path, { roomId: three.id });
    const none = await villa.client.put(`${path}/bill/room`, { usePrices: true });
    expect(none.status).toBe(409);
    expect(none.body.message).toBe(
      'This room has no price for 6 nights of the stay. Set it under Room prices, or type the room charge.',
    );
  });

  it('lets everyone read the prices and only the Owner change them', async () => {
    const villa = await makeVilla();
    const reception = await createVerifiedUser(ctx);
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, reception.email);
    expect((await reception.client.post('/invitations/accept', { token })).status).toBe(200);

    expect((await reception.client.get(villa.prices)).status).toBe(200);
    expect(
      (await reception.client.put(villa.prices, { rooms: [{ roomId: villa.rooms[0].id, nightlyRate: '1' }] })).status,
    ).toBe(403);
    expect(
      (
        await reception.client.post(`${villa.prices}/seasons`, {
          name: 'X',
          start: '2028-01-01',
          end: '2028-01-02',
          rates: [{ roomId: villa.rooms[0].id, amount: '1' }],
        })
      ).status,
    ).toBe(403);

    const anonymous = createClient(ctx.baseUrl);
    expect((await anonymous.get(villa.prices)).status).toBe(401);

    const restaurant = await createOwnerWithBusiness(ctx, { name: 'Cafe', type: 'RESTAURANT' });
    expect((await restaurant.client.get(`/businesses/${restaurant.businessId}/room-prices`)).status).toBe(404);
  });
});
