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
 * Manual booking creation, availability and the upcoming list.
 *
 * Everything is asserted through the HTTP API, over real sessions and real
 * policies, and every case builds its own businesses, people and rooms from a
 * truncated database - so nothing here touches the rooms of a live villa.
 *
 * Dates are deliberately fixed and far in the future rather than computed
 * from today: a stay that straddles the end of a month, or a test run at
 * 23:50 in Colombo, must not change what these assert.
 */
describe('bookings', () => {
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

  const availability = (businessId: string, arrival: string, departure: string) =>
    `${bookings(businessId)}/availability?arrival=${arrival}&departure=${departure}`;

  /** The nights of 1 and 2 March, with the room free again on the 3rd. */
  const MAR_1 = '2027-03-01';
  const MAR_2 = '2027-03-02';
  const MAR_3 = '2027-03-03';
  const MAR_5 = '2027-03-05';

  /** Adds a room through the API the owner's own screen uses. */
  async function addRoom(owner: Client, businessId: string, name: string) {
    const created = await owner.post(`/businesses/${businessId}/rooms`, { name });
    if (created.status !== 201) {
      throw new Error(`add room failed: ${created.status} ${JSON.stringify(created.body)}`);
    }
    return created.body.room as { id: string; name: string };
  }

  /** A villa with an owner and the rooms named, in order. */
  async function makeVilla(name: string, roomNames: string[]) {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const rooms = [];
    for (const roomName of roomNames) {
      rooms.push(await addRoom(owner.client, owner.businessId, roomName));
    }
    return { ...owner, rooms };
  }

  /**
   * One booking request body. The request key is this submission's own id, so
   * every call made with the same body is the same submission.
   */
  function submission(
    roomId: string,
    guestName: string,
    arrival: string,
    departure: string,
    requestKey = randomUUID(),
  ) {
    return { roomId, guestName, arrival, departure, requestKey };
  }

  // -------------------------------------------------------------------------

  describe('an ordinary booking', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Booking Villa', ['Room 01', 'Room 02']);
    });

    it('offers every room of the villa before anything is booked', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_1, MAR_3),
      );

      expect(response.status).toBe(200);
      expect(response.body.nights).toBe(2);
      expect(response.body.arrival).toBe(MAR_1);
      expect(response.body.departure).toBe(MAR_3);
      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual([
        'Room 01',
        'Room 02',
      ]);
    });

    it('saves the stay and answers with it', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3),
      );

      expect(response.status).toBe(201);
      expect(response.body.duplicate).toBe(false);
      expect(response.body.booking).toMatchObject({
        roomId: villa.rooms[0].id,
        roomName: 'Room 01',
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_3,
        nights: 2,
      });
    });

    /** The refresh: a second, independent request after the write. */
    it('shows the reservation in the upcoming list, and still does after a refresh', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3),
      );

      const refreshed = await villa.client.get(bookings(villa.businessId));

      expect(refreshed.status).toBe(200);
      expect(refreshed.body.bookings).toHaveLength(1);
      expect(refreshed.body.bookings[0]).toMatchObject({
        guestName: 'Nimali Perera',
        roomName: 'Room 01',
        arrival: MAR_1,
        departure: MAR_3,
      });
    });

    it('orders the upcoming list by arrival date, whatever order they were entered in', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Later Guest', MAR_3, MAR_5),
      );
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[1].id, 'Earlier Guest', MAR_1, MAR_2),
      );

      const listed = await villa.client.get(bookings(villa.businessId));

      expect(
        listed.body.bookings.map((booking: { guestName: string }) => booking.guestName),
      ).toEqual(['Earlier Guest', 'Later Guest']);
    });

    /**
     * The dates are the property's own calendar dates, and must survive the
     * round trip unshifted. A stored instant would move them by the offset
     * between the server and Colombo, which is where "arrived a day early"
     * bugs come from.
     */
    it('stores the calendar dates exactly as they were given', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3),
      );

      const [stored] = await ctx.prisma.$queryRawUnsafe<
        { arrival: string; departure: string }[]
      >(
        `SELECT to_char("arrival_date", 'YYYY-MM-DD') AS arrival,
                to_char("departure_date", 'YYYY-MM-DD') AS departure
         FROM "booking"`,
      );

      expect(stored).toEqual({ arrival: MAR_1, departure: MAR_3 });
    });

    it('reports the property time zone and its own idea of today', async () => {
      const response = await villa.client.get(bookings(villa.businessId));

      const colomboToday = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Colombo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      expect(response.body.timezone).toBe('Asia/Colombo');
      expect(response.body.today).toBe(colomboToday);
    });

    it('leaves a finished stay off the upcoming list', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Last Season', '2020-01-01', '2020-01-03'),
      );

      const listed = await villa.client.get(bookings(villa.businessId));

      expect(listed.status).toBe(200);
      expect(listed.body.bookings).toEqual([]);
      // Not hidden by deletion: the booking is still there.
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('records who took the booking', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3),
      );

      const booking = await ctx.prisma.booking.findFirstOrThrow();
      expect(booking.createdByUserId).toBe(villa.userId);
    });
  });

  // -------------------------------------------------------------------------

  describe('overlapping dates', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Overlap Villa', ['Room 01', 'Room 02']);

      const taken = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'First Guest', MAR_1, MAR_3),
      );
      expect(taken.status).toBe(201);
    });

    it('stops offering the room for dates that overlap the stay', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_2, MAR_5),
      );

      expect(response.status).toBe(200);
      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual([
        'Room 02',
      ]);
    });

    it('refuses a booking that overlaps, and writes nothing', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Second Guest', MAR_2, MAR_5),
      );

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/already been booked|just been booked/i);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    /** A stay that swallows the first one whole is still an overlap. */
    it('refuses a booking that contains the existing stay', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Second Guest', '2027-02-25', MAR_5),
      );

      expect(response.status).toBe(409);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('offers nothing, and says so with the dates, when the whole villa is full', async () => {
      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[1].id, 'Other Guest', MAR_1, MAR_3),
      );

      const response = await villa.client.get(
        availability(villa.businessId, MAR_1, MAR_3),
      );

      // A real answer, not a failure: 200, the dates that were asked about,
      // and an empty list.
      expect(response.status).toBe(200);
      expect(response.body.arrival).toBe(MAR_1);
      expect(response.body.departure).toBe(MAR_3);
      expect(response.body.rooms).toEqual([]);
    });

    it('still offers the room for a stay that does not overlap', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_5, '2027-03-07'),
      );

      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual([
        'Room 01',
        'Room 02',
      ]);
    });
  });

  // -------------------------------------------------------------------------

  /**
   * A booking from 1 to 3 March occupies the nights of the 1st and the 2nd.
   * The next guest may arrive on the 3rd.
   */
  describe('same-day turnover', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Turnover Villa', ['Room 01']);

      await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Leaving Guest', MAR_1, MAR_3),
      );
    });

    it('offers the room on the departure day', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_3, MAR_5),
      );

      expect(response.body.rooms.map((room: { name: string }) => room.name)).toEqual([
        'Room 01',
      ]);
    });

    it('accepts the arriving guest on the departure day', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Arriving Guest', MAR_3, MAR_5),
      );

      expect(response.status).toBe(201);
      expect(await ctx.prisma.booking.count()).toBe(2);
    });

    /** The night before is still the first guest's. */
    it('refuses an arrival on the last night of the stay', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Too Early', MAR_2, MAR_5),
      );

      expect(response.status).toBe(409);
    });
  });

  // -------------------------------------------------------------------------

  describe('two staff confirming the same room at the same time', () => {
    it('lets exactly one of two concurrent requests win', async () => {
      const villa = await makeVilla('Race Villa', ['Room 01']);

      const reception = await createVerifiedUser(ctx, {
        email: uniqueEmail('reception'),
      });
      const { token } = await inviteReception(
        ctx,
        villa.client,
        villa.businessId,
        reception.email,
      );
      const accepted = await reception.client.post('/invitations/accept', { token });
      expect(accepted.status).toBe(200);

      // Two different people, two different submissions, one room.
      const [first, second] = await Promise.all([
        villa.client.post(
          bookings(villa.businessId),
          submission(villa.rooms[0].id, 'Owner’s Guest', MAR_1, MAR_3),
        ),
        reception.client.post(
          bookings(villa.businessId),
          submission(villa.rooms[0].id, 'Reception’s Guest', MAR_1, MAR_3),
        ),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(await ctx.prisma.booking.count()).toBe(1);

      // The one that lost gets a sentence about the room, and the guest name
      // it sent was not written.
      const loser = first.status === 409 ? first : second;
      expect(loser.body.message).toMatch(/booked/i);
    });

    it('lets exactly one of three concurrent requests win', async () => {
      const villa = await makeVilla('Race Villa 3', ['Room 01']);

      const results = await Promise.all([
        villa.client.post(
          bookings(villa.businessId),
          submission(villa.rooms[0].id, 'Guest A', MAR_1, MAR_3),
        ),
        villa.client.post(
          bookings(villa.businessId),
          submission(villa.rooms[0].id, 'Guest B', MAR_2, MAR_5),
        ),
        villa.client.post(
          bookings(villa.businessId),
          submission(villa.rooms[0].id, 'Guest C', MAR_1, MAR_5),
        ),
      ]);

      expect(results.filter((result) => result.status === 201)).toHaveLength(1);
      expect(results.filter((result) => result.status === 409)).toHaveLength(2);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });
  });

  // -------------------------------------------------------------------------

  describe('a retry after a lost response', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;
    let body: ReturnType<typeof submission>;

    beforeEach(async () => {
      villa = await makeVilla('Retry Villa', ['Room 01']);
      body = submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3);
    });

    it('returns the original booking instead of making a second one', async () => {
      const first = await villa.client.post(bookings(villa.businessId), body);
      expect(first.status).toBe(201);
      expect(first.body.duplicate).toBe(false);

      // The same submission, sent again because the first answer never
      // arrived at the browser.
      const retry = await villa.client.post(bookings(villa.businessId), body);

      expect(retry.status).toBe(201);
      expect(retry.body.duplicate).toBe(true);
      expect(retry.body.booking.id).toBe(first.body.booking.id);
      expect(retry.body.booking).toMatchObject({
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_3,
      });

      expect(await ctx.prisma.booking.count()).toBe(1);
      const listed = await villa.client.get(bookings(villa.businessId));
      expect(listed.body.bookings).toHaveLength(1);
    });

    /** A double press: the same submission twice, both still in flight. */
    it('writes one booking when the same submission arrives twice at once', async () => {
      const [first, second] = await Promise.all([
        villa.client.post(bookings(villa.businessId), body),
        villa.client.post(bookings(villa.businessId), body),
      ]);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(first.body.booking.id).toBe(second.body.booking.id);
      expect([first.body.duplicate, second.body.duplicate].sort()).toEqual([false, true]);

      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    /** A fresh key is a different submission, and asks for a second booking. */
    it('treats a new request key for the same room as a clash, not a retry', async () => {
      await villa.client.post(bookings(villa.businessId), body);

      const again = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Nimali Perera', MAR_1, MAR_3),
      );

      expect(again.status).toBe(409);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });
  });

  // -------------------------------------------------------------------------

  describe('reception', () => {
    it('may read the bookings and take one', async () => {
      const villa = await makeVilla('Reception Villa', ['Room 01']);

      const reception = await createVerifiedUser(ctx, {
        email: uniqueEmail('reception'),
      });
      const { token } = await inviteReception(
        ctx,
        villa.client,
        villa.businessId,
        reception.email,
      );
      await reception.client.post('/invitations/accept', { token });

      const offered = await reception.client.get(
        availability(villa.businessId, MAR_1, MAR_3),
      );
      expect(offered.status).toBe(200);
      expect(offered.body.rooms).toHaveLength(1);

      const created = await reception.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Walk-in Guest', MAR_1, MAR_3),
      );
      expect(created.status).toBe(201);

      const listed = await reception.client.get(bookings(villa.businessId));
      expect(listed.status).toBe(200);
      expect(listed.body.bookings).toHaveLength(1);

      // The owner sees the booking Reception took.
      const owner = await villa.client.get(bookings(villa.businessId));
      expect(owner.body.bookings[0].guestName).toBe('Walk-in Guest');
    });
  });

  // -------------------------------------------------------------------------

  describe('two businesses', () => {
    let first: Awaited<ReturnType<typeof makeVilla>>;
    let second: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      first = await makeVilla('First Villa', ['Room 01']);
      second = await makeVilla('Second Villa', ['Room 01']);
    });

    it('keeps each villa to its own bookings', async () => {
      await first.client.post(
        bookings(first.businessId),
        submission(first.rooms[0].id, 'Guest of the First', MAR_1, MAR_3),
      );

      const theirs = await second.client.get(bookings(second.businessId));

      expect(theirs.status).toBe(200);
      expect(theirs.body.bookings).toEqual([]);
    });

    it('leaves the other villa’s room available for the same dates', async () => {
      await first.client.post(
        bookings(first.businessId),
        submission(first.rooms[0].id, 'Guest of the First', MAR_1, MAR_3),
      );

      const offered = await second.client.get(
        availability(second.businessId, MAR_1, MAR_3),
      );

      expect(offered.body.rooms.map((room: { id: string }) => room.id)).toEqual([
        second.rooms[0].id,
      ]);
    });

    it('refuses to read another villa’s bookings, naming its id', async () => {
      const response = await second.client.get(bookings(first.businessId));

      expect([403, 404]).toContain(response.status);
    });

    /**
     * The room id is an argument, not a credential. Booking a room of another
     * business through a workspace this person does belong to is 404: whether
     * that id exists elsewhere is not theirs to learn.
     */
    it('refuses to book another villa’s room through its own workspace', async () => {
      const response = await second.client.post(
        bookings(second.businessId),
        submission(first.rooms[0].id, 'Wrong Villa', MAR_1, MAR_3),
      );

      expect(response.status).toBe(404);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('refuses a booking posted at another villa’s workspace', async () => {
      const response = await second.client.post(
        bookings(first.businessId),
        submission(first.rooms[0].id, 'Wrong Workspace', MAR_1, MAR_3),
      );

      expect([403, 404]).toContain(response.status);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------

  describe('dates that are not a stay', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Validation Villa', ['Room 01']);
    });

    it('refuses a departure before the arrival', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_3, MAR_1),
      );

      expect(response.status).toBe(400);
    });

    it('refuses a departure on the arrival day', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, MAR_1, MAR_1),
      );

      expect(response.status).toBe(400);
    });

    it('refuses a booking of no nights', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'No Nights', MAR_1, MAR_1),
      );

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('refuses a date that is not a date', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, '01-03-2027', MAR_3),
      );

      expect(response.status).toBe(400);
    });

    /** Right shape, not a day. */
    it('refuses the 30th of February', async () => {
      const response = await villa.client.get(
        availability(villa.businessId, '2027-02-30', MAR_3),
      );

      expect(response.status).toBe(400);
    });

    it('refuses dates that are missing altogether', async () => {
      const response = await villa.client.get(`${bookings(villa.businessId)}/availability`);

      expect(response.status).toBe(400);
    });

    it('refuses a booking with no guest name', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, '   ', MAR_1, MAR_3),
      );

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('refuses a booking with no request key', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        roomId: villa.rooms[0].id,
        guestName: 'No Key',
        arrival: MAR_1,
        departure: MAR_3,
      });

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------

  /**
   * Where the booking came from, recorded by hand.
   *
   * Nothing here contacts a channel: these assert that what the desk typed is
   * what the database holds, and that the one rule between the two fields - a
   * direct booking has no channel confirmation number - is enforced by the
   * API and not only by the form.
   */
  describe('booking source', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Source Villa', ['Room 01', 'Room 02', 'Room 03']);
    });

    it('records a booking taken at the desk as direct, without being told', async () => {
      const response = await villa.client.post(
        bookings(villa.businessId),
        submission(villa.rooms[0].id, 'Walk-in Guest', MAR_1, MAR_3),
      );

      expect(response.status).toBe(201);
      expect(response.body.booking.source).toBe('DIRECT');
      expect(response.body.booking.channelReference).toBeNull();
    });

    it('records each channel, with its own confirmation number', async () => {
      const channels = [
        { source: 'AIRBNB', reference: 'HMABC12345' },
        { source: 'BOOKING_COM', reference: '4123.456.789' },
        { source: 'AGODA', reference: 'AG-77281' },
      ] as const;

      for (const [index, channel] of channels.entries()) {
        const response = await villa.client.post(bookings(villa.businessId), {
          ...submission(villa.rooms[index].id, 'Channel Guest', MAR_1, MAR_3),
          source: channel.source,
          channelReference: channel.reference,
        });

        expect(response.status).toBe(201);
        expect(response.body.booking.source).toBe(channel.source);
        expect(response.body.booking.channelReference).toBe(channel.reference);
      }
    });

    it('accepts a channel booking with no confirmation number yet', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Expedia Guest', MAR_1, MAR_3),
        source: 'EXPEDIA',
      });

      expect(response.status).toBe(201);
      expect(response.body.booking.source).toBe('EXPEDIA');
      expect(response.body.booking.channelReference).toBeNull();
    });

    /** One spelling of "nothing", so no reader has to tell two apart. */
    it('stores a blank confirmation number as nothing at all', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Other Guest', MAR_1, MAR_3),
        source: 'OTHER',
        channelReference: '   ',
      });

      expect(response.status).toBe(201);
      expect(response.body.booking.channelReference).toBeNull();

      const stored = await ctx.prisma.booking.findFirstOrThrow();
      expect(stored.channelReference).toBeNull();
    });

    it('trims the confirmation number', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Airbnb Guest', MAR_1, MAR_3),
        source: 'AIRBNB',
        channelReference: '  HMABC12345  ',
      });

      expect(response.body.booking.channelReference).toBe('HMABC12345');
    });

    it('refuses a confirmation number on a direct booking', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Desk Guest', MAR_1, MAR_3),
        source: 'DIRECT',
        channelReference: 'HMABC12345',
      });

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    /** The database holds the same rule, whatever reaches it. */
    it('refuses a direct booking with a reference at the database too', async () => {
      const property = await ctx.prisma.property.findFirstOrThrow({
        where: { businessId: villa.businessId },
      });

      await expect(
        ctx.prisma.booking.create({
          data: {
            propertyId: property.id,
            roomId: villa.rooms[0].id,
            guestName: 'Straight To The Table',
            arrivalDate: new Date(MAR_1 + 'T00:00:00.000Z'),
            departureDate: new Date(MAR_3 + 'T00:00:00.000Z'),
            source: 'DIRECT',
            channelReference: 'HMABC12345',
            requestKey: randomUUID(),
          },
        }),
      ).rejects.toThrow();

      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('refuses a channel it does not know', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Mystery Guest', MAR_1, MAR_3),
        source: 'VRBO',
      });

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    /** Case matters: a booking must not be recorded as something else. */
    it('refuses a channel written in the wrong case', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Mystery Guest', MAR_1, MAR_3),
        source: 'airbnb',
      });

      expect(response.status).toBe(400);
    });

    it('refuses a confirmation number longer than the field allows', async () => {
      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Long Reference', MAR_1, MAR_3),
        source: 'AIRBNB',
        channelReference: 'H'.repeat(61),
      });

      expect(response.status).toBe(400);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('shows the source on the upcoming list, after a refresh', async () => {
      await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Airbnb Guest', MAR_1, MAR_3),
        source: 'AIRBNB',
        channelReference: 'HMABC12345',
      });

      const listed = await villa.client.get(bookings(villa.businessId));

      expect(listed.body.bookings[0]).toMatchObject({
        guestName: 'Airbnb Guest',
        source: 'AIRBNB',
        channelReference: 'HMABC12345',
      });
    });

    /** A retry answers with what was recorded, not with what it re-sent. */
    it('returns the original source on a retry of the same submission', async () => {
      const body = {
        ...submission(villa.rooms[0].id, 'Airbnb Guest', MAR_1, MAR_3),
        source: 'AIRBNB' as const,
        channelReference: 'HMABC12345',
      };

      const first = await villa.client.post(bookings(villa.businessId), body);
      const retry = await villa.client.post(bookings(villa.businessId), body);

      expect(retry.body.duplicate).toBe(true);
      expect(retry.body.booking.id).toBe(first.body.booking.id);
      expect(retry.body.booking.source).toBe('AIRBNB');
      expect(retry.body.booking.channelReference).toBe('HMABC12345');
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    /** The source changes nothing about who may have the room. */
    it('still refuses an overlap, whatever the booking came through', async () => {
      await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Airbnb Guest', MAR_1, MAR_3),
        source: 'AIRBNB',
        channelReference: 'HMABC12345',
      });

      const response = await villa.client.post(bookings(villa.businessId), {
        ...submission(villa.rooms[0].id, 'Agoda Guest', MAR_2, MAR_5),
        source: 'AGODA',
      });

      expect(response.status).toBe(409);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });
  });

  // -------------------------------------------------------------------------

  describe('a restaurant workspace', () => {
    it('has no bookings to read or write', async () => {
      const restaurant = await createOwnerWithBusiness(ctx, {
        name: 'Hiriketiya Kitchen',
        type: 'RESTAURANT',
      });

      const listed = await restaurant.client.get(bookings(restaurant.businessId));
      expect(listed.status).toBe(404);

      const offered = await restaurant.client.get(
        availability(restaurant.businessId, MAR_1, MAR_3),
      );
      expect(offered.status).toBe(404);

      const created = await restaurant.client.post(
        bookings(restaurant.businessId),
        submission(randomUUID(), 'Nobody', MAR_1, MAR_3),
      );
      expect(created.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------

  describe('a villa with no rooms yet', () => {
    it('offers nothing rather than failing', async () => {
      const owner = await createOwnerWithBusiness(ctx, {
        name: 'Empty Villa',
        type: 'VILLA',
      });

      const offered = await owner.client.get(
        availability(owner.businessId, MAR_1, MAR_3),
      );

      expect(offered.status).toBe(200);
      expect(offered.body.rooms).toEqual([]);

      const listed = await owner.client.get(bookings(owner.businessId));
      expect(listed.status).toBe(200);
      expect(listed.body.bookings).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------

  describe('a signed-out browser', () => {
    it('is refused both reading and writing', async () => {
      const villa = await makeVilla('Private Villa', ['Room 01']);
      const anonymous = createClient(ctx.baseUrl);

      expect((await anonymous.get(bookings(villa.businessId))).status).toBe(401);
      expect(
        (
          await anonymous.post(
            bookings(villa.businessId),
            submission(villa.rooms[0].id, 'Nobody', MAR_1, MAR_3),
          )
        ).status,
      ).toBe(401);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });
  });
});
