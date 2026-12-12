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
 * Guest check-in.
 *
 * Check-in is held to the stay's own days on the villa's calendar, so these
 * stays are placed around today in Asia/Colombo - the zone the API answers
 * "today" in - rather than on fixed dates.
 */
describe('guest check-in', () => {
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

  /** Today and the days around it, on the villa's wall calendar. */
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

  const checkInPath = (businessId: string, bookingId: string) =>
    `/businesses/${businessId}/bookings/${bookingId}/check-in`;

  /** A complete, valid form, as the desk would fill it in. */
  function form(overrides: Record<string, unknown> = {}) {
    return {
      fullName: '  Anna   Müller ',
      nationality: 'de',
      documentType: 'PASSPORT',
      documentNumber: 'c01x 00t47',
      phone: '+49 151 2345 6789',
      email: 'Anna.Mueller@Example.com',
      adults: 2,
      children: 1,
      companions: ['Jonas Müller', '', 'Lena Müller'],
      notes: 'Late arrival.\r\nVegetarian breakfast.',
      ...overrides,
    };
  }

  async function makeVilla(name = 'Check-in Villa') {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const room = await owner.client.post(`/businesses/${owner.businessId}/rooms`, {
      name: 'Room 01',
    });
    expect(room.status).toBe(201);
    return { ...owner, roomId: room.body.room.id as string };
  }

  async function book(client: Client, businessId: string, roomId: string, arrival = day(0), departure = day(2)) {
    const response = await client.post(`/businesses/${businessId}/bookings`, {
      roomId,
      guestName: 'Anna',
      arrival,
      departure,
      requestKey: randomUUID(),
    });
    expect(response.status).toBe(201);
    return response.body.booking as { id: string };
  }

  it('checks a guest in on the arrival day, tidying what was typed', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const before = await villa.client.get(checkInPath(villa.businessId, booking.id));
    expect(before.status).toBe(200);
    expect(before.body.checkIn).toBeNull();

    const response = await villa.client.put(checkInPath(villa.businessId, booking.id), form());

    expect(response.status).toBe(200);
    expect(response.body.firstCheckIn).toBe(true);
    expect(response.body.checkIn).toMatchObject({
      fullName: 'Anna Müller',
      nationality: 'DE',
      documentType: 'PASSPORT',
      documentNumber: 'C01X 00T47',
      phone: '+49 151 2345 6789',
      email: 'anna.mueller@example.com',
      adults: 2,
      children: 1,
      companions: ['Jonas Müller', 'Lena Müller'],
      notes: 'Late arrival.\nVegetarian breakfast.',
      checkedInBy: { id: villa.userId },
    });

    // The stay is now under the guest's full name, and shows as checked in.
    expect(response.body.booking.guestName).toBe('Anna Müller');
    expect(response.body.booking.checkedInAt).toBeTruthy();

    const list = await villa.client.get(`/businesses/${villa.businessId}/bookings`);
    expect(list.body.bookings[0].checkedInAt).toBeTruthy();
    // The identity document never travels with the list.
    expect(JSON.stringify(list.body)).not.toContain('C01X');
  });

  it('corrects the details on a second save without moving the check-in time', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const first = await villa.client.put(checkInPath(villa.businessId, booking.id), form());
    const second = await villa.client.put(
      checkInPath(villa.businessId, booking.id),
      form({ documentNumber: 'C01X00T48', companions: [] }),
    );

    expect(second.status).toBe(200);
    expect(second.body.firstCheckIn).toBe(false);
    expect(second.body.checkIn.documentNumber).toBe('C01X00T48');
    expect(second.body.checkIn.companions).toEqual([]);
    expect(second.body.checkIn.checkedInAt).toBe(first.body.checkIn.checkedInAt);

    expect(await ctx.prisma.guestCheckIn.count()).toBe(1);

    const audits = await ctx.prisma.auditLog.findMany({
      where: { action: { in: ['booking.checked_in', 'booking.check_in_corrected'] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((entry) => entry.action)).toEqual([
      'booking.checked_in',
      'booking.check_in_corrected',
    ]);
    // The trail records the fact, never the document.
    expect(JSON.stringify(audits)).not.toMatch(/C01X|Müller|example\.com/i);
  });

  it('checks in once when two saves arrive together', async () => {
    const villa = await makeVilla();
    const booking = await book(villa.client, villa.businessId, villa.roomId);

    const answers = await Promise.all([
      villa.client.put(checkInPath(villa.businessId, booking.id), form()),
      villa.client.put(checkInPath(villa.businessId, booking.id), form()),
      villa.client.put(checkInPath(villa.businessId, booking.id), form()),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(answers.filter((answer) => answer.body.firstCheckIn)).toHaveLength(1);
    expect(await ctx.prisma.guestCheckIn.count()).toBe(1);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'booking.checked_in' } })).toBe(1);
  });

  describe('a form with faults', () => {
    it('names every field that needs attention, at once', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const response = await villa.client.put(checkInPath(villa.businessId, booking.id), {});

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('5 details need attention before the guest can be checked in.');
      expect(Object.keys(response.body.errors).sort()).toEqual(
        ['adults', 'documentNumber', 'documentType', 'fullName', 'nationality'].sort(),
      );
      expect(await ctx.prisma.guestCheckIn.count()).toBe(0);
    });

    it('holds each field to its rule', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const response = await villa.client.put(
        checkInPath(villa.businessId, booking.id),
        form({
          nationality: 'XX',
          documentType: 'VISA',
          documentNumber: 'AB#123',
          phone: 'call me',
          email: 'anna@',
          adults: 0,
          children: 2.5,
          notes: 'x'.repeat(501),
        }),
      );

      expect(response.status).toBe(400);
      expect(Object.keys(response.body.errors).sort()).toEqual(
        [
          'adults',
          'children',
          'documentNumber',
          'documentType',
          'email',
          'nationality',
          'notes',
          'phone',
        ].sort(),
      );
    });

    it('refuses more companion names than the party has room for', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const response = await villa.client.put(
        checkInPath(villa.businessId, booking.id),
        form({ adults: 1, children: 0, companions: ['Someone Else'] }),
      );

      expect(response.status).toBe(400);
      expect(response.body.errors.companions).toMatch(/one guest/);
    });

    it('accepts a form with only the required details', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const response = await villa.client.put(checkInPath(villa.businessId, booking.id), {
        fullName: 'Nimal Perera',
        nationality: 'LK',
        documentType: 'NATIONAL_ID',
        documentNumber: '199012345678',
        adults: 1,
      });

      expect(response.status).toBe(200);
      expect(response.body.checkIn).toMatchObject({
        phone: null,
        email: null,
        children: 0,
        companions: [],
        notes: null,
      });
    });
  });

  describe('when a stay cannot be checked in', () => {
    it('waits for the arrival day', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId, day(1), day(3));

      const response = await villa.client.put(checkInPath(villa.businessId, booking.id), form());

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/Check-in opens that day/);
    });

    it('lets a late guest check in during the stay', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId, day(-1), day(2));

      const response = await villa.client.put(checkInPath(villa.businessId, booking.id), form());
      expect(response.status).toBe(200);
    });

    it('refuses Reception a stay that has ended', async () => {
      const villa = await makeVilla();
      const room = await ctx.prisma.room.findUniqueOrThrow({ where: { id: villa.roomId } });
      const past = await ctx.prisma.booking.create({
        data: {
          propertyId: room.propertyId,
          roomId: room.id,
          guestName: 'Gone',
          arrivalDate: new Date(`${day(-3)}T00:00:00.000Z`),
          departureDate: new Date(`${day(0)}T00:00:00.000Z`),
          requestKey: randomUUID(),
        },
      });

      // The Owner may record a past stay (past-stays spec); the desk may not.
      const email = uniqueEmail('reception');
      const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
      const reception = await createVerifiedUser(ctx, { email });
      await reception.client.post('/invitations/accept', { token });

      const response = await reception.client.put(checkInPath(villa.businessId, past.id), form());
      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/already ended/);
    });

    it('refuses a cancelled booking', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);
      await villa.client.post(`/businesses/${villa.businessId}/bookings/${booking.id}/cancel`);

      const response = await villa.client.put(checkInPath(villa.businessId, booking.id), form());
      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/cancelled/);
    });

    it('then refuses to cancel a guest who has checked in', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);
      await villa.client.put(checkInPath(villa.businessId, booking.id), form());

      const response = await villa.client.post(
        `/businesses/${villa.businessId}/bookings/${booking.id}/cancel`,
      );
      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/already checked in/);
    });
  });

  describe('access', () => {
    it('lets Reception check a guest in', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const email = uniqueEmail('reception');
      const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
      const reception = await createVerifiedUser(ctx, { email });
      await reception.client.post('/invitations/accept', { token });

      const response = await reception.client.put(checkInPath(villa.businessId, booking.id), form());
      expect(response.status).toBe(200);
      expect(response.body.checkIn.checkedInBy.id).toBe(reception.userId);
    });

    it("keeps another business's guests out of reach", async () => {
      const mine = await makeVilla('Mine');
      const theirs = await makeVilla('Theirs');
      const booking = await book(theirs.client, theirs.businessId, theirs.roomId);
      await theirs.client.put(checkInPath(theirs.businessId, booking.id), form());

      // Through my own workspace: the same 404 as an id that does not exist.
      expect((await mine.client.get(checkInPath(mine.businessId, booking.id))).status).toBe(404);
      expect((await mine.client.put(checkInPath(mine.businessId, booking.id), form())).status).toBe(404);

      // Through theirs, as a non-member: refused by policy.
      expect((await mine.client.get(checkInPath(theirs.businessId, booking.id))).status).toBe(403);

      const anonymous = createClient(ctx.baseUrl);
      expect((await anonymous.get(checkInPath(theirs.businessId, booking.id))).status).toBe(401);
    });
  });
});
