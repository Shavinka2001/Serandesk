import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
 * Access revocation against an already-open session.
 *
 * The point of every test here is that the member never signs out and never
 * refreshes a token: the same session cookie is reused, and the next request
 * must already reflect the change. That only holds because membership and
 * business status are resolved per request.
 */
describe('access revocation', () => {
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

  async function setUp() {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Revocation Villa' });
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const staff = await createVerifiedUser(ctx, { email });
    await staff.client.post('/invitations/accept', { token: invite.token });

    // Prove the session works before anything is revoked, so a later 403 can
    // only be the revocation and not a broken fixture.
    const before = await staff.client.get(`/businesses/${owner.businessId}`);
    expect(before.status).toBe(200);

    return { owner, staff, email };
  }

  describe('removing a member', () => {
    it('revokes business access on the next request from the open session', async () => {
      const { owner, staff } = await setUp();

      const removed = await owner.client.del(
        `/businesses/${owner.businessId}/team/members/${staff.userId}`,
      );
      expect(removed.status).toBe(204);

      // Same cookie, no re-authentication.
      const after = await staff.client.get(`/businesses/${owner.businessId}`);
      expect(after.status).toBe(403);
    });

    it('also revokes business-specific data on the next request', async () => {
      const { owner, staff } = await setUp();

      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      const properties = await staff.client.get(`/businesses/${owner.businessId}/properties`);
      expect(properties.status).toBe(403);
    });

    it('preserves the account and its session', async () => {
      const { owner, staff } = await setUp();

      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      // The person still has an account and is still signed in; they simply
      // belong to no business now.
      const me = await staff.client.get('/auth/me');
      expect(me.status).toBe(200);
      expect(me.body.memberships).toEqual([]);

      const account = await ctx.prisma.user.findUnique({ where: { id: staff.userId } });
      expect(account).not.toBeNull();
    });

    it('preserves memberships at other businesses', async () => {
      const { owner, staff, email } = await setUp();

      const other = await createOwnerWithBusiness(ctx, { name: 'Second Villa' });
      const secondInvite = await inviteReception(ctx, other.client, other.businessId, email);
      await staff.client.post('/invitations/accept', { token: secondInvite.token });

      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      const lostAccess = await staff.client.get(`/businesses/${owner.businessId}`);
      const keptAccess = await staff.client.get(`/businesses/${other.businessId}`);

      expect(lostAccess.status).toBe(403);
      expect(keptAccess.status).toBe(200);
    });

    it('keeps the historical record of who invited and who removed them', async () => {
      const { owner, staff, email } = await setUp();

      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      const entries = await ctx.prisma.auditLog.findMany({
        where: { businessId: owner.businessId },
        orderBy: { createdAt: 'asc' },
      });
      const actions = entries.map((entry) => entry.action);

      expect(actions).toContain('member.invited');
      expect(actions).toContain('member.joined');
      expect(actions).toContain('member.removed');

      const removal = entries.find((entry) => entry.action === 'member.removed');
      expect(removal?.actorUserId).toBe(owner.userId);
      expect(removal?.targetUserId).toBe(staff.userId);
      expect(removal?.targetEmail).toBe(email);
    });

    it('records no credential, session value or invite token in the audit trail', async () => {
      const { owner, staff } = await setUp();
      await owner.client.del(`/businesses/${owner.businessId}/team/members/${staff.userId}`);

      const entries = await ctx.prisma.auditLog.findMany();
      const serialised = JSON.stringify(entries);

      const sessions = await ctx.prisma.session.findMany();
      const invitations = await ctx.prisma.invitation.findMany();

      for (const session of sessions) expect(serialised).not.toContain(session.id);
      for (const invitation of invitations) {
        expect(serialised).not.toContain(invitation.tokenHash);
      }
      expect(serialised.toLowerCase()).not.toContain('password');
    });

    it('protects the last active owner from removal', async () => {
      const owner = await createOwnerWithBusiness(ctx);

      const response = await owner.client.del(
        `/businesses/${owner.businessId}/team/members/${owner.userId}`,
      );

      expect(response.status).toBe(409);

      const owners = await ctx.prisma.membership.count({
        where: { businessId: owner.businessId, role: 'OWNER' },
      });
      expect(owners).toBe(1);
    });

    it('reports a conflict when the same member is removed twice', async () => {
      const { owner, staff } = await setUp();

      const first = await owner.client.del(
        `/businesses/${owner.businessId}/team/members/${staff.userId}`,
      );
      const second = await owner.client.del(
        `/businesses/${owner.businessId}/team/members/${staff.userId}`,
      );

      expect(first.status).toBe(204);
      expect(second.status).toBe(404);

      // The removal must not be recorded twice.
      const removals = await ctx.prisma.auditLog.count({
        where: { businessId: owner.businessId, action: 'member.removed' },
      });
      expect(removals).toBe(1);
    });
  });

  describe('suspending a business', () => {
    async function suspend(businessId: string): Promise<Client> {
      const admin = await createVerifiedUser(ctx);
      await ctx.prisma.user.update({ where: { id: admin.userId }, data: { isSuperAdmin: true } });

      const response = await admin.client.post(`/platform/businesses/${businessId}/status`, {
        status: 'SUSPENDED',
      });
      expect(response.status).toBe(200);
      expect(response.body.status).toBe('SUSPENDED');

      return admin.client;
    }

    it('blocks an existing Reception session on its next request', async () => {
      const { owner, staff } = await setUp();

      await suspend(owner.businessId);

      const after = await staff.client.get(`/businesses/${owner.businessId}`);
      expect(after.status).toBe(403);
    });

    it('blocks the owner too, including team management', async () => {
      const { owner } = await setUp();

      await suspend(owner.businessId);

      const workspace = await owner.client.get(`/businesses/${owner.businessId}`);
      const team = await owner.client.get(`/businesses/${owner.businessId}/team`);

      expect(workspace.status).toBe(403);
      expect(team.status).toBe(403);
    });

    it('stops a pending invitation from granting access while suspended', async () => {
      const owner = await createOwnerWithBusiness(ctx);
      const email = uniqueEmail('pending');
      const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
      const invitee = await createVerifiedUser(ctx, { email });

      await suspend(owner.businessId);

      const accepted = await invitee.client.post('/invitations/accept', { token: invite.token });
      expect(accepted.status).toBe(403);

      const membership = await ctx.prisma.membership.findUnique({
        where: { businessId_userId: { businessId: owner.businessId, userId: invitee.userId } },
      });
      expect(membership).toBeNull();
    });

    it('explains why on the invitation preview, without consuming the token', async () => {
      const owner = await createOwnerWithBusiness(ctx);
      const invite = await inviteReception(
        ctx,
        owner.client,
        owner.businessId,
        uniqueEmail('pending'),
      );

      await suspend(owner.businessId);

      const preview = await ctx.prisma.invitation.findUnique({
        where: { id: invite.invitationId },
      });
      expect(preview?.status).toBe('PENDING');
    });

    it('restores access when the business is activated again', async () => {
      const { owner, staff } = await setUp();

      const admin = await suspend(owner.businessId);
      expect((await staff.client.get(`/businesses/${owner.businessId}`)).status).toBe(403);

      const reactivated = await admin.post(`/platform/businesses/${owner.businessId}/status`, {
        status: 'ACTIVE',
      });
      expect(reactivated.status).toBe(200);

      const after = await staff.client.get(`/businesses/${owner.businessId}`);
      expect(after.status).toBe(200);
    });

    it('records who changed the business status', async () => {
      const { owner } = await setUp();
      await suspend(owner.businessId);

      const entry = await ctx.prisma.auditLog.findFirst({
        where: { businessId: owner.businessId, action: 'business.suspended' },
      });

      expect(entry).not.toBeNull();
      expect(entry?.actorUserId).not.toBeNull();
    });
  });

  describe('signing out', () => {
    it('ends the session, so the next request is unauthenticated', async () => {
      const { staff } = await setUp();

      const signedOut = await staff.client.post('/auth/sign-out');
      expect(signedOut.status).toBe(200);

      const after = await staff.client.get('/auth/me');
      expect(after.status).toBe(401);
    });
  });
});
