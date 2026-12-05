import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  inviteReception,
  resetDatabase,
  startTestApp,
  type Client,
  type TestApp,
} from './harness.js';

/**
 * The room timeline: every room, and the stays that hold a night in a
 * stretch of days.
 *
 * The edges are what matter here. The stretch is half-open, so a guest who
 * leaves on the first day shown is not drawn and one who arrives on the
 * last day is. Dates are fixed and far ahead, so the result does not depend
 * on the day the tests run.
 */
describe('booking calendar', () => {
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

  const bookings = (businessId: string) => `/businesses/${businessId}/bookings`;
  const calendar = (businessId: string, query = '') =>
    `${bookings(businessId)}/calendar${query}`;

  async function addRoom(owner: Client, businessId: string, name: string) {
    const created = await owner.post(`/businesses/${businessId}/rooms`, { name });
    if (created.status !== 201) {
      throw new Error(`add room failed: ${created.status} ${JSON.stringify(created.body)}`);
    }
    return created.body.room as { id: string; name: string };
  }

  async function makeVilla(name: string, roomNames: string[]) {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const rooms = [];
    for (const roomName of roomNames) {
      rooms.push(await addRoom(owner.client, owner.businessId, roomName));
    }
    return { ...owner, rooms };
  }

  async function book(
    client: Client,
    businessId: string,
    roomId: string,
    guestName: string,
    arrival: string,
    departure: string,
  ) {
    const created = await client.post(bookings(businessId), {
      roomId,
      guestName,
      arrival,
      departure,
      requestKey: randomUUID(),
    });
    if (created.status !== 201) {
      throw new Error(`booking failed: ${created.status} ${JSON.stringify(created.body)}`);
    }
    return created.body.booking as { id: string };
  }

  const names = (body: { bookings: { guestName: string }[] }) =>
    body.bookings.map((booking) => booking.guestName).sort();

  // -------------------------------------------------------------------------

  it('lists every room, booked or not, in the rooms screen order', async () => {
    const villa = await makeVilla('Calendar Villa', ['Garden', 'Deluxe', 'Family']);

    const response = await villa.client.get(calendar(villa.businessId, '?from=2027-03-01'));

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual([
      'Garden',
      'Deluxe',
      'Family',
    ]);
    expect(response.body.bookings).toEqual([]);
    expect(response.body.from).toBe('2027-03-01');
    expect(response.body.to).toBe('2027-03-15');
    expect(response.body.days).toBe(14);
    expect(response.body.timezone).toBe('Asia/Colombo');
    expect(response.body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('starts on the property’s today when no day is asked for', async () => {
    const villa = await makeVilla('Today Villa', ['Room 01']);

    const response = await villa.client.get(calendar(villa.businessId));

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.from).toBe(response.body.today);
    expect(response.body.days).toBe(14);
  });

  it('draws the stays that hold a night in the stretch, and no others', async () => {
    const villa = await makeVilla('Edge Villa', ['Room 01', 'Room 02', 'Room 03']);
    const [one, two, three] = villa.rooms;
    const go = (room: string, guest: string, arrival: string, departure: string) =>
      book(villa.client, villa.businessId, room, guest, arrival, departure);

    // The stretch is the 7 nights from 10 March: [10 Mar, 17 Mar).
    await go(one.id, 'Left on the first day', '2027-03-07', '2027-03-10');
    await go(three.id, 'Over the first day', '2027-03-08', '2027-03-11');
    await go(one.id, 'Inside', '2027-03-12', '2027-03-14');
    await go(one.id, 'Arrives on the last day', '2027-03-16', '2027-03-18');
    await go(two.id, 'Arrives the day after', '2027-03-17', '2027-03-19');
    await go(two.id, 'Across the whole stretch', '2027-03-01', '2027-03-17');

    const response = await villa.client.get(
      calendar(villa.businessId, '?from=2027-03-10&days=7'),
    );

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.to).toBe('2027-03-17');
    expect(names(response.body)).toEqual([
      'Across the whole stretch',
      'Arrives on the last day',
      'Inside',
      'Over the first day',
    ]);

    // Each stay carries the room it is drawn in and its own dates, unclipped.
    const across = response.body.bookings.find(
      (booking: { guestName: string }) => booking.guestName === 'Across the whole stretch',
    );
    expect(across).toMatchObject({
      roomId: two.id,
      roomName: 'Room 02',
      arrival: '2027-03-01',
      departure: '2027-03-17',
      nights: 16,
      status: 'CONFIRMED',
      checkedInAt: null,
      checkedOutAt: null,
    });
  });

  it('leaves a cancelled stay off: it holds no nights', async () => {
    const villa = await makeVilla('Cancel Villa', ['Room 01']);
    const kept = await book(
      villa.client,
      villa.businessId,
      villa.rooms[0].id,
      'Kept',
      '2027-04-01',
      '2027-04-03',
    );
    const gone = await book(
      villa.client,
      villa.businessId,
      villa.rooms[0].id,
      'Cancelled',
      '2027-04-05',
      '2027-04-07',
    );
    const cancelled = await villa.client.post(`${bookings(villa.businessId)}/${gone.id}/cancel`);
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    const response = await villa.client.get(calendar(villa.businessId, '?from=2027-04-01'));

    expect(response.status).toBe(200);
    expect(response.body.bookings.map((booking: { id: string }) => booking.id)).toEqual([
      kept.id,
    ]);
  });

  it('keeps one villa’s rooms and stays out of another’s calendar', async () => {
    const mine = await makeVilla('Mine', ['My Room']);
    const theirs = await makeVilla('Theirs', ['Their Room']);
    await book(
      theirs.client,
      theirs.businessId,
      theirs.rooms[0].id,
      'Their Guest',
      '2027-05-01',
      '2027-05-03',
    );

    const response = await mine.client.get(calendar(mine.businessId, '?from=2027-05-01'));

    expect(response.status).toBe(200);
    expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual(['My Room']);
    expect(response.body.bookings).toEqual([]);

    // Their calendar, asked for directly: refused by the policy.
    const direct = await mine.client.get(calendar(theirs.businessId, '?from=2027-05-01'));
    expect(direct.status).toBe(403);
  });

  it('reads two months at most, and says so for anything else', async () => {
    const villa = await makeVilla('Range Villa', ['Room 01']);

    const longest = await villa.client.get(
      calendar(villa.businessId, '?from=2027-01-01&days=62'),
    );
    expect(longest.status, JSON.stringify(longest.body)).toBe(200);
    expect(longest.body.to).toBe('2027-03-04');

    for (const days of ['0', '63', '365', '-3', '7.5', 'abc', '1e1']) {
      const response = await villa.client.get(
        calendar(villa.businessId, `?from=2027-01-01&days=${days}`),
      );
      expect(response.status, `days=${days}`).toBe(400);
      expect(response.body.message).toBe('days: must be a whole number from 1 to 62');
    }

    const twice = await villa.client.get(calendar(villa.businessId, '?days=7&days=30'));
    expect(twice.status).toBe(400);
  });

  it('refuses a day that is not a date rather than showing another', async () => {
    const villa = await makeVilla('Date Villa', ['Room 01']);

    for (const from of ['2027-02-30', '01-03-2027', 'tomorrow']) {
      const response = await villa.client.get(calendar(villa.businessId, `?from=${from}`));
      expect(response.status, `from=${from}`).toBe(400);
      expect(response.body.message).toMatch(/^from: /);
    }
  });

  it('crosses a month and a year end', async () => {
    const villa = await makeVilla('Year Villa', ['Room 01']);
    await book(
      villa.client,
      villa.businessId,
      villa.rooms[0].id,
      'New Year',
      '2027-12-30',
      '2028-01-02',
    );

    const response = await villa.client.get(
      calendar(villa.businessId, '?from=2027-12-25&days=14'),
    );

    expect(response.status).toBe(200);
    expect(response.body.to).toBe('2028-01-08');
    expect(names(response.body)).toEqual(['New Year']);
  });

  it('lets Reception read it, and nobody signed out', async () => {
    const villa = await makeVilla('Desk Villa', ['Room 01']);
    const reception = await createVerifiedUser(ctx);
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, reception.email);
    const accepted = await reception.client.post('/invitations/accept', { token });
    expect(accepted.status).toBe(200);

    const read = await reception.client.get(calendar(villa.businessId, '?from=2027-06-01'));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.rooms).toHaveLength(1);

    const anonymous = await createClient(ctx.baseUrl).get(calendar(villa.businessId));
    expect(anonymous.status).toBe(401);
  });

  it('has no calendar in a restaurant workspace', async () => {
    const restaurant = await createOwnerWithBusiness(ctx, {
      name: 'Kitchen',
      type: 'RESTAURANT',
    });

    const response = await restaurant.client.get(calendar(restaurant.businessId));
    expect(response.status).toBe(404);
  });
});
