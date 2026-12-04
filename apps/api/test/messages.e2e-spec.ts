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
 * WhatsApp click-to-chat: the villa's wording, the guest's number, and the
 * note of each message the desk opened.
 */
describe('guest messages', () => {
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

  async function makeVilla(name = 'Message Villa') {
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
    extra: Record<string, unknown> = {},
  ) {
    return client.post(`/businesses/${businessId}/bookings`, {
      roomId,
      guestName: 'Anna Müller',
      arrival: day(0),
      departure: day(2),
      requestKey: randomUUID(),
      ...extra,
    });
  }

  async function addReception(villa: { client: Client; businessId: string }) {
    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    await reception.client.post('/invitations/accept', { token });
    return reception;
  }

  describe('templates', () => {
    it('starts with the standard wording for every message', async () => {
      const villa = await makeVilla('Yara Retreat');
      const response = await villa.client.get(`/businesses/${villa.businessId}/message-templates`);

      expect(response.status).toBe(200);
      expect(response.body.villa).toBe('Yara Retreat');
      expect(response.body.placeholders).toContain('firstName');
      expect(response.body.templates.map((t: { kind: string }) => t.kind)).toEqual([
        'BOOKING_CONFIRMATION',
        'PRE_ARRIVAL',
        'WELCOME',
        'THANK_YOU',
        'BILL',
      ]);
      for (const template of response.body.templates) {
        expect(template.custom).toBe(false);
        expect(template.body).toBe(template.standard);
      }
    });

    it('lets the owner reword a message, and reset it', async () => {
      const villa = await makeVilla();
      const path = `/businesses/${villa.businessId}/message-templates/welcome`;

      const saved = await villa.client.put(path, {
        body: '  Ayubowan {firstName}! WiFi: Yara-Guest / sunrise2026\r\nRoom: {room}  ',
      });
      expect(saved.status).toBe(200);
      expect(saved.body.template).toMatchObject({
        kind: 'WELCOME',
        custom: true,
        body: 'Ayubowan {firstName}! WiFi: Yara-Guest / sunrise2026\nRoom: {room}',
      });

      const list = await villa.client.get(`/businesses/${villa.businessId}/message-templates`);
      const welcome = list.body.templates.find((t: { kind: string }) => t.kind === 'WELCOME');
      expect(welcome.custom).toBe(true);

      const reset = await villa.client.del(path);
      expect(reset.status).toBe(200);
      expect(reset.body.template.custom).toBe(false);
      // Safe to repeat.
      expect((await villa.client.del(path)).status).toBe(200);

      const actions = await ctx.prisma.auditLog.findMany({
        where: { action: { startsWith: 'message_template.' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(actions.map((entry) => entry.action)).toEqual([
        'message_template.updated',
        'message_template.reset',
      ]);
    });

    it('refuses wording a guest should never receive', async () => {
      const villa = await makeVilla();
      const path = `/businesses/${villa.businessId}/message-templates/WELCOME`;

      const typo = await villa.client.put(path, { body: 'Hi {firstname}, check in at {chekin}' });
      expect(typo.status).toBe(400);
      expect(typo.body.errors.body).toMatch(/\{firstname\}, \{chekin\} are not a detail/);

      expect((await villa.client.put(path, { body: '   ' })).body.errors.body).toMatch(/Write the message/);
      expect((await villa.client.put(path, { body: 'x'.repeat(1001) })).body.errors.body).toMatch(/1000/);
      expect((await villa.client.put(path, {})).status).toBe(400);

      const wrongKind = await villa.client.put(`/businesses/${villa.businessId}/message-templates/birthday`, {
        body: 'Hi',
      });
      expect(wrongKind.status).toBe(400);

      expect(await ctx.prisma.messageTemplate.count()).toBe(0);
    });

    it('lets Reception read the wording but not change it', async () => {
      const villa = await makeVilla();
      const reception = await addReception(villa);

      expect((await reception.client.get(`/businesses/${villa.businessId}/message-templates`)).status).toBe(200);
      expect(
        (
          await reception.client.put(`/businesses/${villa.businessId}/message-templates/WELCOME`, {
            body: 'Hi',
          })
        ).status,
      ).toBe(403);
      expect(
        (await reception.client.del(`/businesses/${villa.businessId}/message-templates/WELCOME`)).status,
      ).toBe(403);
    });
  });

  describe('the guest’s number', () => {
    it('is taken at booking and kept in international form', async () => {
      const villa = await makeVilla();
      const response = await book(villa.client, villa.businessId, villa.roomId, {
        guestPhone: '077 123 4567',
      });

      expect(response.status).toBe(201);
      expect(response.body.booking.guestPhone).toBe('+94771234567');
      expect(response.body.booking.messagesSent).toEqual([]);
    });

    it('refuses a number that cannot be one, and books nothing', async () => {
      const villa = await makeVilla();
      const response = await book(villa.client, villa.businessId, villa.roomId, {
        guestPhone: 'call reception',
      });

      expect(response.status).toBe(400);
      expect(response.body.errors.guestPhone).toMatch(/mobile number/);
      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('can be added, changed and cleared on a stay', async () => {
      const villa = await makeVilla();
      const booking = (await book(villa.client, villa.businessId, villa.roomId)).body.booking;
      const path = `/businesses/${villa.businessId}/bookings/${booking.id}/guest-phone`;

      const set = await villa.client.put(path, { guestPhone: '+44 7700 900123' });
      expect(set.status).toBe(200);
      expect(set.body.booking.guestPhone).toBe('+447700900123');

      const bad = await villa.client.put(path, { guestPhone: '12' });
      expect(bad.status).toBe(400);
      expect(bad.body.errors.guestPhone).toBeTruthy();

      const cleared = await villa.client.put(path, { guestPhone: '' });
      expect(cleared.body.booking.guestPhone).toBeNull();
    });

    it('is taken from the check-in form', async () => {
      const villa = await makeVilla();
      const booking = (await book(villa.client, villa.businessId, villa.roomId)).body.booking;

      const checkIn = await villa.client.put(
        `/businesses/${villa.businessId}/bookings/${booking.id}/check-in`,
        {
          fullName: 'Anna Müller',
          nationality: 'DE',
          documentType: 'PASSPORT',
          documentNumber: 'C01X00T47',
          phone: '+49 151 2345 6789',
          adults: 1,
        },
      );
      expect(checkIn.status).toBe(200);
      expect(checkIn.body.booking.guestPhone).toBe('+4915123456789');
    });

    it('is held to international form by the database too', async () => {
      const villa = await makeVilla();
      const booking = (await book(villa.client, villa.businessId, villa.roomId)).body.booking;

      await expect(
        ctx.prisma.booking.update({ where: { id: booking.id }, data: { guestPhone: '0771234567' } }),
      ).rejects.toThrow();
    });
  });

  describe('messages opened for a stay', () => {
    it('are noted, listed newest first, and shown on the booking once per kind', async () => {
      const villa = await makeVilla();
      const booking = (
        await book(villa.client, villa.businessId, villa.roomId, { guestPhone: '0771234567' })
      ).body.booking;
      const path = `/businesses/${villa.businessId}/bookings/${booking.id}/messages`;

      const first = await villa.client.post(path, { kind: 'BOOKING_CONFIRMATION' });
      expect(first.status).toBe(201);
      expect(first.body.message).toMatchObject({
        kind: 'BOOKING_CONFIRMATION',
        sentBy: { id: villa.userId },
      });

      await villa.client.post(path, { kind: 'welcome' });
      await villa.client.post(path, { kind: 'WELCOME' });

      const history = await villa.client.get(path);
      expect(history.status).toBe(200);
      expect(history.body.messages).toHaveLength(3);
      expect(history.body.messages[2].kind).toBe('BOOKING_CONFIRMATION');

      const list = await villa.client.get(`/businesses/${villa.businessId}/bookings`);
      expect(list.body.bookings[0].messagesSent.sort()).toEqual(['BOOKING_CONFIRMATION', 'WELCOME']);
    });

    it('need the guest’s number first', async () => {
      const villa = await makeVilla();
      const booking = (await book(villa.client, villa.businessId, villa.roomId)).body.booking;

      const response = await villa.client.post(
        `/businesses/${villa.businessId}/bookings/${booking.id}/messages`,
        { kind: 'WELCOME' },
      );
      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/number first/);
    });

    it('are refused for a cancelled booking, and for an unknown kind', async () => {
      const villa = await makeVilla();
      const booking = (
        await book(villa.client, villa.businessId, villa.roomId, { guestPhone: '0771234567' })
      ).body.booking;
      const path = `/businesses/${villa.businessId}/bookings/${booking.id}/messages`;

      expect((await villa.client.post(path, { kind: 'BIRTHDAY' })).status).toBe(400);

      await villa.client.post(`/businesses/${villa.businessId}/bookings/${booking.id}/cancel`);
      const response = await villa.client.post(path, { kind: 'WELCOME' });
      expect(response.status).toBe(409);
      expect(await ctx.prisma.guestMessage.count()).toBe(0);
    });

    it('can be sent by Reception', async () => {
      const villa = await makeVilla();
      const reception = await addReception(villa);
      const booking = (
        await book(villa.client, villa.businessId, villa.roomId, { guestPhone: '0771234567' })
      ).body.booking;

      const response = await reception.client.post(
        `/businesses/${villa.businessId}/bookings/${booking.id}/messages`,
        { kind: 'WELCOME' },
      );
      expect(response.status).toBe(201);
      expect(response.body.message.sentBy.id).toBe(reception.userId);
    });

    it("keep another business's guests out of reach", async () => {
      const mine = await makeVilla('Mine');
      const theirs = await makeVilla('Theirs');
      const booking = (
        await book(theirs.client, theirs.businessId, theirs.roomId, { guestPhone: '0771234567' })
      ).body.booking;

      const through = (business: string) => `/businesses/${business}/bookings/${booking.id}`;

      expect((await mine.client.get(`${through(mine.businessId)}/messages`)).status).toBe(404);
      expect(
        (await mine.client.post(`${through(mine.businessId)}/messages`, { kind: 'WELCOME' })).status,
      ).toBe(404);
      expect(
        (await mine.client.put(`${through(mine.businessId)}/guest-phone`, { guestPhone: '0771111111' }))
          .status,
      ).toBe(404);
      expect((await mine.client.get(`${through(theirs.businessId)}/messages`)).status).toBe(403);

      const anonymous = createClient(ctx.baseUrl);
      expect((await anonymous.get(`${through(theirs.businessId)}/messages`)).status).toBe(401);
      expect((await anonymous.get(`/businesses/${theirs.businessId}/message-templates`)).status).toBe(401);
    });
  });
});
