import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  inviteReception,
  resetDatabase,
  startTestApp,
  type Client,
  type TestApp,
  uniqueEmail,
} from './harness.js';

/**
 * Billing: the menus, the dollar rate, and a stay's bill from first charge
 * to the guest's own link.
 *
 * The market rate is read from a local fake rates service, pointed at with
 * EXCHANGE_RATE_URL; with it unset the API fetches nothing under test.
 */
describe('billing', () => {
  let ctx: TestApp;
  let rates: Server;
  let ratesUrl: string;
  /** What the fake rates service answers next. */
  let ratesAnswer: { status: number; body: unknown } = { status: 200, body: {} };
  let ratesCalls = 0;

  beforeAll(async () => {
    ctx = await startTestApp();
    rates = createServer((_request, response) => {
      ratesCalls += 1;
      response.writeHead(ratesAnswer.status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(ratesAnswer.body));
    });
    await new Promise<void>((resolve) => rates.listen(0, '127.0.0.1', resolve));
    const address = rates.address();
    ratesUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/latest/USD`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => rates.close(() => resolve()));
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDatabase(ctx.prisma);
    ctx.mail.clear();
    ratesCalls = 0;
    ratesAnswer = { status: 200, body: { result: 'success', rates: { LKR: 301.25, USD: 1 } } };
  });

  afterEach(() => {
    delete process.env.EXCHANGE_RATE_URL;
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

  const year = () => day(0).slice(0, 4);

  async function makeVilla(name = 'Bill Villa') {
    const owner = await createOwnerWithBusiness(ctx, { name, type: 'VILLA' });
    const room = await owner.client.post(`/businesses/${owner.businessId}/rooms`, { name: 'Room 01' });
    expect(room.status).toBe(201);
    const menu = `/businesses/${owner.businessId}/menu`;
    const pancake = await owner.client.post(menu, { section: 'FREE_BREAKFAST', name: 'Pancakes' });
    const curry = await owner.client.post(menu, {
      section: 'PAID',
      name: 'Rice & curry',
      price: '1500',
    });
    expect(pancake.status).toBe(201);
    expect(curry.status).toBe(201);
    return {
      ...owner,
      roomId: room.body.room.id as string,
      freeId: pancake.body.item.id as string,
      paidId: curry.body.item.id as string,
    };
  }

  async function book(
    villa: { client: Client; businessId: string; roomId: string },
    source = 'DIRECT',
    arrival = day(0),
    departure = day(3),
  ) {
    const response = await villa.client.post(`/businesses/${villa.businessId}/bookings`, {
      roomId: villa.roomId,
      guestName: 'Anna Müller',
      arrival,
      departure,
      source,
      requestKey: randomUUID(),
    });
    expect(response.status).toBe(201);
    return response.body.booking.id as string;
  }

  const billPath = (businessId: string, bookingId: string) =>
    `/businesses/${businessId}/bookings/${bookingId}/bill`;

  async function addReception(villa: { client: Client; businessId: string }) {
    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    await reception.client.post('/invitations/accept', { token });
    return reception;
  }

  describe('the menu', () => {
    it('keeps free breakfast at no charge and prices the paid menu', async () => {
      const villa = await makeVilla();
      const menu = await villa.client.get(`/businesses/${villa.businessId}/menu`);

      expect(menu.status).toBe(200);
      const free = menu.body.items.find((item: { id: string }) => item.id === villa.freeId);
      const paid = menu.body.items.find((item: { id: string }) => item.id === villa.paidId);
      expect(free).toMatchObject({ section: 'FREE_BREAKFAST', price: 0, active: true });
      expect(paid).toMatchObject({ section: 'PAID', price: 150_000 });

      // A price sent for a free dish is not a price.
      const priced = await villa.client.post(`/businesses/${villa.businessId}/menu`, {
        section: 'FREE_BREAKFAST',
        name: 'Fruit plate',
        price: '900',
      });
      expect(priced.body.item.price).toBe(0);
    });

    it('names every fault in a new dish', async () => {
      const villa = await makeVilla();
      const response = await villa.client.post(`/businesses/${villa.businessId}/menu`, {
        section: 'PAID',
        name: ' ',
        price: '12.345',
      });
      expect(response.status).toBe(400);
      expect(Object.keys(response.body.errors).sort()).toEqual(['name', 'price']);
    });

    it('reprices and retires a dish, and keeps it out of new bills once retired', async () => {
      const villa = await makeVilla();
      const path = `/businesses/${villa.businessId}/menu/${villa.paidId}`;

      const repriced = await villa.client.patch(path, { price: 1750 });
      expect(repriced.body.item.price).toBe(175_000);

      const retired = await villa.client.patch(path, { active: false });
      expect(retired.body.item.active).toBe(false);

      const booking = await book(villa);
      const line = await villa.client.post(`${billPath(villa.businessId, booking)}/lines`, {
        menuItemId: villa.paidId,
        requestKey: randomUUID(),
      });
      expect(line.status).toBe(400);
      expect(line.body.errors.menuItemId).toMatch(/no longer on the menu/);
    });

    it('lets Reception read the menu but not change it', async () => {
      const villa = await makeVilla();
      const reception = await addReception(villa);
      expect((await reception.client.get(`/businesses/${villa.businessId}/menu`)).status).toBe(200);
      expect(
        (await reception.client.post(`/businesses/${villa.businessId}/menu`, { section: 'PAID', name: 'X', price: 1 }))
          .status,
      ).toBe(403);
    });
  });

  describe('the dollar rate', () => {
    it('has none until one is fetched or set, and the house rate wins', async () => {
      const villa = await makeVilla();
      const path = `/businesses/${villa.businessId}/exchange-rate`;

      const none = await villa.client.get(path);
      expect(none.body.rate).toMatchObject({ rate: null, source: null });

      const house = await villa.client.put(`${path}/house`, { rate: '298.50' });
      expect(house.status).toBe(200);
      expect(house.body.rate).toMatchObject({ rate: 2_985_000, source: 'HOUSE' });

      process.env.EXCHANGE_RATE_URL = ratesUrl;
      const refreshed = await villa.client.post(`${path}/refresh`);
      expect(refreshed.body.refreshed).toBe(true);
      expect(refreshed.body.rate.market.rate).toBe(3_012_500);
      // Still the house rate while it is set.
      expect(refreshed.body.rate).toMatchObject({ rate: 2_985_000, source: 'HOUSE' });

      const cleared = await villa.client.del(`${path}/house`);
      expect(cleared.body.rate).toMatchObject({ rate: 3_012_500, source: 'MARKET' });
    });

    it('fetches the market rate by itself when there is none, and not again soon after', async () => {
      const villa = await makeVilla();
      process.env.EXCHANGE_RATE_URL = ratesUrl;

      const first = await villa.client.get(`/businesses/${villa.businessId}/exchange-rate`);
      expect(first.body.rate).toMatchObject({ rate: 3_012_500, source: 'MARKET' });
      await villa.client.get(`/businesses/${villa.businessId}/exchange-rate`);
      expect(ratesCalls).toBe(1);
    });

    it('survives the rates service failing, and says so', async () => {
      const villa = await makeVilla();
      process.env.EXCHANGE_RATE_URL = ratesUrl;
      ratesAnswer = { status: 503, body: { error: 'down' } };

      const quiet = await villa.client.get(`/businesses/${villa.businessId}/exchange-rate`);
      expect(quiet.status).toBe(200);
      expect(quiet.body.rate.rate).toBeNull();

      const asked = await villa.client.post(`/businesses/${villa.businessId}/exchange-rate/refresh`);
      expect(asked.status).toBe(200);
      expect(asked.body.refreshed).toBe(false);
      expect(asked.body.problem).toMatch(/did not answer/);

      ratesAnswer = { status: 200, body: { rates: { LKR: 'lots' } } };
      expect(
        (await villa.client.post(`/businesses/${villa.businessId}/exchange-rate/refresh`)).body.refreshed,
      ).toBe(false);
    });

    it('refuses a rate that is not one, and Reception setting it', async () => {
      const villa = await makeVilla();
      const reception = await addReception(villa);
      const path = `/businesses/${villa.businessId}/exchange-rate/house`;

      const bad = await villa.client.put(path, { rate: '0' });
      expect(bad.status).toBe(400);
      expect(bad.body.errors.rate).toMatch(/298.50/);
      expect((await reception.client.put(path, { rate: '300' })).status).toBe(403);
    });
  });

  describe('a bill', () => {
    it('starts from where the booking came from', async () => {
      const villa = await makeVilla();
      const direct = await villa.client.get(billPath(villa.businessId, await book(villa, 'DIRECT')));
      expect(direct.body.bill.room).toMatchObject({ currency: 'LKR', collectedBy: 'VILLA', amount: null });
      expect(direct.body.bill.problems[0]).toMatch(/room charge/);

      const bookingCom = await villa.client.get(
        billPath(villa.businessId, await book(villa, 'BOOKING_COM', day(3), day(5))),
      );
      expect(bookingCom.body.bill.room).toMatchObject({ currency: 'USD', collectedBy: 'VILLA' });

      const airbnb = await villa.client.get(
        billPath(villa.businessId, await book(villa, 'AIRBNB', day(5), day(7))),
      );
      expect(airbnb.body.bill.room).toMatchObject({ currency: 'USD', collectedBy: 'CHANNEL' });
      // A channel-collected room charge is not needed to settle the bill.
      expect(airbnb.body.bill.problems).toEqual([]);
      expect(airbnb.body.bill.totals.due).toBe(0);
    });

    it('converts a Booking.com dollar charge, adds extras and payments, and finalises', async () => {
      const villa = await makeVilla();
      const booking = await book(villa, 'BOOKING_COM');
      const path = billPath(villa.businessId, booking);

      await villa.client.put(`${path}/room`, { amount: '180' });
      const noRate = await villa.client.get(path);
      expect(noRate.body.bill.totals.room).toBeNull();
      expect(noRate.body.bill.problems[0]).toMatch(/dollar rate/);
      expect((await villa.client.post(`${path}/finalize`)).status).toBe(409);

      await villa.client.put(`/businesses/${villa.businessId}/exchange-rate/house`, { rate: '298.50' });

      const curryKey = randomUUID();
      const curry = await villa.client.post(`${path}/lines`, {
        menuItemId: villa.paidId,
        quantity: 2,
        requestKey: curryKey,
      });
      expect(curry.status).toBe(201);
      // The same press again adds nothing.
      const again = await villa.client.post(`${path}/lines`, {
        menuItemId: villa.paidId,
        quantity: 2,
        requestKey: curryKey,
      });
      expect(again.body.duplicate).toBe(true);

      const pickup = await villa.client.post(`${path}/lines`, {
        description: '  Airport   pickup ',
        unitPrice: '8000',
        requestKey: randomUUID(),
      });
      expect(pickup.body.bill.lines.map((line: { description: string }) => line.description)).toEqual([
        'Rice & curry',
        'Airport pickup',
      ]);

      const free = await villa.client.post(`${path}/lines`, {
        menuItemId: villa.freeId,
        requestKey: randomUUID(),
      });
      expect(free.status).toBe(400);
      expect(free.body.errors.menuItemId).toMatch(/Free breakfast/);

      const bill = (await villa.client.get(path)).body.bill;
      // $180 at 298.50 = 53,730.00; curry 2 x 1,500; pickup 8,000.
      expect(bill.totals).toMatchObject({
        room: 5_373_000,
        extras: 1_100_000,
        total: 6_473_000,
        paidToChannel: 0,
        villaCharges: 6_473_000,
        paid: 0,
        due: 6_473_000,
      });

      const tooMuch = await villa.client.post(`${path}/payments`, {
        amount: '70000',
        method: 'CASH',
        requestKey: randomUUID(),
      });
      expect(tooMuch.status).toBe(400);
      expect(tooMuch.body.errors.amount).toMatch(/LKR 64,730.00/);

      const paymentKey = randomUUID();
      const paid = await villa.client.post(`${path}/payments`, {
        amount: '20000',
        method: 'card',
        requestKey: paymentKey,
      });
      expect(paid.status).toBe(201);
      await villa.client.post(`${path}/payments`, { amount: '20000', method: 'CARD', requestKey: paymentKey });
      expect((await villa.client.get(path)).body.bill.totals.due).toBe(4_473_000);

      const final = await villa.client.post(`${path}/finalize`);
      expect(final.status).toBe(200);
      expect(final.body.bill).toMatchObject({
        status: 'FINAL',
        invoiceNumber: `INV-${year()}-0001`,
        room: { rate: 2_985_000, rateLocked: true },
      });

      // The rate moving afterwards does not move the bill.
      await villa.client.put(`/businesses/${villa.businessId}/exchange-rate/house`, { rate: '320' });
      expect((await villa.client.get(path)).body.bill.totals.room).toBe(5_373_000);

      // Charges are fixed; a payment is still taken.
      expect(
        (await villa.client.post(`${path}/lines`, { description: 'Late', unitPrice: 1, requestKey: randomUUID() }))
          .status,
      ).toBe(409);
      const settled = await villa.client.post(`${path}/payments`, {
        amount: '44730',
        method: 'BANK_TRANSFER',
        requestKey: randomUUID(),
      });
      expect(settled.body.bill.totals.due).toBe(0);
      expect((await villa.client.post(`${path}/finalize`)).body.alreadyFinal).toBe(true);
    });

    it('is reopened by the Owner only, and keeps its number', async () => {
      const villa = await makeVilla();
      const reception = await addReception(villa);
      const path = billPath(villa.businessId, await book(villa));

      await villa.client.put(`${path}/room`, { amount: 54000 });
      await reception.client.post(`${path}/finalize`);

      expect((await reception.client.post(`${path}/reopen`)).status).toBe(403);
      const reopened = await villa.client.post(`${path}/reopen`);
      expect(reopened.body.bill).toMatchObject({ status: 'OPEN', invoiceNumber: `INV-${year()}-0001` });

      await villa.client.post(`${path}/lines`, { description: 'Laundry', unitPrice: 1200, requestKey: randomUUID() });
      const refinal = await villa.client.post(`${path}/finalize`);
      expect(refinal.body.bill.invoiceNumber).toBe(`INV-${year()}-0001`);
      expect(refinal.body.bill.totals.total).toBe(5_520_000);

      const audit = await ctx.prisma.auditLog.findMany({
        where: { action: { startsWith: 'bill.' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((entry) => entry.action)).toEqual(['bill.finalized', 'bill.reopened', 'bill.finalized']);
    });

    it('numbers invoices once each, however many are finalised at once', async () => {
      const villa = await makeVilla();
      const paths = [
        billPath(villa.businessId, await book(villa, 'DIRECT', day(0), day(1))),
        billPath(villa.businessId, await book(villa, 'DIRECT', day(1), day(2))),
        billPath(villa.businessId, await book(villa, 'DIRECT', day(2), day(3))),
      ];
      for (const path of paths) await villa.client.put(`${path}/room`, { amount: 10000 });

      const answers = await Promise.all([
        ...paths.map((path) => villa.client.post(`${path}/finalize`)),
        villa.client.post(`${paths[0]}/finalize`),
        villa.client.post(`${paths[0]}/finalize`),
      ]);
      expect(answers.every((answer) => answer.status === 200)).toBe(true);

      const numbers = await Promise.all(
        paths.map(async (path) => (await villa.client.get(path)).body.bill.invoiceNumber),
      );
      expect(numbers.sort()).toEqual([1, 2, 3].map((n) => `INV-${year()}-000${n}`));
    });

    it('takes extras and payments on a channel-collected stay', async () => {
      const villa = await makeVilla();
      const path = billPath(villa.businessId, await book(villa, 'AGODA'));

      await villa.client.put(`${path}/room`, { amount: '210' });
      await villa.client.post(`${path}/lines`, { menuItemId: villa.paidId, requestKey: randomUUID() });
      const bill = (await villa.client.get(path)).body.bill;
      // No rate set: the channel's figure cannot be shown in rupees, but the
      // guest's own balance is still known.
      expect(bill.room.collectedBy).toBe('CHANNEL');
      expect(bill.totals).toMatchObject({ villaCharges: 150_000, due: 150_000 });
      expect(bill.problems[0]).toMatch(/dollar rate/);
    });

    it('is left alone once the booking is cancelled', async () => {
      const villa = await makeVilla();
      const booking = await book(villa, 'DIRECT', day(2), day(4));
      const path = billPath(villa.businessId, booking);
      await villa.client.get(path);
      await villa.client.post(`/businesses/${villa.businessId}/bookings/${booking}/cancel`);

      const line = await villa.client.post(`${path}/lines`, {
        description: 'Laundry',
        unitPrice: 500,
        requestKey: randomUUID(),
      });
      expect(line.status).toBe(409);
      expect((await villa.client.post(`${path}/finalize`)).status).toBe(409);
    });

    it("keeps another business's bills out of reach", async () => {
      const mine = await makeVilla('Mine');
      const theirs = await makeVilla('Theirs');
      const booking = await book(theirs);

      expect((await mine.client.get(billPath(mine.businessId, booking))).status).toBe(404);
      expect((await mine.client.get(billPath(theirs.businessId, booking))).status).toBe(403);
      expect(
        (
          await mine.client.post(`${billPath(mine.businessId, booking)}/lines`, {
            menuItemId: theirs.paidId,
            requestKey: randomUUID(),
          })
        ).status,
      ).toBe(404);

      // Their dish on my guest's bill: not on my menu.
      const myBooking = await book(mine);
      const crossDish = await mine.client.post(`${billPath(mine.businessId, myBooking)}/lines`, {
        menuItemId: theirs.paidId,
        requestKey: randomUUID(),
      });
      expect(crossDish.status).toBe(400);
    });
  });

  describe('the guest’s link', () => {
    it('shows the bill to whoever has the link, and nothing else', async () => {
      const villa = await makeVilla('Yara Retreat');
      const path = billPath(villa.businessId, await book(villa));
      await villa.client.put(`${path}/room`, { amount: 54000 });
      await villa.client.post(`${path}/lines`, { menuItemId: villa.paidId, requestKey: randomUUID() });
      const token = (await villa.client.get(path)).body.bill.publicToken as string;
      expect(token).toMatch(/^[0-9a-f]{64}$/);

      const guest = createClient(ctx.baseUrl);
      const shown = await guest.get(`/public/bills/${token}`);
      expect(shown.status).toBe(200);
      expect(shown.body.bill).toMatchObject({
        villa: 'Yara Retreat',
        guestName: 'Anna Müller',
        roomName: 'Room 01',
        status: 'OPEN',
        totals: { total: 5_550_000, due: 5_550_000 },
      });
      expect(JSON.stringify(shown.body)).not.toMatch(/publicToken|requestKey|receivedBy/);

      expect((await guest.get(`/public/bills/${'0'.repeat(64)}`)).status).toBe(404);
      expect((await guest.get('/public/bills/not-a-token')).status).toBe(404);
    });
  });

  describe('the bill message', () => {
    it('may use the bill’s details, which other messages may not', async () => {
      const villa = await makeVilla();
      const templates = `/businesses/${villa.businessId}/message-templates`;

      const bill = await villa.client.put(`${templates}/BILL`, { body: 'Your bill: {billTotal} {billLink}' });
      expect(bill.status).toBe(200);

      const welcome = await villa.client.put(`${templates}/WELCOME`, { body: 'Hi {billLink}' });
      expect(welcome.status).toBe(400);
      expect(welcome.body.errors.body).toMatch(/\{billLink\} is not/);
    });
  });
});
