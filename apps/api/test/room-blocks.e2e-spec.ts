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
  type Client,
  type TestApp,
} from './harness.js';

/**
 * Room blocks: nights taken off sale without a guest.
 *
 * What matters is that a block and a stay never share a night, whichever is
 * written first and however close together, and that every way a room is let
 * - the desk, the availability search, a channel's calendar - respects it.
 * Dates are far ahead unless a test is about today.
 */
describe('room blocks', () => {
  let ctx: TestApp;
  let channelServer: Server;
  let channelBase: string;
  const calendars = new Map<string, string>();

  beforeAll(async () => {
    ctx = await startTestApp();
    channelServer = createServer((request, response) => {
      const body = calendars.get(request.url ?? '');
      response.writeHead(body ? 200 : 404, { 'content-type': 'text/calendar' });
      response.end(body ?? 'not found');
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

  const blocksOf = (businessId: string) => `/businesses/${businessId}/room-blocks`;
  const bookingsOf = (businessId: string) => `/businesses/${businessId}/bookings`;

  async function makeVilla(roomNames = ['Room 01', 'Room 02']) {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Block Villa', type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const name of roomNames) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    return { ...owner, rooms };
  }

  function block(
    client: Client,
    businessId: string,
    roomId: string,
    start: string,
    end: string,
    extra: Record<string, unknown> = {},
  ) {
    return client.post(blocksOf(businessId), {
      roomId,
      start,
      end,
      reason: 'MAINTENANCE',
      requestKey: randomUUID(),
      ...extra,
    });
  }

  function book(client: Client, businessId: string, roomId: string, arrival: string, departure: string) {
    return client.post(bookingsOf(businessId), {
      roomId,
      guestName: 'Asha Perera',
      arrival,
      departure,
      requestKey: randomUUID(),
    });
  }

  // -------------------------------------------------------------------------

  it('takes nights off sale: drawn on the calendar, left out of the search, refused to a booking', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;

    const created = await block(villa.client, villa.businessId, one.id, '2027-03-10', '2027-03-13', {
      note: '  Shower being retiled  ',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.duplicate).toBe(false);
    expect(created.body.block).toMatchObject({
      roomId: one.id,
      roomName: 'Room 01',
      start: '2027-03-10',
      end: '2027-03-13',
      nights: 3,
      reason: 'MAINTENANCE',
      note: 'Shower being retiled',
      createdByName: expect.any(String),
    });

    const calendar = await villa.client.get(`${bookingsOf(villa.businessId)}/calendar?from=2027-03-08&days=7`);
    expect(calendar.status).toBe(200);
    expect(calendar.body.blocks).toHaveLength(1);
    expect(calendar.body.blocks[0].id).toBe(created.body.block.id);

    const search = await villa.client.get(
      `${bookingsOf(villa.businessId)}/availability?arrival=2027-03-12&departure=2027-03-14`,
    );
    expect(search.body.rooms.map((room: { id: string }) => room.id)).toEqual([two.id]);

    const refused = await book(villa.client, villa.businessId, one.id, '2027-03-12', '2027-03-14');
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe(
      'Room 01 is blocked for maintenance from Wed 10 Mar 2027 to Sat 13 Mar 2027. ' +
        'Pick another room, or change the dates.',
    );

    // The block's edges are half-open, like a stay's: in on the 13th, out on the 10th.
    expect((await book(villa.client, villa.businessId, one.id, '2027-03-13', '2027-03-15')).status).toBe(201);
    expect((await book(villa.client, villa.businessId, one.id, '2027-03-08', '2027-03-10')).status).toBe(201);
    // Another room is untouched.
    expect((await book(villa.client, villa.businessId, two.id, '2027-03-10', '2027-03-13')).status).toBe(201);
  });

  it('will not block a guest’s nights, nor block a night twice', async () => {
    const villa = await makeVilla();
    const [one] = villa.rooms;
    expect((await book(villa.client, villa.businessId, one.id, '2027-04-05', '2027-04-08')).status).toBe(201);

    const overGuest = await block(villa.client, villa.businessId, one.id, '2027-04-07', '2027-04-09');
    expect(overGuest.status).toBe(409);
    expect(overGuest.body.message).toBe(
      'Room 01 has a guest on those nights: Asha Perera, Mon 5 Apr 2027 to Thu 8 Apr 2027. ' +
        'Move or cancel the stay first, or block other nights.',
    );

    // Turnover day: the guest leaves on the 8th, the block starts that night.
    expect((await block(villa.client, villa.businessId, one.id, '2027-04-08', '2027-04-10')).status).toBe(201);

    const twice = await block(villa.client, villa.businessId, one.id, '2027-04-09', '2027-04-11', {
      reason: 'OWNER_USE',
    });
    expect(twice.status).toBe(409);
    expect(twice.body.message).toBe('Room 01 is already blocked for some of those nights.');

    expect(await ctx.prisma.roomBlock.count()).toBe(1);
  });

  it('answers a repeated submission with the block it made', async () => {
    const villa = await makeVilla();
    const requestKey = randomUUID();
    const body = { roomId: villa.rooms[0].id, start: '2027-05-01', end: '2027-05-03', reason: 'OWNER_USE', requestKey };

    const [first, second] = await Promise.all([
      villa.client.post(blocksOf(villa.businessId), body),
      villa.client.post(blocksOf(villa.businessId), body),
    ]);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.block.id).toBe(second.body.block.id);
    expect([first.body.duplicate, second.body.duplicate].sort()).toEqual([false, true]);
    expect(await ctx.prisma.roomBlock.count()).toBe(1);
  });

  it('lets exactly one of a block and a booking for the same nights through, however close', async () => {
    const villa = await makeVilla();
    const roomId = villa.rooms[0].id;

    for (let round = 0; round < 6; round += 1) {
      const arrival = `2027-06-${String(round * 4 + 1).padStart(2, '0')}`;
      const departure = `2027-06-${String(round * 4 + 3).padStart(2, '0')}`;

      const [blocked, booked] = await Promise.all([
        block(villa.client, villa.businessId, roomId, arrival, departure),
        book(villa.client, villa.businessId, roomId, arrival, departure),
      ]);

      expect([blocked.status, booked.status].sort(), `round ${round}`).toEqual([201, 409]);
    }

    expect((await ctx.prisma.roomBlock.count()) + (await ctx.prisma.booking.count())).toBe(6);
  });

  it('says what is wrong with a block, field by field', async () => {
    const villa = await makeVilla();
    const roomId = villa.rooms[0].id;
    const today = (await villa.client.get(`${bookingsOf(villa.businessId)}/calendar`)).body.today as string;
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

    const cases: [Record<string, unknown>, RegExp][] = [
      [{ start: yesterday, end: today }, /^start: a night that has already passed/],
      [{ start: '2027-07-05', end: '2027-07-05' }, /^end: must be at least one night/],
      [{ start: '2027-07-05', end: '2028-07-06' }, /^end: a room can be blocked for at most 366 nights/],
      [{ reason: 'OTHER' }, /^note: say what the room is blocked for/],
      [{ reason: 'OTHER', note: '   ' }, /^note: say what the room is blocked for/],
      [{ reason: 'HOLIDAY' }, /^reason: must be one of/],
      [{ note: 'x'.repeat(121) }, /^note: must be at most 120/],
      [{ start: '2027-02-30' }, /^start: /],
      [{ end: undefined }, /^end: /],
      [{ requestKey: 'abc' }, /^requestKey: /],
    ];

    for (const [change, message] of cases) {
      const response = await villa.client.post(blocksOf(villa.businessId), {
        roomId,
        start: '2027-07-05',
        end: '2027-07-07',
        reason: 'MAINTENANCE',
        requestKey: randomUUID(),
        ...change,
      });
      expect(response.status, JSON.stringify(change)).toBe(400);
      expect(response.body.message, JSON.stringify(change)).toMatch(message);
    }

    // Blocking from today is allowed: the room is not let tonight.
    const inTen = new Date(Date.parse(`${today}T00:00:00Z`) + 10 * 86_400_000).toISOString().slice(0, 10);
    expect((await block(villa.client, villa.businessId, roomId, today, inTen)).status).toBe(201);
    expect(await ctx.prisma.roomBlock.count()).toBe(1);
  });

  it('puts a room back on sale: a block to come is deleted, one under way ends today', async () => {
    const villa = await makeVilla();
    const roomId = villa.rooms[0].id;
    const today = (await villa.client.get(`${bookingsOf(villa.businessId)}/calendar`)).body.today as string;
    const day = (n: number) =>
      new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

    // To come: deleted outright, and the nights can be let again.
    const ahead = await block(villa.client, villa.businessId, roomId, day(5), day(8));
    const removed = await villa.client.del(`${blocksOf(villa.businessId)}/${ahead.body.block.id}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.outcome).toBe('deleted');
    expect(await ctx.prisma.roomBlock.count()).toBe(0);
    expect((await book(villa.client, villa.businessId, roomId, day(5), day(8))).status).toBe(201);

    // Pressed twice: the second finds nothing.
    const again = await villa.client.del(`${blocksOf(villa.businessId)}/${ahead.body.block.id}`);
    expect(again.status).toBe(404);

    // Under way since the day before yesterday: the past nights stay on record.
    const property = await ctx.prisma.property.findFirstOrThrow({ where: { businessId: villa.businessId } });
    const running = await ctx.prisma.roomBlock.create({
      data: {
        propertyId: property.id,
        roomId,
        startDate: new Date(`${day(-2)}T00:00:00Z`),
        endDate: new Date(`${day(3)}T00:00:00Z`),
        reason: 'MAINTENANCE',
        requestKey: randomUUID(),
      },
    });
    const ended = await villa.client.del(`${blocksOf(villa.businessId)}/${running.id}`);
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect(ended.body.outcome).toBe('ended');
    expect(ended.body.block).toMatchObject({ start: day(-2), end: today, nights: 2 });
    expect((await book(villa.client, villa.businessId, roomId, today, day(2))).status).toBe(201);

    // Already over: nothing to free.
    const over = await villa.client.del(`${blocksOf(villa.businessId)}/${running.id}`);
    expect(over.status).toBe(409);
    expect(over.body.message).toBe('This block is already over, so there is nothing to free.');

    const audit = await ctx.prisma.auditLog.findMany({
      where: { action: { startsWith: 'room_block.' } },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    expect(audit.map((entry) => entry.action)).toEqual([
      'room_block.created',
      'room_block.removed',
      'room_block.ended',
    ]);
  });

  it('lets Reception block and free a room, and nobody outside the villa', async () => {
    const villa = await makeVilla();
    const roomId = villa.rooms[0].id;
    const reception = await createVerifiedUser(ctx);
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, reception.email);
    expect((await reception.client.post('/invitations/accept', { token })).status).toBe(200);

    const made = await block(reception.client, villa.businessId, roomId, '2027-08-01', '2027-08-03');
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await reception.client.del(`${blocksOf(villa.businessId)}/${made.body.block.id}`)).status).toBe(200);

    const anonymous = createClient(ctx.baseUrl);
    expect((await block(anonymous, villa.businessId, roomId, '2027-08-01', '2027-08-03')).status).toBe(401);

    const other = await makeVilla(['Their Room']);
    // Their room, through my workspace: not mine to find.
    const theirs = await block(villa.client, villa.businessId, other.rooms[0].id, '2027-08-01', '2027-08-03');
    expect(theirs.status).toBe(404);
    // My room, through their workspace, and their workspace through my session.
    expect((await block(villa.client, other.businessId, other.rooms[0].id, '2027-08-01', '2027-08-03')).status).toBe(403);

    const kept = await block(villa.client, villa.businessId, roomId, '2027-08-10', '2027-08-12');
    expect((await other.client.del(`${blocksOf(other.businessId)}/${kept.body.block.id}`)).status).toBe(404);
    expect(await ctx.prisma.roomBlock.count()).toBe(1);

    const restaurant = await createOwnerWithBusiness(ctx, { name: 'Kitchen', type: 'RESTAURANT' });
    const none = await restaurant.client.post(blocksOf(restaurant.businessId), {
      roomId,
      start: '2027-08-01',
      end: '2027-08-03',
      reason: 'MAINTENANCE',
      requestKey: randomUUID(),
    });
    expect(none.status).toBe(404);
  });

  describe('channels', () => {
    function ics(...events: { uid: string; start: string; end: string }[]) {
      return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Fake Channel//EN',
        ...events.flatMap((event) => [
          'BEGIN:VEVENT',
          `UID:${event.uid}`,
          `DTSTART;VALUE=DATE:${event.start.replace(/-/g, '')}`,
          `DTEND;VALUE=DATE:${event.end.replace(/-/g, '')}`,
          'SUMMARY:Reserved',
          'END:VEVENT',
        ]),
        'END:VCALENDAR',
        '',
      ].join('\r\n');
    }

    const channelsOf = (businessId: string, roomId: string) =>
      `/businesses/${businessId}/rooms/${roomId}/channels`;

    it('closes blocked nights on every channel the room’s calendar is given to', async () => {
      const villa = await makeVilla();
      const roomId = villa.rooms[0].id;
      await block(villa.client, villa.businessId, roomId, '2027-09-10', '2027-09-12');

      const listed = await villa.client.get(channelsOf(villa.businessId, roomId));
      const path = new URL(listed.body.exportUrl).pathname.replace(/^\/api/, '');
      const body = await (await fetch(`${ctx.baseUrl}${path}`)).text();

      expect(body).toContain('DTSTART;VALUE=DATE:20270910');
      expect(body).toContain('DTEND;VALUE=DATE:20270912');
      expect(body).toContain('SUMMARY:Not available');
      expect(body).not.toContain('MAINTENANCE');
    });

    it('reports a channel reservation over blocked nights instead of importing it, and stays quiet about its own echo', async () => {
      const villa = await makeVilla();
      const roomId = villa.rooms[0].id;
      await block(villa.client, villa.businessId, roomId, '2027-09-10', '2027-09-14');

      calendars.set(
        '/airbnb.ics',
        ics(
          // The block, closed on Airbnb and listed back: not a clash.
          { uid: 'echo', start: '2027-09-10', end: '2027-09-14' },
          // A real guest over the last blocked night: a clash for the owner.
          { uid: 'guest', start: '2027-09-13', end: '2027-09-16' },
          // Clear of the block: imported.
          { uid: 'later', start: '2027-09-20', end: '2027-09-22' },
        ),
      );
      const added = await villa.client.post(channelsOf(villa.businessId, roomId), {
        channel: 'AIRBNB',
        url: `${channelBase}/airbnb.ics`,
      });
      expect(added.status, JSON.stringify(added.body)).toBe(201);

      expect(added.body.feed.conflicts).toEqual([
        { uid: 'guest', arrival: '2027-09-13', departure: '2027-09-16', summary: 'Reserved' },
      ]);
      const imported = await ctx.prisma.booking.findMany({ select: { externalUid: true } });
      expect(imported.map((row) => row.externalUid)).toEqual(['later']);
    });
  });
});
