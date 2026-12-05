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
 * Changing a stay: its room, its dates, the name it is under.
 *
 * The rules are the ones a new booking keeps - no other stay, no room block,
 * half-open edges - plus what a stay's own history allows: a checked-in
 * guest keeps their arrival, a checked-out or final-billed stay is history,
 * a channel's stay is changed on the channel. Dates are far ahead unless a
 * test is about today.
 */
describe('changing a stay', () => {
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

  const bookingsOf = (businessId: string) =>
    `/businesses/${businessId}/bookings`;
  const stayOf = (businessId: string, id: string) =>
    `${bookingsOf(businessId)}/${id}`;

  async function makeVilla(roomNames = ['Room 01', 'Room 02']) {
    const owner = await createOwnerWithBusiness(ctx, {
      name: 'Change Villa',
      type: 'VILLA',
    });
    const rooms: { id: string; name: string }[] = [];
    for (const name of roomNames) {
      const created = await owner.client.post(
        `/businesses/${owner.businessId}/rooms`,
        { name },
      );
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    const today = (
      await owner.client.get(`${bookingsOf(owner.businessId)}/calendar`)
    ).body.today as string;
    const day = (n: number) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000)
        .toISOString()
        .slice(0, 10);
    return { ...owner, rooms, today, day };
  }

  async function book(
    client: Client,
    businessId: string,
    roomId: string,
    guestName: string,
    arrival: string,
    departure: string,
  ) {
    const created = await client.post(bookingsOf(businessId), {
      roomId,
      guestName,
      arrival,
      departure,
      requestKey: randomUUID(),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.booking as { id: string };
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

  // -------------------------------------------------------------------------

  it('moves a stay to another room and other dates, and says when nothing changed', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Asha',
      '2027-03-10',
      '2027-03-13',
    );

    const moved = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      roomId: two.id,
      arrival: '2027-03-11',
      departure: '2027-03-15',
      guestName: '  Asha Perera ',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ changed: true, billNeedsReview: false });
    expect(moved.body.booking).toMatchObject({
      id: stay.id,
      roomId: two.id,
      roomName: 'Room 02',
      arrival: '2027-03-11',
      departure: '2027-03-15',
      nights: 4,
      guestName: 'Asha Perera',
    });

    // The old nights are free again, the new ones held.
    expect(
      (
        await book(
          villa.client,
          villa.businessId,
          one.id,
          'Next',
          '2027-03-10',
          '2027-03-13',
        )
      ).id,
    ).toBeTruthy();
    const taken = await villa.client.post(bookingsOf(villa.businessId), {
      roomId: two.id,
      guestName: 'Late',
      arrival: '2027-03-14',
      departure: '2027-03-16',
      requestKey: randomUUID(),
    });
    expect(taken.status).toBe(409);

    // The same values again: nothing written, nothing refused.
    const again = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      roomId: two.id,
      arrival: '2027-03-11',
    });
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);

    // Only what was sent changes.
    const longer = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      departure: '2027-03-17',
    });
    expect(longer.body.booking).toMatchObject({
      roomId: two.id,
      arrival: '2027-03-11',
      departure: '2027-03-17',
    });

    const audit = await ctx.prisma.auditLog.findMany({
      where: { action: 'booking.changed' },
    });
    expect(audit).toHaveLength(2);
    expect(audit[0].metadata).toMatchObject({
      from: {
        roomId: one.id,
        arrival: '2027-03-10',
        departure: '2027-03-13',
        guestName: 'Asha',
      },
      to: {
        roomId: two.id,
        arrival: '2027-03-11',
        departure: '2027-03-15',
        guestName: 'Asha Perera',
      },
    });
  });

  it('will not move a stay onto another guest or a block, and lets it touch them', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Asha',
      '2027-04-01',
      '2027-04-03',
    );
    await book(
      villa.client,
      villa.businessId,
      one.id,
      'Emma Wilson',
      '2027-04-05',
      '2027-04-08',
    );
    const blocked = await villa.client.post(
      `/businesses/${villa.businessId}/room-blocks`,
      {
        roomId: two.id,
        start: '2027-04-10',
        end: '2027-04-12',
        reason: 'MAINTENANCE',
        requestKey: randomUUID(),
      },
    );
    expect(blocked.status).toBe(201);

    const overGuest = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      { departure: '2027-04-06' },
    );
    expect(overGuest.status).toBe(409);
    expect(overGuest.body.message).toBe(
      'Room 01 is booked for some of those nights: Emma Wilson, Mon 5 Apr 2027 to Thu 8 Apr 2027.',
    );

    // Up to Emma's arrival morning is fine: a turnover.
    const toTurnover = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      { departure: '2027-04-05' },
    );
    expect(toTurnover.status, JSON.stringify(toTurnover.body)).toBe(200);

    const ontoBlock = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      {
        roomId: two.id,
        arrival: '2027-04-09',
        departure: '2027-04-11',
      },
    );
    expect(ontoBlock.status).toBe(409);
    expect(ontoBlock.body.message).toMatch(
      /^Room 02 is blocked for maintenance from Sat 10 Apr 2027/,
    );

    const beforeBlock = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      {
        roomId: two.id,
        arrival: '2027-04-08',
        departure: '2027-04-10',
      },
    );
    expect(beforeBlock.status, JSON.stringify(beforeBlock.body)).toBe(200);
  });

  it('lets exactly one of two stays moved into the same nights through', async () => {
    const villa = await makeVilla(['Room 01', 'Room 02', 'Room 03']);
    const [one, two, three] = villa.rooms;

    for (let round = 0; round < 4; round += 1) {
      const nights = [`2027-05-${10 + round * 3}`, `2027-05-${12 + round * 3}`];
      const a = await book(
        villa.client,
        villa.businessId,
        one.id,
        `A${round}`,
        nights[0],
        nights[1],
      );
      const b = await book(
        villa.client,
        villa.businessId,
        two.id,
        `B${round}`,
        nights[0],
        nights[1],
      );

      const [first, second] = await Promise.all([
        villa.client.patch(stayOf(villa.businessId, a.id), {
          roomId: three.id,
        }),
        villa.client.patch(stayOf(villa.businessId, b.id), {
          roomId: three.id,
        }),
      ]);
      expect([first.status, second.status].sort(), `round ${round}`).toEqual([
        200, 409,
      ]);
    }
  });

  it('keeps a checked-in guest’s arrival, and lets them move room or change their departure', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Anna',
      villa.today,
      villa.day(3),
    );
    const checkIn = await villa.client.put(
      `${stayOf(villa.businessId, stay.id)}/check-in`,
      checkInForm,
    );
    expect(checkIn.status, JSON.stringify(checkIn.body)).toBeLessThan(300);

    const earlier = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      { arrival: villa.day(-1) },
    );
    expect(earlier.status).toBe(409);
    expect(earlier.body.message).toMatch(
      /^Anna Müller checked in on .+, so the arrival date cannot change\.$/,
    );

    const longer = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      roomId: two.id,
      departure: villa.day(5),
    });
    expect(longer.status, JSON.stringify(longer.body)).toBe(200);
    expect(longer.body.booking).toMatchObject({
      roomId: two.id,
      departure: villa.day(5),
      nights: 5,
    });

    // Leaving this morning is allowed; yesterday is not.
    expect(
      (
        await villa.client.patch(stayOf(villa.businessId, stay.id), {
          departure: villa.day(1),
        })
      ).status,
    ).toBe(200);
    const past = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      departure: villa.day(-1),
    });
    expect(past.status).toBe(400);
  });

  it('refuses to move a stay into the past, and a stay that has already ended', async () => {
    const villa = await makeVilla();
    const [one] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Ravi',
      villa.day(2),
      villa.day(4),
    );

    const intoPast = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      {
        arrival: villa.day(-1),
        departure: villa.day(1),
      },
    );
    expect(intoPast.status).toBe(400);
    expect(intoPast.body.message).toBe(
      'arrival: a stay cannot be moved to a day that has passed',
    );

    const backwards = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      { departure: villa.day(2) },
    );
    expect(backwards.status).toBe(400);
    expect(backwards.body.message).toMatch(
      /^departure: must be at least one night/,
    );

    // A stay that ended without a check-in, written straight to the table.
    const property = await ctx.prisma.property.findFirstOrThrow({
      where: { businessId: villa.businessId },
    });
    const ended = await ctx.prisma.booking.create({
      data: {
        propertyId: property.id,
        roomId: one.id,
        guestName: 'Gone',
        arrivalDate: new Date(`${villa.day(-5)}T00:00:00Z`),
        departureDate: new Date(`${villa.day(-3)}T00:00:00Z`),
        requestKey: randomUUID(),
      },
    });
    const moveEnded = await villa.client.patch(
      stayOf(villa.businessId, ended.id),
      { arrival: villa.day(6), departure: villa.day(7) },
    );
    expect(moveEnded.status).toBe(409);
    expect(moveEnded.body.message).toBe(
      'This stay has already ended, so it cannot be moved.',
    );
    // Its name can still be corrected.
    expect(
      (
        await villa.client.patch(stayOf(villa.businessId, ended.id), {
          guestName: 'Gone Away',
        })
      ).status,
    ).toBe(200);
  });

  it('leaves history and channel stays alone, each with a sentence', async () => {
    const villa = await makeVilla();
    const [one] = villa.rooms;
    const property = await ctx.prisma.property.findFirstOrThrow({
      where: { businessId: villa.businessId },
    });

    const cancelled = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Off',
      '2027-06-01',
      '2027-06-03',
    );
    await villa.client.post(`${stayOf(villa.businessId, cancelled.id)}/cancel`);
    const c = await villa.client.patch(stayOf(villa.businessId, cancelled.id), {
      departure: '2027-06-04',
    });
    expect(c.status).toBe(409);
    expect(c.body.message).toBe(
      'This booking has been cancelled, so it cannot be changed.',
    );

    const feed = await ctx.prisma.channelFeed.create({
      data: {
        roomId: one.id,
        channel: 'AIRBNB',
        url: 'https://example.com/a.ics',
      },
    });
    const imported = await ctx.prisma.booking.create({
      data: {
        propertyId: property.id,
        roomId: one.id,
        guestName: 'Airbnb guest',
        source: 'AIRBNB',
        arrivalDate: new Date('2027-06-10T00:00:00Z'),
        departureDate: new Date('2027-06-12T00:00:00Z'),
        requestKey: randomUUID(),
        channelFeedId: feed.id,
        externalUid: 'uid-1',
      },
    });
    const i = await villa.client.patch(stayOf(villa.businessId, imported.id), {
      departure: '2027-06-13',
    });
    expect(i.status).toBe(409);
    expect(i.body.message).toBe(
      'This stay came from the Airbnb calendar. Change it on Airbnb; the next sync moves it here.',
    );

    const billed = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Billed',
      '2027-06-20',
      '2027-06-22',
    );
    // A direct booking opens its bill as it is made; finalise that one.
    const final = {
      roomAmount: 5_400_000,
      status: 'FINAL' as const,
      invoiceNumber: 'INV-0007',
      finalizedAt: new Date(),
    };
    await ctx.prisma.bill.upsert({
      where: { bookingId: billed.id },
      create: { bookingId: billed.id, businessId: villa.businessId, ...final },
      update: final,
    });
    const f = await villa.client.patch(stayOf(villa.businessId, billed.id), {
      departure: '2027-06-23',
    });
    expect(f.status).toBe(409);
    expect(f.body.message).toBe(
      'The bill for this stay is final (invoice INV-0007). Reopen the bill before changing the stay.',
    );

    const out = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Out',
      villa.today,
      villa.day(1),
    );
    expect(
      (
        await villa.client.put(
          `${stayOf(villa.businessId, out.id)}/check-in`,
          checkInForm,
        )
      ).status,
    ).toBeLessThan(300);
    await ctx.prisma.guestCheckOut.create({ data: { bookingId: out.id } });
    const o = await villa.client.patch(stayOf(villa.businessId, out.id), {
      departure: villa.day(2),
    });
    expect(o.status).toBe(409);
    expect(o.body.message).toBe(
      'This guest has checked out, so the stay cannot be changed.',
    );
  });

  it('says when a room charge was entered for a different number of nights', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Kamal',
      '2027-07-01',
      '2027-07-04',
    );
    // A room charge typed by hand, on the bill the booking opened.
    await ctx.prisma.bill.upsert({
      where: { bookingId: stay.id },
      create: {
        bookingId: stay.id,
        businessId: villa.businessId,
        roomAmount: 5_400_000,
      },
      update: { roomAmount: 5_400_000, roomFromPrices: false },
    });

    const sameNights = await villa.client.patch(
      stayOf(villa.businessId, stay.id),
      {
        roomId: two.id,
        arrival: '2027-07-02',
        departure: '2027-07-05',
      },
    );
    expect(sameNights.body).toMatchObject({
      changed: true,
      billNeedsReview: false,
    });

    const fewer = await villa.client.patch(stayOf(villa.businessId, stay.id), {
      departure: '2027-07-03',
    });
    expect(fewer.body).toMatchObject({ changed: true, billNeedsReview: true });
  });

  it('checks what it is sent, field by field', async () => {
    const villa = await makeVilla();
    const stay = await book(
      villa.client,
      villa.businessId,
      villa.rooms[0].id,
      'Asha',
      '2027-08-01',
      '2027-08-03',
    );
    const path = stayOf(villa.businessId, stay.id);

    const cases: [unknown, RegExp][] = [
      [{}, /^body: send at least one of/],
      [{ arrival: '2027-02-30' }, /^arrival: /],
      [{ departure: 'soon' }, /^departure: /],
      [{ roomId: 'room-1' }, /^roomId: /],
      [{ guestName: '   ' }, /^guestName: /],
      [{ guestName: 'x'.repeat(81) }, /^guestName: must be at most 80/],
    ];
    for (const [body, message] of cases) {
      const response = await villa.client.patch(path, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.message, JSON.stringify(body)).toMatch(message);
    }

    const other = await createOwnerWithBusiness(ctx, {
      name: 'Other',
      type: 'VILLA',
    });
    const theirRoom = (
      await other.client.post(`/businesses/${other.businessId}/rooms`, {
        name: 'Theirs',
      })
    ).body.room;
    expect(
      (await villa.client.patch(path, { roomId: theirRoom.id })).status,
    ).toBe(404);
    expect(
      (
        await villa.client.patch(stayOf(villa.businessId, randomUUID()), {
          departure: '2027-08-04',
        })
      ).status,
    ).toBe(404);
    // Their workspace, through my session; my stay, through theirs.
    expect(
      (
        await villa.client.patch(stayOf(other.businessId, stay.id), {
          departure: '2027-08-04',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await other.client.patch(stayOf(other.businessId, stay.id), {
          departure: '2027-08-04',
        })
      ).status,
    ).toBe(404);
  });

  it('lets Reception change a stay, and nobody signed out', async () => {
    const villa = await makeVilla();
    const stay = await book(
      villa.client,
      villa.businessId,
      villa.rooms[0].id,
      'Asha',
      '2027-09-01',
      '2027-09-03',
    );
    const reception = await createVerifiedUser(ctx);
    const { token } = await inviteReception(
      ctx,
      villa.client,
      villa.businessId,
      reception.email,
    );
    expect(
      (await reception.client.post('/invitations/accept', { token })).status,
    ).toBe(200);

    const moved = await reception.client.patch(
      stayOf(villa.businessId, stay.id),
      { roomId: villa.rooms[1].id },
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    const anonymous = await createClient(ctx.baseUrl).patch(
      stayOf(villa.businessId, stay.id),
      { departure: '2027-09-04' },
    );
    expect(anonymous.status).toBe(401);
  });

  it('offers a stay’s own room when asked which rooms are free for its new dates', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const stay = await book(
      villa.client,
      villa.businessId,
      one.id,
      'Asha',
      '2027-10-01',
      '2027-10-04',
    );
    const query = '?arrival=2027-10-02&departure=2027-10-06';

    const plain = await villa.client.get(
      `${bookingsOf(villa.businessId)}/availability${query}`,
    );
    expect(plain.body.rooms.map((room: { id: string }) => room.id)).toEqual([
      two.id,
    ]);

    const excluding = await villa.client.get(
      `${bookingsOf(villa.businessId)}/availability${query}&excludeBooking=${stay.id}`,
    );
    expect(excluding.body.rooms.map((room: { id: string }) => room.id)).toEqual(
      [one.id, two.id],
    );

    const bad = await villa.client.get(
      `${bookingsOf(villa.businessId)}/availability${query}&excludeBooking=nope`,
    );
    expect(bad.status).toBe(400);
  });
});
