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
  uniqueEmail,
} from './harness.js';
import { makePng } from './images.js';

/**
 * The villa's settings: its name, its contact details, and its logo - who
 * may change them, what is refused, and where they show up.
 */
describe('business settings', () => {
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

  async function addReception(villa: { client: Client; businessId: string }) {
    const email = uniqueEmail('reception');
    const { token } = await inviteReception(ctx, villa.client, villa.businessId, email);
    const reception = await createVerifiedUser(ctx, { email });
    await reception.client.post('/invitations/accept', { token });
    return reception;
  }

  describe('details', () => {
    it('saves the name, address, phone and email, and clears them again', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const path = `/businesses/${villa.businessId}`;

      const saved = await villa.client.patch(path, {
        displayName: '  Yara   Retreat Hiriketiya ',
        address: ' 12 Beach Road \n\n Hiriketiya, Dikwella ',
        contactPhone: '077 123 4567',
        contactEmail: ' Stay@Yara.LK ',
      });
      expect(saved.status).toBe(200);
      expect(saved.body.business).toMatchObject({
        displayName: 'Yara Retreat Hiriketiya',
        address: '12 Beach Road\nHiriketiya, Dikwella',
        contactPhone: '+94771234567',
        contactEmail: 'stay@yara.lk',
        logo: null,
      });

      // What the workspace reads carries the same.
      const read = await villa.client.get(path);
      expect(read.body.business.contactPhone).toBe('+94771234567');

      // A field left out is kept; an empty one is cleared.
      const cleared = await villa.client.patch(path, { address: '', contactEmail: null });
      expect(cleared.body.business).toMatchObject({
        displayName: 'Yara Retreat Hiriketiya',
        address: null,
        contactPhone: '+94771234567',
        contactEmail: null,
      });

      const trail = await ctx.prisma.auditLog.findMany({
        where: { businessId: villa.businessId, action: 'business.updated' },
      });
      expect(trail).toHaveLength(2);
    });

    it('names every fault at once and saves nothing', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const response = await villa.client.patch(`/businesses/${villa.businessId}`, {
        displayName: 'Y',
        address: 'x'.repeat(301),
        contactPhone: 'call me',
        contactEmail: 'not-an-email',
      });
      expect(response.status).toBe(400);
      expect(response.body.message).toBe('4 details need attention.');
      expect(Object.keys(response.body.errors).sort()).toEqual([
        'address',
        'contactEmail',
        'contactPhone',
        'displayName',
      ]);
      const business = await ctx.prisma.business.findUniqueOrThrow({ where: { id: villa.businessId } });
      expect(business.displayName).toBe('Yara Retreat');
    });

    it('is the Owner’s alone, and another business’s is out of reach', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const reception = await addReception(villa);
      const other = await createOwnerWithBusiness(ctx, { name: 'Other Villa' });

      expect((await reception.client.patch(`/businesses/${villa.businessId}`, { displayName: 'Mine' })).status).toBe(403);
      expect((await other.client.patch(`/businesses/${villa.businessId}`, { displayName: 'Mine' })).status).toBe(403);
      expect(
        (await reception.client.upload(`/businesses/${villa.businessId}/logo`, makePng(200, 100), 'image/png')).status,
      ).toBe(403);
      expect((await reception.client.del(`/businesses/${villa.businessId}/logo`)).status).toBe(403);
      expect((await createClient(ctx.baseUrl).patch(`/businesses/${villa.businessId}`, { displayName: 'Mine' })).status).toBe(401);
    });
  });

  describe('logo', () => {
    it('is uploaded, served to anyone with its key, replaced under a new key, and removed', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const path = `/businesses/${villa.businessId}/logo`;
      const png = makePng(320, 120);

      const uploaded = await villa.client.upload(path, png, 'image/png');
      expect(uploaded.status).toBe(200);
      const logo = uploaded.body.business.logo;
      expect(logo).toMatchObject({ width: 320, height: 120 });
      expect(logo.key).toMatch(/^[0-9a-f]{32}$/);

      const served = await fetch(`${ctx.baseUrl}/public/logos/${logo.key}`);
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type')).toBe('image/png');
      expect(served.headers.get('cache-control')).toContain('immutable');
      expect(served.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await served.arrayBuffer()).equals(png)).toBe(true);

      // A new logo is a new address; the old one is gone.
      const replaced = await villa.client.upload(path, makePng(128, 128), 'image/png');
      expect(replaced.body.business.logo.key).not.toBe(logo.key);
      expect((await fetch(`${ctx.baseUrl}/public/logos/${logo.key}`)).status).toBe(404);

      const removed = await villa.client.del(path);
      expect(removed.status).toBe(200);
      expect(removed.body.business.logo).toBeNull();
      // Removing it again is the same answer, not an error.
      expect((await villa.client.del(path)).status).toBe(200);

      const actions = (
        await ctx.prisma.auditLog.findMany({
          where: { businessId: villa.businessId, action: { startsWith: 'business.logo' } },
          orderBy: { createdAt: 'asc' },
        })
      ).map((row) => row.action);
      expect(actions).toEqual(['business.logo_set', 'business.logo_set', 'business.logo_removed']);
    });

    it('refuses what is not a usable PNG, JPEG or WebP, whatever it claims to be', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const path = `/businesses/${villa.businessId}/logo`;

      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const pretending = await villa.client.upload(path, svg, 'image/png');
      expect(pretending.status).toBe(400);
      expect(pretending.body.errors.logo).toMatch(/not a PNG, JPEG or WebP/);

      // A type that is not read as an image at all.
      const svgType = await villa.client.upload(path, svg, 'image/svg+xml');
      expect(svgType.status).toBe(400);
      expect(svgType.body.errors.logo).toBe('Choose a PNG, JPEG or WebP image.');

      const tiny = await villa.client.upload(path, makePng(32, 32), 'image/png');
      expect(tiny.status).toBe(400);
      expect(tiny.body.errors.logo).toMatch(/too small/);

      // Over 512 KB but under the parser's limit: refused in words.
      const heavy = Buffer.concat([makePng(200, 200), Buffer.alloc(600 * 1024)]);
      const tooHeavy = await villa.client.upload(path, heavy, 'image/png');
      expect(tooHeavy.status).toBe(400);
      expect(tooHeavy.body.errors.logo).toMatch(/512 KB/);

      // Over the parser's limit: refused before it is read.
      const huge = await villa.client.upload(path, Buffer.alloc(2 * 1024 * 1024), 'image/png');
      expect(huge.status).toBe(413);

      expect(await ctx.prisma.businessLogo.count()).toBe(0);
    });

    it('is not served once the business is suspended, nor for a key that is not one', async () => {
      const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
      const uploaded = await villa.client.upload(`/businesses/${villa.businessId}/logo`, makePng(100, 100), 'image/png');
      const key = uploaded.body.business.logo.key as string;

      await ctx.prisma.business.update({ where: { id: villa.businessId }, data: { status: 'SUSPENDED' } });
      expect((await fetch(`${ctx.baseUrl}/public/logos/${key}`)).status).toBe(404);
      expect((await fetch(`${ctx.baseUrl}/public/logos/../../etc`)).status).toBe(404);
      expect((await fetch(`${ctx.baseUrl}/public/logos/${'0'.repeat(32)}`)).status).toBe(404);
    });
  });

  it('puts the logo and the contact details on the guest’s bill', async () => {
    const villa = await createOwnerWithBusiness(ctx, { name: 'Yara Retreat' });
    const base = `/businesses/${villa.businessId}`;
    await villa.client.patch(base, { address: 'Hiriketiya', contactPhone: '0771234567', contactEmail: 'stay@yara.lk' });
    const uploaded = await villa.client.upload(`${base}/logo`, makePng(256, 128), 'image/png');
    const room = await villa.client.post(`${base}/rooms`, { name: 'Room 01' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    const later = new Date(`${today}T00:00:00Z`);
    later.setUTCDate(later.getUTCDate() + 2);
    const booking = await villa.client.post(`${base}/bookings`, {
      roomId: room.body.room.id,
      guestName: 'Anna Müller',
      arrival: today,
      departure: later.toISOString().slice(0, 10),
      source: 'DIRECT',
      requestKey: randomUUID(),
    });
    expect(booking.status).toBe(201);
    const bill = await villa.client.get(`${base}/bookings/${booking.body.booking.id}/bill`);

    const shown = await createClient(ctx.baseUrl).get(`/public/bills/${bill.body.bill.publicToken}`);
    expect(shown.status).toBe(200);
    expect(shown.body.bill.villaContact).toEqual({
      address: 'Hiriketiya',
      phone: '+94771234567',
      email: 'stay@yara.lk',
    });
    expect(shown.body.bill.villaLogo).toEqual(uploaded.body.business.logo);
  });
});
