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
 * Guest check-out.
 *
 * Stays are placed around today in Asia/Colombo, the zone the API answers
 * "today" in, because check-in - which check-out needs - is held to the
 * stay's own days.
 */
describe('guest check-out', () => {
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

  const stayPath = (businessId: string, bookingId: string) =>
    `/businesses/${businessId}/bookings/${bookingId}`;

  const checkInForm = {
    fullName: 'Anna Müller',
    nationality: 'DE',
    documentType: 'PASSPORT',
    documentNumber: 'C01X00T47',
    adults: 2,
    children: 0,
    companions: [],
  };

  async function makeVilla(name = 'Check-out Villa') {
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
    options: { arrival?: string; departure?: string; source?: string } = {},
  ) {
    const response = await client.post(`/businesses/${businessId}/bookings`, {
      roomId,
      guestName: 'Anna',
      arrival: options.arrival ?? day(0),
      departure: options.departure ?? day(1),
      source: options.source ?? 'DIRECT',
      requestKey: randomUUID(),
    });
    expect(response.status).toBe(201);
    return response.body.booking as { id: string };
  }

  /** A guest in house, with a room charge of LKR 10,000 on the bill. */
  async function inHouse(villa: Awaited<ReturnType<typeof makeVilla>>, options = {}) {
    const booking = await book(villa.client, villa.businessId, villa.roomId, options);
    const path = stayPath(villa.businessId, booking.id);
    const checkedIn = await villa.client.put(`${path}/check-in`, checkInForm);
    expect(checkedIn.status).toBe(200);
    const room = await villa.client.put(`${path}/bill/room`, {
      amount: '10000',
      currency: 'LKR',
      collectedBy: 'VILLA',
    });
    expect(room.status).toBe(200);
    return { booking, path };
  }

  async function pay(client: Client, path: string, amount: string) {
    const paid = await client.post(`${path}/bill/payments`, {
      amount,
      method: 'CASH',
      requestKey: randomUUID(),
    });
    expect(paid.status).toBe(201);
    return paid.body.bill;
  }

  async function auditCount(action: string) {
    return ctx.prisma.auditLog.count({ where: { action } });
  }

  describe('checking out', () => {
    it('checks out a guest who paid in full, finalising the bill with it', async () => {
      const villa = await makeVilla();
      const { booking, path } = await inHouse(villa);
      await pay(villa.client, path, '10000');

      const before = await villa.client.get(`${path}/check-out`);
      expect(before.status).toBe(200);
      expect(before.body.checkOut).toBeNull();
      expect(before.body.bill.totals.due).toBe(0);
      expect(before.body.bill.status).toBe('OPEN');

      const response = await villa.client.post(`${path}/check-out`, { expectedDue: 0 });

      expect(response.status).toBe(200);
      expect(response.body.alreadyCheckedOut).toBe(false);
      expect(response.body.checkOut).toMatchObject({
        balanceDue: 0,
        balanceNote: null,
        checkedOutBy: { id: villa.userId },
      });
      expect(response.body.bill.status).toBe('FINAL');
      expect(response.body.bill.invoiceNumber).toMatch(/^INV-\d{4}-0001$/);
      expect(response.body.booking.checkedOutAt).toBeTruthy();

      // The departure list shows the guest as gone.
      const dayView = await villa.client.get(
        `/businesses/${villa.businessId}/bookings/day?date=${day(1)}`,
      );
      expect(dayView.body.departures[0]).toMatchObject({ id: booking.id });
      expect(dayView.body.departures[0].checkedOutAt).toBeTruthy();

      expect(await auditCount('booking.checked_out')).toBe(1);
      expect(await auditCount('bill.finalized')).toBe(1);
    });

    it('works for Reception', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');

      const email = uniqueEmail('reception');
      const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
      const reception = await createVerifiedUser(ctx, { email });
      await reception.client.post('/invitations/accept', { token });

      const response = await reception.client.post(`${path}/check-out`, {});
      expect(response.status).toBe(200);
      expect(response.body.checkOut.checkedOutBy.id).toBe(reception.userId);
    });

    it('checks out a stay whose room charge a channel collected, with nothing owed', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId, { source: 'AIRBNB' });
      const path = stayPath(villa.businessId, booking.id);
      await villa.client.put(`${path}/check-in`, checkInForm);

      const response = await villa.client.post(`${path}/check-out`, {});
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.checkOut.balanceDue).toBe(0);
      expect(response.body.bill.status).toBe('FINAL');
    });

    it('allows an early departure and keeps the stay’s dates as booked', async () => {
      const villa = await makeVilla();
      const { booking, path } = await inHouse(villa, { departure: day(3) });
      await pay(villa.client, path, '10000');

      const response = await villa.client.post(`${path}/check-out`, {});
      expect(response.status).toBe(200);
      expect(response.body.booking.departure).toBe(day(3));

      const entry = await ctx.prisma.auditLog.findFirst({ where: { action: 'booking.checked_out' } });
      expect(entry?.metadata).toMatchObject({ bookingId: booking.id, early: true });
    });
  });

  describe('money left owing', () => {
    it('refuses a balance without a note, and changes nothing', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '4000');

      const response = await villa.client.post(`${path}/check-out`, {});

      expect(response.status).toBe(400);
      expect(response.body.errors.balanceNote).toContain('LKR 6,000.00');

      const bill = await villa.client.get(`${path}/bill`);
      expect(bill.body.bill.status).toBe('OPEN');
      expect(bill.body.bill.invoiceNumber).toBeNull();
      expect(await ctx.prisma.guestCheckOut.count()).toBe(0);
    });

    it('treats a blank note as no note', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);

      const response = await villa.client.post(`${path}/check-out`, { balanceNote: '   ' });
      expect(response.status).toBe(400);
      expect(response.body.errors.balanceNote).toBeTruthy();
    });

    it('checks out with a note, keeps what was owed, and still takes payments after', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '4000');

      const response = await villa.client.post(`${path}/check-out`, {
        balanceNote: '  Paying   by bank transfer on Monday ',
        expectedDue: 600000,
      });

      expect(response.status).toBe(200);
      expect(response.body.checkOut).toMatchObject({
        balanceDue: 600000,
        balanceNote: 'Paying by bank transfer on Monday',
      });
      expect(response.body.bill.status).toBe('FINAL');

      // The guest pays later: a final bill still takes the payment.
      const later = await pay(villa.client, path, '6000');
      expect(later.totals.due).toBe(0);

      // The record keeps what was owed when the guest left.
      const read = await villa.client.get(`${path}/check-out`);
      expect(read.body.checkOut.balanceDue).toBe(600000);
      expect(read.body.bill.totals.due).toBe(0);
    });

    it('refuses a note that is too long', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);

      const response = await villa.client.post(`${path}/check-out`, { balanceNote: 'x'.repeat(201) });
      expect(response.status).toBe(400);
      expect(response.body.errors.balanceNote).toContain('200');
    });

    it('refuses a guest who paid more than the bill', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');
      await villa.client.post(`${path}/bill/finalize`);
      await villa.client.post(`${path}/bill/reopen`);
      await villa.client.put(`${path}/bill/room`, { amount: '8000' });

      const response = await villa.client.post(`${path}/check-out`, {});

      expect(response.status).toBe(409);
      expect(response.body.message).toContain('LKR 2,000.00 more');
      expect(await ctx.prisma.guestCheckOut.count()).toBe(0);
    });
  });

  describe('what the bill must say first', () => {
    it('refuses a bill with no room charge, and does not finalise it', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);
      const path = stayPath(villa.businessId, booking.id);
      await villa.client.put(`${path}/check-in`, checkInForm);

      const response = await villa.client.post(`${path}/check-out`, {});

      expect(response.status).toBe(409);
      expect(response.body.message).toBe('Enter the room charge before finalising the bill.');
      const bill = await villa.client.get(`${path}/bill`);
      expect(bill.body.bill.status).toBe('OPEN');
    });

    it('refuses a balance that changed since the sheet was opened', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');

      // Somebody adds a drink at the bar while the desk has the sheet open.
      await villa.client.post(`${path}/bill/lines`, {
        description: 'Coconut',
        unitPrice: '500',
        requestKey: randomUUID(),
      });

      const response = await villa.client.post(`${path}/check-out`, { expectedDue: 0 });

      expect(response.status).toBe(409);
      expect(response.body.message).toContain('LKR 500.00');
      expect(await ctx.prisma.guestCheckOut.count()).toBe(0);
      const bill = await villa.client.get(`${path}/bill`);
      expect(bill.body.bill.status).toBe('OPEN');
    });

    it('rejects an expectedDue that is not whole cents', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);

      const response = await villa.client.post(`${path}/check-out`, { expectedDue: '12.5' });
      expect(response.status).toBe(400);
    });
  });

  describe('which stays', () => {
    it('refuses a guest who was never checked in', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);

      const response = await villa.client.post(
        `${stayPath(villa.businessId, booking.id)}/check-out`,
        {},
      );
      expect(response.status).toBe(409);
      expect(response.body.message).toContain('never checked in');
    });

    it('refuses a cancelled booking', async () => {
      const villa = await makeVilla();
      const booking = await book(villa.client, villa.businessId, villa.roomId);
      await villa.client.post(`${stayPath(villa.businessId, booking.id)}/cancel`);

      const response = await villa.client.post(
        `${stayPath(villa.businessId, booking.id)}/check-out`,
        {},
      );
      expect(response.status).toBe(409);
      expect(response.body.message).toContain('cancelled');
    });
  });

  describe('repeats and races', () => {
    it('answers a second press with the first check-out, writing nothing', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');

      const first = await villa.client.post(`${path}/check-out`, {});
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      // Even with a stale expectation: a retry of a success is a success.
      const second = await villa.client.post(`${path}/check-out`, { expectedDue: 123 });

      expect(second.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body.alreadyCheckedOut).toBe(true);
      expect(second.body.checkOut.checkedOutAt).toBe(first.body.checkOut.checkedOutAt);
      expect(await auditCount('booking.checked_out')).toBe(1);
    });

    it('lets two desks pressing at once make one check-out and one invoice', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');

      const [a, b] = await Promise.all([
        villa.client.post(`${path}/check-out`, {}),
        villa.client.post(`${path}/check-out`, {}),
      ]);

      expect([a.status, b.status]).toEqual([200, 200]);
      expect([a.body.alreadyCheckedOut, b.body.alreadyCheckedOut].sort()).toEqual([false, true]);
      expect(await auditCount('booking.checked_out')).toBe(1);
      expect(await auditCount('bill.finalized')).toBe(1);
      const sequence = await ctx.prisma.invoiceSequence.findFirst();
      expect(sequence?.lastNumber).toBe(1);
    });
  });

  describe('undo', () => {
    it('puts the guest back in house, leaves the bill final, and can be checked out again', async () => {
      const villa = await makeVilla();
      const { path } = await inHouse(villa);
      await pay(villa.client, path, '10000');
      const first = await villa.client.post(`${path}/check-out`, {});
      const invoice = first.body.bill.invoiceNumber;

      const undone = await villa.client.del(`${path}/check-out`);
      expect(undone.status).toBe(200);
      expect(undone.body.undone).toBe(true);
      expect(undone.body.booking.checkedOutAt).toBeNull();

      const bill = await villa.client.get(`${path}/bill`);
      expect(bill.body.bill.status).toBe('FINAL');

      const again = await villa.client.del(`${path}/check-out`);
      expect(again.body.undone).toBe(false);
      expect(await auditCount('booking.check_out_undone')).toBe(1);

      const redo = await villa.client.post(`${path}/check-out`, {});
      expect(redo.status).toBe(200);
      expect(redo.body.alreadyCheckedOut).toBe(false);
      expect(redo.body.bill.invoiceNumber).toBe(invoice);
    });
  });

  describe('access', () => {
    it('keeps another business’s guests out of reach', async () => {
      const mine = await makeVilla('Mine');
      const theirs = await makeVilla('Theirs');
      const { path } = await inHouse(theirs);
      await pay(theirs.client, path, '10000');

      // Their booking through my workspace: the same answer as no booking.
      const bookingId = path.split('/').pop()!;
      const throughMine = await mine.client.post(
        `${stayPath(mine.businessId, bookingId)}/check-out`,
        {},
      );
      expect(throughMine.status).toBe(404);

      // Straight at their workspace: refused by the policy.
      const direct = await mine.client.post(`${path}/check-out`, {});
      expect(direct.status).toBe(403);

      const anonymous = await createClient(ctx.baseUrl).post(`${path}/check-out`, {});
      expect(anonymous.status).toBe(401);

      const undo = await mine.client.del(`${path}/check-out`);
      expect(undo.status).toBe(403);

      expect(await ctx.prisma.guestCheckOut.count()).toBe(0);
    });
  });
});
