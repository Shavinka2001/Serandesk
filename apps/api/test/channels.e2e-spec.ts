import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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
 * iCal channel sync, through the HTTP API.
 *
 * The channels are played by a local HTTP server whose calendars each test
 * sets, so a read is real network I/O against a real calendar body. Plain
 * HTTP to 127.0.0.1 is accepted here because the tests do not run with
 * NODE_ENV=production; production holds feeds to public HTTPS addresses.
 */
describe('channel calendars', () => {
  let ctx: TestApp;
  let channelServer: Server;
  let channelBase: string;
  /** Path -> [status, body] the fake channel answers with. */
  const calendars = new Map<string, [number, string]>();

  beforeAll(async () => {
    ctx = await startTestApp();

    channelServer = createServer((request, response) => {
      const answer = calendars.get(request.url ?? '') ?? [404, 'not found'];
      response.writeHead(answer[0], { 'content-type': 'text/calendar' });
      response.end(answer[1]);
    });
    await new Promise<void>((resolve) => channelServer.listen(0, '127.0.0.1', resolve));
    channelBase = `http://127.0.0.1:${(channelServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => channelServer.close(() => resolve()));
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.mail.clear();
    calendars.clear();
  });

  // -------------------------------------------------------------------------

  /** One channel calendar, as Airbnb publishes it. */
  function ics(...events: { uid: string; start: string; end: string; summary?: string }[]) {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Fake Channel//EN',
      ...events.flatMap((event) => [
        'BEGIN:VEVENT',
        `UID:${event.uid}`,
        `DTSTART;VALUE=DATE:${event.start.replace(/-/g, '')}`,
        `DTEND;VALUE=DATE:${event.end.replace(/-/g, '')}`,
        `SUMMARY:${event.summary ?? 'Reserved'}`,
        'END:VEVENT',
      ]),
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  }

  function publish(path: string, body: string, status = 200) {
    calendars.set(path, [status, body]);
    return `${channelBase}${path}`;
  }

  const channelsOf = (businessId: string, roomId: string) =>
    `/businesses/${businessId}/rooms/${roomId}/channels`;

  async function makeVilla(name = 'Channel Villa', roomNames = ['Room 01']) {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const roomName of roomNames) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, {
        name: roomName,
      });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    return { ...owner, rooms, roomId: rooms[0].id };
  }

  async function addFeed(
    client: Client,
    businessId: string,
    roomId: string,
    url: string,
    channel = 'AIRBNB',
  ) {
    const response = await client.post(channelsOf(businessId, roomId), { channel, url });
    expect(response.status).toBe(201);
    return response.body.feed;
  }

  async function sync(client: Client, businessId: string, roomId: string, feedId: string) {
    const response = await client.post(`${channelsOf(businessId, roomId)}/${feedId}/sync`);
    expect(response.status).toBe(200);
    return response.body;
  }

  async function upcoming(client: Client, businessId: string) {
    const response = await client.get(`/businesses/${businessId}/bookings`);
    expect(response.status).toBe(200);
    return response.body.bookings as {
      id: string;
      arrival: string;
      departure: string;
      source: string;
      guestName: string;
      imported: boolean;
    }[];
  }

  async function deskBooking(
    client: Client,
    businessId: string,
    roomId: string,
    arrival: string,
    departure: string,
  ) {
    const response = await client.post(`/businesses/${businessId}/bookings`, {
      roomId,
      guestName: 'Desk Guest',
      arrival,
      departure,
      requestKey: randomUUID(),
    });
    expect(response.status).toBe(201);
    return response.body.booking as { id: string };
  }

  /** Fetches a URL the API handed out, through the API's own base. */
  async function fetchExport(exportUrl: string) {
    const path = new URL(exportUrl).pathname.replace(/^\/api/, '');
    return fetch(`${ctx.baseUrl}${path}`);
  }

  // -------------------------------------------------------------------------

  describe('import', () => {
    it('brings a channel reservation in as a booking of the room', async () => {
      const villa = await makeVilla();
      const url = publish(
        '/airbnb/room1.ics',
        ics({ uid: 'res-1@airbnb.com', start: '2027-03-01', end: '2027-03-04' }),
      );

      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      expect(feed).toMatchObject({
        channel: 'AIRBNB',
        url,
        lastError: null,
        conflicts: [],
        upcomingStays: 1,
      });
      expect(feed.lastSyncedAt).toBeTruthy();

      const list = await upcoming(villa.client, villa.businessId);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        arrival: '2027-03-01',
        departure: '2027-03-04',
        source: 'AIRBNB',
        guestName: 'Airbnb booking',
        imported: true,
      });
    });

    it('does not import the same reservation twice on a second read', async () => {
      const villa = await makeVilla();
      const url = publish(
        '/a.ics',
        ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }),
      );
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      const second = await sync(villa.client, villa.businessId, villa.roomId, feed.id);
      expect(second.outcome).toMatchObject({ ok: true, added: 0, moved: 0, withdrawn: 0 });

      // Two reads at once, too.
      await Promise.all([
        sync(villa.client, villa.businessId, villa.roomId, feed.id),
        sync(villa.client, villa.businessId, villa.roomId, feed.id),
      ]);

      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('moves a reservation whose dates changed on the channel', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }));
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-10', end: '2027-03-12' }));
      const result = await sync(villa.client, villa.businessId, villa.roomId, feed.id);

      expect(result.outcome.moved).toBe(1);
      const list = await upcoming(villa.client, villa.businessId);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ arrival: '2027-03-10', departure: '2027-03-12' });
    });

    it('cancels a reservation the channel withdrew, and frees the room', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }));
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      publish('/a.ics', ics());
      const result = await sync(villa.client, villa.businessId, villa.roomId, feed.id);

      expect(result.outcome.withdrawn).toBe(1);
      expect(await upcoming(villa.client, villa.businessId)).toEqual([]);

      const row = await ctx.prisma.booking.findFirstOrThrow();
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelledByUserId).toBeNull();

      // The nights are free for a desk booking.
      await deskBooking(villa.client, villa.businessId, villa.roomId, '2027-03-01', '2027-03-04');
    });

    it('brings a withdrawn reservation back if the channel publishes it again', async () => {
      const villa = await makeVilla();
      const event = { uid: 'res-1', start: '2027-03-01', end: '2027-03-04' };
      const url = publish('/a.ics', ics(event));
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      publish('/a.ics', ics());
      await sync(villa.client, villa.businessId, villa.roomId, feed.id);
      publish('/a.ics', ics(event));
      await sync(villa.client, villa.businessId, villa.roomId, feed.id);

      expect(await upcoming(villa.client, villa.businessId)).toHaveLength(1);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('leaves stays that have already ended alone', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics({ uid: 'old', start: '2020-01-01', end: '2020-01-03' }));
      await addFeed(villa.client, villa.businessId, villa.roomId, url);

      expect(await ctx.prisma.booking.count()).toBe(0);
    });

    it('lists a clash with a desk booking instead of double booking the room', async () => {
      const villa = await makeVilla();
      await deskBooking(villa.client, villa.businessId, villa.roomId, '2027-03-02', '2027-03-03');

      const url = publish(
        '/a.ics',
        ics({ uid: 'clash', start: '2027-03-01', end: '2027-03-04', summary: 'Reserved' }),
      );
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      expect(feed.conflicts).toEqual([
        { uid: 'clash', arrival: '2027-03-01', departure: '2027-03-04', summary: 'Reserved' },
      ]);
      expect(feed.upcomingStays).toBe(0);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('does not report this room’s own calendar coming back as a clash', async () => {
      const villa = await makeVilla();
      await deskBooking(villa.client, villa.businessId, villa.roomId, '2027-03-01', '2027-03-04');

      // Booking.com closing the nights we exported, and listing them back.
      const url = publish(
        '/b.ics',
        ics({ uid: 'echo', start: '2027-03-01', end: '2027-03-04', summary: 'CLOSED - Not available' }),
      );
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url, 'BOOKING_COM');

      expect(feed.conflicts).toEqual([]);
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('keeps a feed whose read failed, with the reason', async () => {
      const villa = await makeVilla();
      const url = publish('/gone.ics', 'gone', 404);

      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      expect(feed.lastSyncedAt).toBeNull();
      expect(feed.lastError).toMatch(/no longer exists/);

      publish('/gone.ics', '<html>not a calendar</html>');
      const result = await sync(villa.client, villa.businessId, villa.roomId, feed.id);
      expect(result.outcome.ok).toBe(false);
      expect(result.feed.lastError).toMatch(/did not return a calendar/);
    });

    it('refuses to cancel an imported stay at the desk', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }));
      await addFeed(villa.client, villa.businessId, villa.roomId, url);

      const [stay] = await upcoming(villa.client, villa.businessId);
      const response = await villa.client.post(
        `/businesses/${villa.businessId}/bookings/${stay.id}/cancel`,
      );

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/Cancel it on Airbnb/);
    });

    it('cancels the stays still to come when a feed is removed', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }));
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      const removed = await villa.client.del(`${channelsOf(villa.businessId, villa.roomId)}/${feed.id}`);
      expect(removed.status).toBe(200);
      expect(removed.body).toEqual({ removed: true, cancelledStays: 1 });

      expect(await upcoming(villa.client, villa.businessId)).toEqual([]);
      expect(await ctx.prisma.channelFeed.count()).toBe(0);
      // The row itself is kept as a record.
      expect(await ctx.prisma.booking.count()).toBe(1);
    });

    it('reads due feeds on the timer, once each', async () => {
      const villa = await makeVilla();
      const url = publish('/a.ics', ics());
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      publish('/a.ics', ics({ uid: 'later', start: '2027-04-01', end: '2027-04-02' }));

      // Just read by addFeed, so not due yet.
      const { ChannelsService } = await import('../src/channels/channels.service.js');
      const service = ctx.app.get(ChannelsService);
      expect(await service.syncDue(15)).toBe(0);

      await ctx.prisma.channelFeed.update({
        where: { id: feed.id },
        data: { lastAttemptAt: new Date(Date.now() - 60 * 60_000) },
      });

      const [first, second] = await Promise.all([service.syncDue(15), service.syncDue(15)]);
      expect(first + second).toBe(1);
      expect(await upcoming(villa.client, villa.businessId)).toHaveLength(1);
    });
  });

  describe('export', () => {
    it("serves the room's confirmed stays with no guest details", async () => {
      const villa = await makeVilla();
      await deskBooking(villa.client, villa.businessId, villa.roomId, '2027-03-01', '2027-03-03');

      const listed = await villa.client.get(channelsOf(villa.businessId, villa.roomId));
      expect(listed.status).toBe(200);
      expect(listed.body.exportUrl).toMatch(/\/api\/ical\/[0-9a-f]{64}\.ics$/);

      const response = await fetchExport(listed.body.exportUrl);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/text\/calendar/);

      const body = await response.text();
      expect(body).toContain('DTSTART;VALUE=DATE:20270301');
      expect(body).toContain('DTEND;VALUE=DATE:20270303');
      expect(body).toContain('SUMMARY:Not available');
      expect(body).not.toContain('Desk Guest');
    });

    it('drops a cancelled stay from the calendar', async () => {
      const villa = await makeVilla();
      const booking = await deskBooking(
        villa.client,
        villa.businessId,
        villa.roomId,
        '2027-03-01',
        '2027-03-03',
      );
      await villa.client.post(`/businesses/${villa.businessId}/bookings/${booking.id}/cancel`);

      const listed = await villa.client.get(channelsOf(villa.businessId, villa.roomId));
      const body = await (await fetchExport(listed.body.exportUrl)).text();
      expect(body).not.toContain('BEGIN:VEVENT');
    });

    it("leaves a channel's own stays out of the address given to that channel", async () => {
      const villa = await makeVilla();
      await deskBooking(villa.client, villa.businessId, villa.roomId, '2027-05-01', '2027-05-02');
      const url = publish('/a.ics', ics({ uid: 'res-1', start: '2027-03-01', end: '2027-03-04' }));
      const feed = await addFeed(villa.client, villa.businessId, villa.roomId, url);

      expect(feed.exportUrl).toMatch(/\/airbnb\.ics$/);

      const forAirbnb = await (await fetchExport(feed.exportUrl)).text();
      expect(forAirbnb).not.toContain('20270301');
      expect(forAirbnb).toContain('20270501');

      const listed = await villa.client.get(channelsOf(villa.businessId, villa.roomId));
      const everything = await (await fetchExport(listed.body.exportUrl)).text();
      expect(everything).toContain('20270301');
      expect(everything).toContain('20270501');
    });

    it('answers 404 for an unknown token or channel, and for a suspended business', async () => {
      const villa = await makeVilla();
      const listed = await villa.client.get(channelsOf(villa.businessId, villa.roomId));
      const token = /ical\/([0-9a-f]{64})\.ics/.exec(listed.body.exportUrl)![1];

      expect((await fetch(`${ctx.baseUrl}/ical/${'0'.repeat(64)}.ics`)).status).toBe(404);
      expect((await fetch(`${ctx.baseUrl}/ical/${token}`)).status).toBe(404);
      expect((await fetch(`${ctx.baseUrl}/ical/${token}/vrbo.ics`)).status).toBe(404);

      await ctx.prisma.business.update({
        where: { id: villa.businessId },
        data: { status: 'SUSPENDED' },
      });
      expect((await fetch(`${ctx.baseUrl}/ical/${token}.ics`)).status).toBe(404);
    });
  });

  describe('access and input', () => {
    it('is the owner’s alone', async () => {
      const villa = await makeVilla();

      const email = uniqueEmail('reception');
      const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
      const reception = await createVerifiedUser(ctx, { email });
      await reception.client.post('/invitations/accept', { token });

      expect((await reception.client.get(channelsOf(villa.businessId, villa.roomId))).status).toBe(403);
      expect(
        (
          await reception.client.post(channelsOf(villa.businessId, villa.roomId), {
            channel: 'AIRBNB',
            url: publish('/a.ics', ics()),
          })
        ).status,
      ).toBe(403);

      const anonymous = createClient(ctx.baseUrl);
      expect((await anonymous.get(channelsOf(villa.businessId, villa.roomId))).status).toBe(401);
    });

    it("answers 404 for another business's room", async () => {
      const mine = await makeVilla('Mine');
      const theirs = await makeVilla('Theirs');

      const response = await mine.client.get(channelsOf(mine.businessId, theirs.roomId));
      expect(response.status).toBe(404);
    });

    it('refuses a bad channel, a bad address and the same address twice', async () => {
      const villa = await makeVilla();
      const path = channelsOf(villa.businessId, villa.roomId);
      const url = publish('/a.ics', ics());

      expect((await villa.client.post(path, { channel: 'DIRECT', url })).status).toBe(400);
      expect((await villa.client.post(path, { channel: 'AIRBNB', url: 'not a url' })).status).toBe(400);
      expect((await villa.client.post(path, { channel: 'AIRBNB', url: 'ftp://x.test/a.ics' })).status).toBe(400);
      expect(
        (await villa.client.post(path, { channel: 'AIRBNB', url: 'https://user:pw@x.test/a.ics' })).status,
      ).toBe(400);

      await addFeed(villa.client, villa.businessId, villa.roomId, url);
      expect((await villa.client.post(path, { channel: 'AIRBNB', url })).status).toBe(409);
    });
  });
});
