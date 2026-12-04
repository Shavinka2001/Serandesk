import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
 * Cross-business isolation, Reception permissions, and platform access.
 *
 * Everything here is asserted through the HTTP API, because that is the only
 * boundary that matters: a hidden button or a client-supplied role must not be
 * able to change any of these answers.
 */
describe('cross-business isolation and role permissions', () => {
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

  describe('two businesses', () => {
    let villa: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let cafe: Awaited<ReturnType<typeof createOwnerWithBusiness>>;

    beforeEach(async () => {
      villa = await createOwnerWithBusiness(ctx, { name: 'Hiriketiya Villa', type: 'VILLA' });
      cafe = await createOwnerWithBusiness(ctx, { name: 'Dickwella Cafe', type: 'RESTAURANT' });
    });

    it('supports a second business from day one, with separate ids and slugs', async () => {
      expect(villa.businessId).not.toBe(cafe.businessId);

      const villaRow = await ctx.prisma.business.findUnique({ where: { id: villa.businessId } });
      const cafeRow = await ctx.prisma.business.findUnique({ where: { id: cafe.businessId } });

      expect(villaRow?.type).toBe('VILLA');
      expect(cafeRow?.type).toBe('RESTAURANT');
      expect(villaRow?.slug).not.toBe(cafeRow?.slug);
    });

    it('does not let one owner read the other business team', async () => {
      const response = await villa.client.get(`/businesses/${cafe.businessId}/team`);
      expect(response.status).toBe(403);
    });

    it('does not let one owner invite staff into the other business', async () => {
      const response = await villa.client.post(
        `/businesses/${cafe.businessId}/team/invitations`,
        { email: uniqueEmail('intruder'), role: 'RECEPTION' },
      );
      expect(response.status).toBe(403);

      const invitations = await ctx.prisma.invitation.count({
        where: { businessId: cafe.businessId },
      });
      expect(invitations).toBe(0);
    });

    it('does not let one owner remove a member of the other business', async () => {
      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, cafe.client, cafe.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });

      const response = await villa.client.del(
        `/businesses/${cafe.businessId}/team/members/${staff.userId}`,
      );
      expect(response.status).toBe(403);

      const stillThere = await ctx.prisma.membership.findUnique({
        where: { businessId_userId: { businessId: cafe.businessId, userId: staff.userId } },
      });
      expect(stillThere).not.toBeNull();
    });

    it('does not let one owner read the other business properties', async () => {
      const response = await villa.client.get(`/businesses/${cafe.businessId}/properties`);
      expect(response.status).toBe(403);
    });

    it('answers identically for a foreign business and one that does not exist', async () => {
      const foreign = await villa.client.get(`/businesses/${cafe.businessId}`);
      const missing = await villa.client.get('/businesses/00000000-0000-4000-8000-000000000000');

      // Otherwise the status code alone would confirm which tenant ids are real.
      expect(foreign.status).toBe(missing.status);
      expect(foreign.body).toEqual(missing.body);
    });

    it('lets an account own one business and work Reception at another', async () => {
      const invite = await inviteReception(ctx, cafe.client, cafe.businessId, villa.email);
      const accepted = await villa.client.post('/invitations/accept', { token: invite.token });

      expect(accepted.status).toBe(200);

      const me = await villa.client.get('/auth/me');
      const roles = Object.fromEntries(
        me.body.memberships.map((m: { businessId: string; role: string }) => [m.businessId, m.role]),
      );

      expect(roles[villa.businessId]).toBe('OWNER');
      expect(roles[cafe.businessId]).toBe('RECEPTION');
    });
  });

  describe('Reception permissions', () => {
    let owner: Awaited<ReturnType<typeof createOwnerWithBusiness>>;
    let reception: Client;
    let receptionUserId: string;

    beforeEach(async () => {
      owner = await createOwnerWithBusiness(ctx, { name: 'Staffed Villa' });
      const email = uniqueEmail('reception');
      const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
      const staff = await createVerifiedUser(ctx, { email });
      await staff.client.post('/invitations/accept', { token: invite.token });
      reception = staff.client;
      receptionUserId = staff.userId;
    });

    it('lets Reception enter its workspace and see the business name and role', async () => {
      const response = await reception.get(`/businesses/${owner.businessId}`);

      expect(response.status).toBe(200);
      expect(response.body.business.displayName).toBe('Staffed Villa');
      expect(response.body.role).toBe('RECEPTION');
    });

    it('lets Reception read its own business properties', async () => {
      const response = await reception.get(`/businesses/${owner.businessId}/properties`);
      expect(response.status).toBe(200);
    });

    it('does not let Reception list the team', async () => {
      const response = await reception.get(`/businesses/${owner.businessId}/team`);
      expect(response.status).toBe(403);
    });

    it('does not let Reception invite staff', async () => {
      const response = await reception.post(
        `/businesses/${owner.businessId}/team/invitations`,
        { email: uniqueEmail('nope'), role: 'RECEPTION' },
      );
      expect(response.status).toBe(403);
    });

    it('does not let Reception remove a member, including itself', async () => {
      const removeOwner = await reception.del(
        `/businesses/${owner.businessId}/team/members/${owner.userId}`,
      );
      const removeSelf = await reception.del(
        `/businesses/${owner.businessId}/team/members/${receptionUserId}`,
      );

      expect(removeOwner.status).toBe(403);
      expect(removeSelf.status).toBe(403);

      const owners = await ctx.prisma.membership.count({
        where: { businessId: owner.businessId, role: 'OWNER' },
      });
      expect(owners).toBe(1);
    });

    it('ignores a role claimed in the request body', async () => {
      // A client that asks to be treated as OWNER is still Reception: the role
      // comes from the membership row, never from the request.
      const response = await reception.post(
        `/businesses/${owner.businessId}/team/invitations`,
        { email: uniqueEmail('nope'), role: 'OWNER' },
      );
      expect(response.status).toBe(403);
    });
  });

  describe('platform administration', () => {
    it('refuses an ordinary account', async () => {
      const user = await createVerifiedUser(ctx);

      const list = await user.client.get('/platform/businesses');
      expect(list.status).toBe(403);
    });

    it('refuses a business owner', async () => {
      const owner = await createOwnerWithBusiness(ctx);

      const list = await owner.client.get('/platform/businesses');
      const suspend = await owner.client.post(
        `/platform/businesses/${owner.businessId}/status`,
        { status: 'SUSPENDED' },
      );

      expect(list.status).toBe(403);
      expect(suspend.status).toBe(403);
    });

    it('refuses an anonymous caller', async () => {
      const anonymous = createClient(ctx.baseUrl);

      const response = await anonymous.get('/platform/businesses');
      expect(response.status).toBe(401);
    });

    it('allows an account the operator has made Super Admin', async () => {
      const user = await createVerifiedUser(ctx);

      // The same write the operator CLI performs. No API route can do this.
      await ctx.prisma.user.update({
        where: { id: user.userId },
        data: { isSuperAdmin: true },
      });

      const response = await user.client.get('/platform/businesses');
      expect(response.status).toBe(200);
      expect(Array.isArray(response.body.businesses)).toBe(true);
    });

    it('does not expose team members or guest data through the platform listing', async () => {
      const owner = await createOwnerWithBusiness(ctx, { name: 'Private Villa' });
      const admin = await createVerifiedUser(ctx);
      await ctx.prisma.user.update({ where: { id: admin.userId }, data: { isSuperAdmin: true } });

      const response = await admin.client.get('/platform/businesses');
      const listed = response.body.businesses.find(
        (business: { id: string }) => business.id === owner.businessId,
      );

      expect(listed).toBeDefined();
      expect(listed.memberCount).toBe(1);
      // Counts only: platform administration stays separate from customer data.
      expect(JSON.stringify(response.body)).not.toContain(owner.email);
    });

    it('does not grant a Super Admin access to a business workspace', async () => {
      const owner = await createOwnerWithBusiness(ctx);
      const admin = await createVerifiedUser(ctx);
      await ctx.prisma.user.update({ where: { id: admin.userId }, data: { isSuperAdmin: true } });

      const workspace = await admin.client.get(`/businesses/${owner.businessId}`);
      const team = await admin.client.get(`/businesses/${owner.businessId}/team`);

      expect(workspace.status).toBe(403);
      expect(team.status).toBe(403);
    });
  });
});
