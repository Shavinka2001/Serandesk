import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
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
 * The front desk day: who arrives, who leaves, and on which day.
 *
 * This is what the overview screen reads, so it is asserted through the HTTP
 * API over real sessions and real policies, with every case building its own
 * villas, people, rooms and stays from a truncated database. Nothing here
 * touches the rooms of a live villa.
 *
 * Almost every case names its day outright and books far in the future, so a
 * suite that happens to run at 23:50 in Colombo asserts the same thing as one
 * that runs at noon. The cases that are *about* today say so in their names,
 * and they are the only ones that read the clock at all.
 */
describe('the front desk day', () => {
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

  /** The day view, for a named day or for the property's own today. */
  const day = (businessId: string, date?: string) =>
    date === undefined
      ? `${bookings(businessId)}/day`
      : `${bookings(businessId)}/day?date=${encodeURIComponent(date)}`;

  /** A stay of the nights of 1 and 2 March, with the room free on the 3rd. */
  const MAR_1 = '2027-03-01';
  const MAR_2 = '2027-03-02';
  const MAR_3 = '2027-03-03';
  const MAR_4 = '2027-03-04';
  const MAR_6 = '2027-03-06';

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

  /** Writes one stay, failing loudly rather than leaving a silent gap. */
  async function book(
    client: Client,
    businessId: string,
    body: {
      roomId: string;
      guestName: string;
      arrival: string;
      departure: string;
      source?: string;
      channelReference?: string | null;
    },
  ) {
    const created = await client.post(bookings(businessId), {
      ...body,
      requestKey: randomUUID(),
    });

    if (created.status !== 201) {
      throw new Error(`booking failed: ${created.status} ${JSON.stringify(created.body)}`);
    }

    return created.body.booking as { id: string; roomId: string; roomName: string };
  }

  const names = (list: { guestName: string }[]) => list.map((entry) => entry.guestName);

  const roomNames = (list: { roomName: string }[]) => list.map((entry) => entry.roomName);

  /** Colombo's own today, worked out the way the villa's wall calendar does. */
  function colomboToday(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Colombo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  /** The day after a calendar date, in UTC so no zone can move it. */
  function dayAfter(date: string): string {
    const next = new Date(`${date}T00:00:00.000Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
  }

  // -------------------------------------------------------------------------

  describe('arrivals and departures of one day', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Day View Villa', ['Lagoon', 'Palm', 'Reef']);
    });

    it('puts a stay starting that day under arrivals and nowhere else', async () => {
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_3,
      });

      const response = await villa.client.get(day(villa.businessId, MAR_1));

      expect(response.status).toBe(200);
      expect(names(response.body.arrivals)).toEqual(['Nimali Perera']);
      expect(response.body.departures).toEqual([]);
    });

    it('puts a stay ending that day under departures and nowhere else', async () => {
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_3,
      });

      const response = await villa.client.get(day(villa.businessId, MAR_3));

      expect(response.status).toBe(200);
      expect(names(response.body.departures)).toEqual(['Nimali Perera']);
      expect(response.body.arrivals).toEqual([]);
    });

    it('lists a guest mid-stay as staying, and in neither of the other lists', async () => {
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_4,
      });

      // The 2nd and the 3rd are both nights of this stay. Nobody arrives or
      // leaves, but the guest is in the villa and the desk needs to see them.
      for (const date of [MAR_2, MAR_3]) {
        const response = await villa.client.get(day(villa.businessId, date));
        expect(response.body.arrivals).toEqual([]);
        expect(response.body.departures).toEqual([]);
        expect(names(response.body.staying)).toEqual(['Nimali Perera']);
      }

      // On the first and last day the stay is an arrival or a departure, and
      // is not counted as staying too.
      const first = await villa.client.get(day(villa.businessId, MAR_1));
      expect(first.body.staying).toEqual([]);
      const last = await villa.client.get(day(villa.businessId, MAR_4));
      expect(last.body.staying).toEqual([]);
    });

    it('leaves a cancelled stay out of the staying list', async () => {
      const booking = await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Gone Away',
        arrival: MAR_1,
        departure: MAR_4,
      });
      const cancelled = await villa.client.post(
        `/businesses/${villa.businessId}/bookings/${booking.id}/cancel`,
      );
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

      const response = await villa.client.get(day(villa.businessId, MAR_2));
      expect(response.body.staying).toEqual([]);
    });

    it('carries the guest, the room and the source on every entry', async () => {
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[1].id,
        guestName: 'Mika Toivonen',
        arrival: MAR_1,
        departure: MAR_3,
        source: 'AIRBNB',
        channelReference: 'HMABC123',
      });

      const response = await villa.client.get(day(villa.businessId, MAR_1));
      const [arrival] = response.body.arrivals;

      expect(arrival.guestName).toBe('Mika Toivonen');
      expect(arrival.roomId).toBe(villa.rooms[1].id);
      expect(arrival.roomName).toBe('Palm');
      expect(arrival.source).toBe('AIRBNB');
      expect(arrival.channelReference).toBe('HMABC123');
      expect(arrival.nights).toBe(2);
    });

    it('records a desk booking as direct on the day view too', async () => {
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Walk In',
        arrival: MAR_1,
        departure: MAR_3,
      });

      const response = await villa.client.get(day(villa.businessId, MAR_1));

      expect(response.body.arrivals[0].source).toBe('DIRECT');
      expect(response.body.arrivals[0].channelReference).toBeNull();
    });

    it('answers a day with nothing on it as an empty day, not a failure', async () => {
      const response = await villa.client.get(day(villa.businessId, MAR_6));

      expect(response.status).toBe(200);
      expect(response.body.date).toBe(MAR_6);
      expect(response.body.arrivals).toEqual([]);
      expect(response.body.departures).toEqual([]);
      expect(response.body.staying).toEqual([]);
    });

    it('orders both lists by room, so a turnover reads as one room', async () => {
      // Written out of order on purpose: Reef first, then Lagoon, then Palm.
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[2].id,
        guestName: 'Third Written',
        arrival: MAR_1,
        departure: MAR_3,
      });
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'First Written',
        arrival: MAR_1,
        departure: MAR_3,
      });
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[1].id,
        guestName: 'Second Written',
        arrival: MAR_1,
        departure: MAR_3,
      });

      const arrivals = await villa.client.get(day(villa.businessId, MAR_1));
      expect(roomNames(arrivals.body.arrivals)).toEqual(['Lagoon', 'Palm', 'Reef']);

      const departures = await villa.client.get(day(villa.businessId, MAR_3));
      expect(roomNames(departures.body.departures)).toEqual(['Lagoon', 'Palm', 'Reef']);
    });

    it('reports the property time zone beside the day it answered', async () => {
      const response = await villa.client.get(day(villa.businessId, MAR_1));

      expect(response.body.timezone).toBe('Asia/Colombo');
      expect(response.body.date).toBe(MAR_1);
      expect(response.body.today).toBe(colomboToday());
    });
  });

  // -------------------------------------------------------------------------

  describe('a same-day turnover of one room', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Turnover Villa', ['Lagoon']);

      // One guest out on the 3rd and another in on the 3rd, in the one room
      // this villa has. The half-open date range is what allows it.
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Leaving Guest',
        arrival: MAR_1,
        departure: MAR_3,
      });
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Arriving Guest',
        arrival: MAR_3,
        departure: MAR_6,
      });
    });

    it('shows both guests, each in its own list', async () => {
      const response = await villa.client.get(day(villa.businessId, MAR_3));

      expect(response.status).toBe(200);
      expect(names(response.body.departures)).toEqual(['Leaving Guest']);
      expect(names(response.body.arrivals)).toEqual(['Arriving Guest']);
    });

    it('names the same room on both sides, so the turnover is visible', async () => {
      const response = await villa.client.get(day(villa.businessId, MAR_3));

      const departing = response.body.departures[0];
      const arriving = response.body.arrivals[0];

      expect(departing.roomId).toBe(villa.rooms[0].id);
      expect(arriving.roomId).toBe(departing.roomId);
      expect(departing.roomName).toBe('Lagoon');
      expect(arriving.roomName).toBe('Lagoon');
    });

    it('counts neither stay twice', async () => {
      const response = await villa.client.get(day(villa.businessId, MAR_3));

      expect(response.body.arrivals).toHaveLength(1);
      expect(response.body.departures).toHaveLength(1);
      expect(response.body.staying).toEqual([]);

      const ids = [...response.body.arrivals, ...response.body.departures].map(
        (entry: { id: string }) => entry.id,
      );
      expect(new Set(ids).size).toBe(2);
    });

    it('shows each guest on their own day as well', async () => {
      const first = await villa.client.get(day(villa.businessId, MAR_1));
      expect(names(first.body.arrivals)).toEqual(['Leaving Guest']);
      expect(first.body.departures).toEqual([]);

      const last = await villa.client.get(day(villa.businessId, MAR_6));
      expect(names(last.body.departures)).toEqual(['Arriving Guest']);
      expect(last.body.arrivals).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------

  describe('today and tomorrow on the villa calendar', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Colombo Villa', ['Lagoon', 'Palm']);
    });

    it('defaults to today in Asia/Colombo when no day is asked for', async () => {
      const response = await villa.client.get(day(villa.businessId));

      expect(response.status).toBe(200);
      expect(response.body.date).toBe(colomboToday());
      expect(response.body.date).toBe(response.body.today);
    });

    it('agrees with the upcoming list about what today is', async () => {
      const upcoming = await villa.client.get(bookings(villa.businessId));
      const today = await villa.client.get(day(villa.businessId));

      expect(today.body.today).toBe(upcoming.body.today);
      expect(today.body.timezone).toBe(upcoming.body.timezone);
    });

    it('keeps tomorrow arrivals off today, and today departures off tomorrow', async () => {
      // The server's own today, so this does not depend on where the test
      // process thinks it is standing.
      const listed = await villa.client.get(day(villa.businessId));
      const today = listed.body.today as string;
      const tomorrow = dayAfter(today);
      const afterThat = dayAfter(tomorrow);

      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Here Today',
        arrival: today,
        departure: tomorrow,
      });
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[1].id,
        guestName: 'Here Tomorrow',
        arrival: tomorrow,
        departure: afterThat,
      });

      const todayView = await villa.client.get(day(villa.businessId, today));
      const tomorrowView = await villa.client.get(day(villa.businessId, tomorrow));

      expect(names(todayView.body.arrivals)).toEqual(['Here Today']);
      expect(todayView.body.departures).toEqual([]);

      // The stay that arrived today leaves tomorrow, and the next one arrives
      // tomorrow: this is exactly the pair the desk is handed at midnight.
      expect(names(tomorrowView.body.arrivals)).toEqual(['Here Tomorrow']);
      expect(names(tomorrowView.body.departures)).toEqual(['Here Today']);
    });

    it('moves a stay from tomorrow to today when the day asked for moves on', async () => {
      // The rollover as the desk experiences it: one booking, read first as
      // tomorrow's arrival and then as today's, with nothing re-entered. What
      // makes the day turn over at midnight in Colombo rather than in UTC is
      // `todayInZone`, which has frozen-clock tests of its own beside it.
      const listed = await villa.client.get(day(villa.businessId));
      const today = listed.body.today as string;
      const tomorrow = dayAfter(today);

      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Tomorrow Becomes Today',
        arrival: tomorrow,
        departure: dayAfter(tomorrow),
      });

      const before = await villa.client.get(day(villa.businessId, today));
      expect(before.body.arrivals).toEqual([]);

      const after = await villa.client.get(day(villa.businessId, tomorrow));
      expect(names(after.body.arrivals)).toEqual(['Tomorrow Becomes Today']);
    });
  });

  // -------------------------------------------------------------------------

  describe('two villas', () => {
    let first: Awaited<ReturnType<typeof makeVilla>>;
    let second: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      first = await makeVilla('First Villa', ['Lagoon']);
      second = await makeVilla('Second Villa', ['Lagoon']);

      // The same day and the same room name, at two different properties.
      await book(first.client, first.businessId, {
        roomId: first.rooms[0].id,
        guestName: 'First Villa Guest',
        arrival: MAR_1,
        departure: MAR_3,
      });
      await book(second.client, second.businessId, {
        roomId: second.rooms[0].id,
        guestName: 'Second Villa Guest',
        arrival: MAR_1,
        departure: MAR_3,
      });
    });

    it('shows each villa only its own arrivals', async () => {
      const firstDay = await first.client.get(day(first.businessId, MAR_1));
      const secondDay = await second.client.get(day(second.businessId, MAR_1));

      expect(names(firstDay.body.arrivals)).toEqual(['First Villa Guest']);
      expect(names(secondDay.body.arrivals)).toEqual(['Second Villa Guest']);
    });

    it('shows each villa only its own departures', async () => {
      const firstDay = await first.client.get(day(first.businessId, MAR_3));
      const secondDay = await second.client.get(day(second.businessId, MAR_3));

      expect(names(firstDay.body.departures)).toEqual(['First Villa Guest']);
      expect(names(secondDay.body.departures)).toEqual(['Second Villa Guest']);
    });

    it('refuses to read the other villa day, and leaks no guest in doing so', async () => {
      const refused = await first.client.get(day(second.businessId, MAR_1));

      expect(refused.status).toBe(403);
      expect(JSON.stringify(refused.body)).not.toContain('Second Villa Guest');
    });

    it('refuses the day to somebody signed in with no membership at all', async () => {
      const stranger = await createVerifiedUser(ctx, { email: uniqueEmail('stranger') });
      const refused = await stranger.client.get(day(first.businessId, MAR_1));

      expect(refused.status).toBe(403);
    });

    it('refuses the day to a caller with no session', async () => {
      const anonymous = await createVerifiedUser(ctx, { email: uniqueEmail('signed-out') });
      await anonymous.client.post('/auth/sign-out');

      const refused = await anonymous.client.get(day(first.businessId, MAR_1));
      expect(refused.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------

  describe('access', () => {
    it('lets Reception read the day, which is its own shift', async () => {
      const villa = await makeVilla('Reception Villa', ['Lagoon']);
      await book(villa.client, villa.businessId, {
        roomId: villa.rooms[0].id,
        guestName: 'Nimali Perera',
        arrival: MAR_1,
        departure: MAR_3,
      });

      const email = uniqueEmail('reception');
      const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
      const receptionist = await createVerifiedUser(ctx, { email });
      const accepted = await receptionist.client.post('/invitations/accept', { token });
      expect(accepted.status).toBe(200);

      const response = await receptionist.client.get(day(villa.businessId, MAR_1));

      expect(response.status).toBe(200);
      expect(names(response.body.arrivals)).toEqual(['Nimali Perera']);
    });

    it('answers a restaurant workspace with 404, the same as its bookings do', async () => {
      const restaurant = await createOwnerWithBusiness(ctx, {
        name: 'Hiriketiya Kitchen',
        type: 'RESTAURANT',
      });

      const response = await restaurant.client.get(day(restaurant.businessId, MAR_1));
      expect(response.status).toBe(404);
    });
  });

  // -------------------------------------------------------------------------

  describe('a day that is not a day', () => {
    let villa: Awaited<ReturnType<typeof makeVilla>>;

    beforeEach(async () => {
      villa = await makeVilla('Validation Villa', ['Lagoon']);
    });

    it('refuses a date that is not a date rather than quietly showing today', async () => {
      const refused = await villa.client.get(day(villa.businessId, 'tomorrow'));

      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain('date');
    });

    it('refuses the 30th of February', async () => {
      const refused = await villa.client.get(day(villa.businessId, '2027-02-30'));
      expect(refused.status).toBe(400);
    });

    it('treats an empty date parameter as no date at all', async () => {
      const response = await villa.client.get(day(villa.businessId, ''));

      expect(response.status).toBe(200);
      expect(response.body.date).toBe(response.body.today);
    });
  });
});
