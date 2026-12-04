import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  inviteReception,
  resetDatabase,
  startTestApp,
  TEST_PASSWORD,
  tokenFromMail,
  uniqueEmail,
  type TestApp,
} from './harness.js';

/**
 * Invitations: every way a link must fail to grant access.
 *
 * Expired, cancelled, replaced, already-used and wrong-email links are each
 * covered, plus two requests racing on the same token.
 */
describe('staff invitations', () => {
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

  async function noMembership(businessId: string, userId: string) {
    const membership = await ctx.prisma.membership.findUnique({
      where: { businessId_userId: { businessId, userId } },
    });
    expect(membership).toBeNull();
  }

  it('stores only the hash of the token, never a working link', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const { token } = await inviteReception(ctx, owner.client, owner.businessId, uniqueEmail('r'));

    const rows = await ctx.prisma.invitation.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).not.toBe(token);
    expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('binds the invitation to the business, the email and the role', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    await inviteReception(ctx, owner.client, owner.businessId, email);

    const row = await ctx.prisma.invitation.findFirstOrThrow();
    expect(row.businessId).toBe(owner.businessId);
    expect(row.email).toBe(email.toLowerCase());
    expect(row.role).toBe('RECEPTION');
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('accepts a valid invitation and takes the member straight into the business', async () => {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Welcoming Villa' });
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });

    const accepted = await invitee.client.post('/invitations/accept', { token: invite.token });

    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      status: 'joined',
      businessId: owner.businessId,
      businessName: 'Welcoming Villa',
      role: 'RECEPTION',
    });
  });

  it('rejects an expired invitation', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });

    await ctx.prisma.invitation.update({
      where: { id: invite.invitationId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const accepted = await invitee.client.post('/invitations/accept', { token: invite.token });

    expect(accepted.status).toBe(409);
    await noMembership(owner.businessId, invitee.userId);
  });

  it('rejects a cancelled invitation', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });

    const cancelled = await owner.client.del(
      `/businesses/${owner.businessId}/team/invitations/${invite.invitationId}`,
    );
    expect(cancelled.status).toBe(204);

    const accepted = await invitee.client.post('/invitations/accept', { token: invite.token });

    expect(accepted.status).toBe(409);
    await noMembership(owner.businessId, invitee.userId);
  });

  it('rejects a replaced invitation and accepts the resent one', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const first = await inviteReception(ctx, owner.client, owner.businessId, email);

    ctx.mail.clear();
    const resent = await owner.client.post(
      `/businesses/${owner.businessId}/team/invitations/${first.invitationId}/resend`,
    );
    expect(resent.status).toBe(200);
    const secondToken = tokenFromMail(ctx.mail, email, 'invite');
    expect(secondToken).not.toBe(first.token);

    const invitee = await createVerifiedUser(ctx, { email });

    const oldLink = await invitee.client.post('/invitations/accept', { token: first.token });
    expect(oldLink.status).toBe(409);
    await noMembership(owner.businessId, invitee.userId);

    const newLink = await invitee.client.post('/invitations/accept', { token: secondToken });
    expect(newLink.status).toBe(200);
  });

  it('keeps at most one pending invitation per address', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');

    await inviteReception(ctx, owner.client, owner.businessId, email);
    ctx.mail.clear();
    await inviteReception(ctx, owner.client, owner.businessId, email);

    const pending = await ctx.prisma.invitation.count({
      where: { businessId: owner.businessId, email: email.toLowerCase(), status: 'PENDING' },
    });
    const superseded = await ctx.prisma.invitation.count({
      where: { businessId: owner.businessId, status: 'SUPERSEDED' },
    });

    expect(pending).toBe(1);
    expect(superseded).toBe(1);
  });

  it('rejects an already-used invitation', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });

    const first = await invitee.client.post('/invitations/accept', { token: invite.token });
    const second = await invitee.client.post('/invitations/accept', { token: invite.token });

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);

    const memberships = await ctx.prisma.membership.count({
      where: { businessId: owner.businessId },
    });
    expect(memberships).toBe(2); // the owner plus one receptionist
  });

  it('lets only one of two simultaneous acceptances win', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });

    const [a, b] = await Promise.all([
      invitee.client.post('/invitations/accept', { token: invite.token }),
      invitee.client.post('/invitations/accept', { token: invite.token }),
    ]);

    const statuses = [a.status, b.status].sort();
    // Either one wins and one conflicts, or both observe the same end state;
    // what must never happen is two memberships or a second invitation use.
    expect(statuses[0]).toBe(200);

    const memberships = await ctx.prisma.membership.count({
      where: { businessId: owner.businessId, userId: invitee.userId },
    });
    expect(memberships).toBe(1);

    const row = await ctx.prisma.invitation.findUniqueOrThrow({
      where: { id: invite.invitationId },
    });
    expect(row.status).toBe('ACCEPTED');
    expect(row.acceptedByUserId).toBe(invitee.userId);
  });

  it('refuses an account whose email is not the invited address', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const invitedEmail = uniqueEmail('invited');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, invitedEmail);

    const someoneElse = await createVerifiedUser(ctx, { email: uniqueEmail('other') });
    const accepted = await someoneElse.client.post('/invitations/accept', { token: invite.token });

    expect(accepted.status).toBe(403);
    // The response names the invited address so the UI can offer to switch
    // accounts, and flags the reason so it can do so without parsing prose.
    expect(accepted.body.error).toBe('invitation_email_mismatch');
    expect(accepted.body.invitedEmail).toBe(invitedEmail.toLowerCase());

    await noMembership(owner.businessId, someoneElse.userId);

    const stillPending = await ctx.prisma.invitation.findUniqueOrThrow({
      where: { id: invite.invitationId },
    });
    expect(stillPending.status).toBe('PENDING');
  });

  it('refuses an account that has not verified its address', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('unverified');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);

    // Registers and signs in, but never follows the verification link.
    const client = createClient(ctx.baseUrl);
    const registered = await client.post('/auth/register', {
      email,
      name: 'Unverified Person',
      password: TEST_PASSWORD,
    });
    await client.post('/auth/sign-in', { email, password: TEST_PASSWORD });

    const accepted = await client.post('/invitations/accept', { token: invite.token });

    expect(accepted.status).toBe(403);
    expect(accepted.body.error).toBe('email_unverified');
    await noMembership(owner.businessId, registered.body.user.id);
  });

  it('rejects an unknown token', async () => {
    const invitee = await createVerifiedUser(ctx);

    const accepted = await invitee.client.post('/invitations/accept', {
      token: 'not-a-real-token',
    });

    expect(accepted.status).toBe(404);
  });

  it('requires a signed-in account to accept', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const invite = await inviteReception(ctx, owner.client, owner.businessId, uniqueEmail('r'));
    const anonymous = createClient(ctx.baseUrl);

    const accepted = await anonymous.post('/invitations/accept', { token: invite.token });
    expect(accepted.status).toBe(401);
  });

  it('refuses to invite someone who is already a member', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });
    await invitee.client.post('/invitations/accept', { token: invite.token });

    const again = await owner.client.post(`/businesses/${owner.businessId}/team/invitations`, {
      email,
      role: 'RECEPTION',
    });

    expect(again.status).toBe(409);
  });

  it('describes a pending invitation on the public preview without consuming it', async () => {
    const owner = await createOwnerWithBusiness(ctx, { name: 'Preview Villa' });
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const anonymous = createClient(ctx.baseUrl);

    const preview = await anonymous.get(
      `/invitations/preview?token=${encodeURIComponent(invite.token)}`,
    );

    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      valid: true,
      email: email.toLowerCase(),
      role: 'RECEPTION',
      businessName: 'Preview Villa',
    });

    const row = await ctx.prisma.invitation.findUniqueOrThrow({
      where: { id: invite.invitationId },
    });
    expect(row.status).toBe('PENDING');
  });

  it('reports why an expired link cannot be used, on the preview', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const invite = await inviteReception(ctx, owner.client, owner.businessId, uniqueEmail('r'));
    await ctx.prisma.invitation.update({
      where: { id: invite.invitationId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const anonymous = createClient(ctx.baseUrl);
    const preview = await anonymous.get(
      `/invitations/preview?token=${encodeURIComponent(invite.token)}`,
    );

    expect(preview.body).toMatchObject({ valid: false, reason: 'expired' });
  });

  it('records who invited the member', async () => {
    const owner = await createOwnerWithBusiness(ctx);
    const email = uniqueEmail('reception');
    const invite = await inviteReception(ctx, owner.client, owner.businessId, email);
    const invitee = await createVerifiedUser(ctx, { email });
    await invitee.client.post('/invitations/accept', { token: invite.token });

    const membership = await ctx.prisma.membership.findUniqueOrThrow({
      where: { businessId_userId: { businessId: owner.businessId, userId: invitee.userId } },
    });
    expect(membership.invitedByUserId).toBe(owner.userId);

    const entry = await ctx.prisma.auditLog.findFirst({
      where: { action: 'member.invited', businessId: owner.businessId },
    });
    expect(entry?.actorUserId).toBe(owner.userId);
    expect(entry?.targetEmail).toBe(email.toLowerCase());
  });
});
