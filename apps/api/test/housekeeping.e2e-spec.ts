import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  resetDatabase,
  startTestApp,
  tokenFromMail,
  type Client,
  type TestApp,
} from './harness.js';

/**
 * Housekeeping: whether each room is ready. A check-out makes a room dirty;
 * people move it to cleaning and clean, and may leave a note. The board says
 * what today means for each room without naming a guest, and the
 * Housekeeping role reads it and nothing about the guests.
 */
describe('housekeeping', () => {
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

  const checkInForm = {
    fullName: 'Anna Müller',
    nationality: 'DE',
    documentType: 'PASSPORT',
    documentNumber: 'C01X00T47',
    adults: 2,
    children: 0,
    companions: [],
  };

  async function makeVilla(roomNames = ['Room 01', 'Room 02', 'Room 03', 'Room 04']) {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Tidy Villa', type: 'VILLA' });
    const rooms: { id: string; name: string }[] = [];
    for (const name of roomNames) {
      const created = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name });
      expect(created.status).toBe(201);
      rooms.push(created.body.room);
    }
    const board = `/businesses/${owner.businessId}/housekeeping`;
    const roomPath = (roomId: string) => `${board}/rooms/${roomId}`;
    const bookings = `/businesses/${owner.businessId}/bookings`;
    const book = async (roomId: string, arrival: string, departure: string, guestName = 'Asha Perera') => {
      const created = await owner.client.post(bookings, {
        roomId,
        guestName,
        arrival,
        departure,
        requestKey: randomUUID(),
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      return created.body.booking as { id: string };
    };
    const stay = (bookingId: string) => `${bookings}/${bookingId}`;
    /** Checked in, with the room charge paid, ready to leave. */
    const inHouse = async (roomId: string, arrival: string, departure: string) => {
      const past = arrival < day(0);
      // A stay that began before today is booked from today, checked in,
      // and moved back in the table: the API books and checks in from today.
      const booking = past ? await book(roomId, day(0), day(1)) : await book(roomId, arrival, departure);
      const checkedIn = await owner.client.put(`${stay(booking.id)}/check-in`, checkInForm);
      expect(checkedIn.status, JSON.stringify(checkedIn.body)).toBe(200);
      if (past) {
        await ctx.prisma.booking.update({
          where: { id: booking.id },
          data: {
            arrivalDate: new Date(`${arrival}T00:00:00.000Z`),
            departureDate: new Date(`${departure}T00:00:00.000Z`),
          },
        });
      }
      expect(
        (
          await owner.client.put(`${stay(booking.id)}/bill/room`, {
            amount: '10000',
            currency: 'LKR',
            collectedBy: 'VILLA',
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await owner.client.post(`${stay(booking.id)}/bill/payments`, {
            amount: '10000',
            method: 'CASH',
            requestKey: randomUUID(),
          })
        ).status,
      ).toBe(201);
      return booking;
    };
    const checkOut = async (bookingId: string) => {
      const out = await owner.client.post(`${stay(bookingId)}/check-out`, { expectedDue: 0 });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
    };
    const read = async (client: Client = owner.client) => {
      const response = await client.get(board);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body.board as {
        today: string;
        timezone: string;
        rooms: Record<string, unknown>[];
      };
    };
    const roomOf = async (roomId: string, client?: Client) =>
      (await read(client)).rooms.find((room) => room.id === roomId)!;
    return { ...owner, rooms, board, roomPath, book, stay, inHouse, checkOut, read, roomOf };
  }

  async function join(
    villa: { client: Client; businessId: string },
    role: 'RECEPTION' | 'HOUSEKEEPING',
    name = 'Nimal Silva',
  ) {
    const member = await createVerifiedUser(ctx, { name });
    const invited = await villa.client.post(`/businesses/${villa.businessId}/team/invitations`, {
      email: member.email,
      role,
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    const token = tokenFromMail(ctx.mail, member.email, 'invite');
    const accepted = await member.client.post('/invitations/accept', { token });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    return member;
  }

  // -------------------------------------------------------------------------

  it('starts every room clean, in the order the rooms were added', async () => {
    const villa = await makeVilla();
    const board = await villa.read();

    expect(board.today).toBe(day(0));
    expect(board.timezone).toBe('Asia/Colombo');
    expect(board.rooms.map((room) => room.name)).toEqual(['Room 01', 'Room 02', 'Room 03', 'Room 04']);
    expect(board.rooms[0]).toEqual({
      id: villa.rooms[0].id,
      name: 'Room 01',
      status: 'CLEAN',
      changedAt: null,
      changedBy: null,
      note: null,
      leaving: null,
      arriving: null,
      occupied: false,
      staying: false,
      blocked: null,
      nextArrival: null,
    });
  });

  it('says what today means for each room, and names no guest', async () => {
    const villa = await makeVilla();
    const [one, two, three, four] = villa.rooms;

    // Room 01: a guest leaving today, still in; another arriving today.
    const leaving = await villa.inHouse(one.id, day(-2), day(0));
    await villa.book(one.id, day(0), day(3), 'Next Guest');
    // Room 02: a guest in the house for two more nights.
    await villa.inHouse(two.id, day(0), day(2));
    // Room 03: blocked from today; a guest comes later.
    expect(
      (
        await villa.client.post(`/businesses/${villa.businessId}/room-blocks`, {
          roomId: three.id,
          start: day(0),
          end: day(2),
          reason: 'MAINTENANCE',
          requestKey: randomUUID(),
        })
      ).status,
    ).toBe(201);
    await villa.book(three.id, day(5), day(7));
    await villa.book(three.id, day(9), day(10));

    let board = await villa.read();
    const byName = (name: string) => board.rooms.find((room) => room.name === name)!;
    expect(byName('Room 01')).toMatchObject({
      leaving: { checkedOut: false, at: null },
      arriving: { checkedIn: false },
      occupied: true,
      staying: false,
    });
    expect(byName('Room 02')).toMatchObject({
      leaving: null,
      arriving: { checkedIn: true },
      occupied: true,
      staying: true,
    });
    expect(byName('Room 03')).toMatchObject({
      blocked: { reason: 'MAINTENANCE', end: day(2) },
      nextArrival: day(5),
      occupied: false,
    });
    expect(byName('Room 04')).toMatchObject({ leaving: null, arriving: null, blocked: null });
    expect(JSON.stringify(board)).not.toMatch(/Asha|Next Guest|Anna/);

    // The guest leaves: the room is dirty, said by whom and when.
    await villa.checkOut(leaving.id);
    board = await villa.read();
    const room = byName('Room 01');
    expect(room).toMatchObject({
      status: 'DIRTY',
      changedBy: 'Test Person',
      leaving: { checkedOut: true },
      occupied: false,
    });
    expect(Date.parse(room.changedAt as string)).toBeGreaterThan(Date.now() - 60_000);
    expect((room.leaving as { at: string }).at).toEqual(expect.any(String));
    expect(byName('Room 04').status).toBe('CLEAN');
    expect(four.id).toBeTruthy();
  });

  it('moves a room along, refuses a change someone beat them to, and keeps a note', async () => {
    const villa = await makeVilla();
    const [one, two] = villa.rooms;
    const housekeeper = await join(villa, 'HOUSEKEEPING', 'Kumari Dias');

    const dirty = await villa.client.patch(villa.roomPath(one.id), { status: 'DIRTY' });
    expect(dirty.status, JSON.stringify(dirty.body)).toBe(200);
    expect(dirty.body.changed).toBe(true);
    expect(dirty.body.board.rooms[0]).toMatchObject({ status: 'DIRTY', changedBy: 'Test Person' });

    // Housekeeping starts and finishes.
    const started = await housekeeper.client.patch(villa.roomPath(one.id), {
      status: 'CLEANING',
      from: 'DIRTY',
    });
    expect(started.status).toBe(200);
    expect(started.body.board.rooms[0]).toMatchObject({ status: 'CLEANING', changedBy: 'Kumari Dias' });

    // The desk, looking at an old screen, tries to start it too: told who did.
    const late = await villa.client.patch(villa.roomPath(one.id), { status: 'CLEANING', from: 'DIRTY' });
    expect(late.status).toBe(200);
    expect(late.body.changed).toBe(false);

    const done = await housekeeper.client.patch(villa.roomPath(one.id), { status: 'CLEAN', from: 'CLEANING' });
    expect(done.body.board.rooms[0].status).toBe('CLEAN');

    const stale = await villa.client.patch(villa.roomPath(one.id), { status: 'CLEANING', from: 'DIRTY' });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toMatch(/^Room 01 is already clean\. Kumari Dias marked it so at \d\d:\d\d\.$/);

    // Same status again, no `from`: nothing to do.
    const again = await housekeeper.client.patch(villa.roomPath(one.id), { status: 'CLEAN' });
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);

    // Notes: trimmed, kept through a status change, cleared by "" or null.
    const noted = await housekeeper.client.patch(villa.roomPath(two.id), { note: '  AC remote missing  ' });
    expect(noted.status).toBe(200);
    expect(noted.body.board.rooms[1]).toMatchObject({ note: 'AC remote missing', status: 'CLEAN', changedAt: null });
    const both = await housekeeper.client.patch(villa.roomPath(two.id), { status: 'DIRTY' });
    expect(both.body.board.rooms[1]).toMatchObject({ note: 'AC remote missing', status: 'DIRTY' });
    expect((await villa.client.patch(villa.roomPath(two.id), { note: '' })).body.board.rooms[1].note).toBeNull();
    await villa.client.patch(villa.roomPath(two.id), { note: 'Towels' });
    expect((await villa.client.patch(villa.roomPath(two.id), { note: null })).body.board.rooms[1].note).toBeNull();

    const long = await villa.client.patch(villa.roomPath(two.id), { note: 'x'.repeat(201) });
    expect(long.status).toBe(400);
    expect(long.body.errors).toEqual({ note: 'Keep the note to 200 characters; this one is 201.' });

    // What is not a change is refused, and nothing is written.
    for (const body of [
      {},
      { status: 'SPARKLING' },
      { status: 'clean' },
      { from: 'DIRTY' },
      { note: 42 },
      { status: 'CLEAN', from: 'NOPE' },
    ]) {
      expect((await villa.client.patch(villa.roomPath(two.id), body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await villa.client.patch(`${villa.board}/rooms/not-a-room`, { status: 'CLEAN' })).status).toBe(400);
    expect((await villa.client.patch(villa.roomPath(randomUUID()), { status: 'CLEAN' })).status).toBe(404);

    // Every move is on record, with who and from what.
    const moves = await ctx.prisma.auditLog.findMany({
      where: { action: 'room.housekeeping_changed', businessId: villa.businessId },
      orderBy: { createdAt: 'asc' },
      select: { metadata: true, actorUserId: true },
    });
    expect(moves.map((row) => row.metadata)).toEqual([
      { roomId: one.id, from: 'CLEAN', to: 'DIRTY' },
      { roomId: one.id, from: 'DIRTY', to: 'CLEANING' },
      { roomId: one.id, from: 'CLEANING', to: 'CLEAN' },
      { roomId: two.id, from: 'CLEAN', to: 'DIRTY' },
    ]);
    expect(moves[1].actorUserId).toBe(housekeeper.userId);
    expect(
      await ctx.prisma.auditLog.count({ where: { action: 'room.housekeeping_note', businessId: villa.businessId } }),
    ).toBe(4);
  });

  it('keeps another villa’s rooms out of reach', async () => {
    const villa = await makeVilla();
    const other = await createOwnerWithBusiness(ctx, { name: 'Other Villa', type: 'VILLA' });
    const theirs = await other.client.post(`/businesses/${other.businessId}/rooms`, { name: 'Theirs' });

    // Their room through my workspace: not found, and untouched.
    expect((await villa.client.patch(villa.roomPath(theirs.body.room.id), { status: 'DIRTY' })).status).toBe(404);
    expect((await ctx.prisma.room.findUniqueOrThrow({ where: { id: theirs.body.room.id } })).housekeepingStatus).toBe(
      'CLEAN',
    );
    // My workspace through their session: refused.
    expect((await other.client.get(villa.board)).status).toBe(403);

    const restaurant = await createOwnerWithBusiness(ctx, { name: 'Cafe', type: 'RESTAURANT' });
    expect((await restaurant.client.get(`/businesses/${restaurant.businessId}/housekeeping`)).status).toBe(404);
    const cook = await createVerifiedUser(ctx);
    const refused = await restaurant.client.post(`/businesses/${restaurant.businessId}/team/invitations`, {
      email: cook.email,
      role: 'HOUSEKEEPING',
    });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe('Housekeeping is for a villa: this workspace has no rooms.');

    const anonymous = createClient(ctx.baseUrl);
    expect((await anonymous.get(villa.board)).status).toBe(401);
    expect((await anonymous.patch(villa.roomPath(villa.rooms[0].id), { status: 'DIRTY' })).status).toBe(401);
  });

  it('gives Housekeeping the board and the rooms, and nothing about the guests', async () => {
    const villa = await makeVilla();
    const booking = await villa.inHouse(villa.rooms[0].id, day(0), day(2));
    const housekeeper = await join(villa, 'HOUSEKEEPING', 'Kumari Dias');
    const reception = await join(villa, 'RECEPTION', 'Desk Person');
    const base = `/businesses/${villa.businessId}`;

    // The workspace opens, with its role, and the rooms list.
    const workspace = await housekeeper.client.get(base);
    expect(workspace.status).toBe(200);
    expect(workspace.body.role).toBe('HOUSEKEEPING');
    expect((await housekeeper.client.get(`${base}/rooms`)).status).toBe(200);
    expect((await housekeeper.client.get(villa.board)).status).toBe(200);
    expect((await reception.client.get(villa.board)).status).toBe(200);
    expect(
      (await reception.client.patch(villa.roomPath(villa.rooms[1].id), { status: 'DIRTY' })).status,
    ).toBe(200);

    // Everything that names a guest, or what they owe, is refused.
    const stay = villa.stay(booking.id);
    for (const path of [
      `${base}/bookings`,
      `${base}/bookings/day`,
      `${base}/bookings/calendar`,
      `${base}/bookings/availability?arrival=${day(3)}&departure=${day(4)}`,
      `${stay}/check-in`,
      `${stay}/check-out`,
      `${stay}/bill`,
      `${stay}/messages`,
      `${base}/message-templates`,
      `${base}/room-prices`,
      `${base}/menu`,
      `${base}/exchange-rate`,
      `${base}/team`,
    ]) {
      expect((await housekeeper.client.get(path)).status, path).toBe(403);
    }
    for (const [method, path, body] of [
      ['post', `${base}/bookings`, { roomId: villa.rooms[2].id, guestName: 'X', arrival: day(3), departure: day(4), requestKey: randomUUID() }],
      ['patch', stay, { guestName: 'Changed' }],
      ['post', `${stay}/cancel`, {}],
      ['post', `${base}/room-blocks`, { roomId: villa.rooms[2].id, start: day(3), end: day(4), reason: 'OTHER', requestKey: randomUUID() }],
      ['post', `${base}/rooms`, { name: 'Room 99' }],
      ['post', `${base}/team/invitations`, { email: 'x@example.com', role: 'RECEPTION' }],
    ] as const) {
      const response = await (housekeeper.client[method] as (p: string, b: unknown) => Promise<{ status: number }>)(
        path,
        body,
      );
      expect(response.status, `${method} ${path}`).toBe(403);
    }

    // The team list says what they are.
    const team = await villa.client.get(`${base}/team`);
    expect(team.body.members.map((member: { role: string }) => member.role).sort()).toEqual([
      'HOUSEKEEPING',
      'OWNER',
      'RECEPTION',
    ]);
    // An Owner can only be made at sign-up, never by invitation.
    const owner = await villa.client.post(`${base}/team/invitations`, { email: 'boss@example.com', role: 'OWNER' });
    expect(owner.status).toBe(400);
  });
});
