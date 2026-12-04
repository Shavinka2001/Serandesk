import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createClient,
  createOwnerWithBusiness,
  createVerifiedUser,
  resetDatabase,
  startTestApp,
  TEST_PASSWORD,
  tokenFromMail,
  uniqueEmail,
  type TestApp,
} from './harness.js';

/**
 * Registration, verification, sign-in, password reset, and business onboarding.
 */
describe('accounts and onboarding', () => {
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

  describe('registration and verification', () => {
    it('registers an account that starts unverified and with no privileges', async () => {
      const client = createClient(ctx.baseUrl);
      const email = uniqueEmail('owner');

      const response = await client.post('/auth/register', {
        email,
        name: 'New Owner',
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(201);
      expect(response.body.user).toMatchObject({
        email: email.toLowerCase(),
        emailVerified: false,
        isSuperAdmin: false,
      });

      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
      expect(row.isSuperAdmin).toBe(false);
      expect(row.emailVerified).toBe(false);
    });

    it('never returns or exposes the password hash', async () => {
      const client = createClient(ctx.baseUrl);
      const email = uniqueEmail('owner');

      const registered = await client.post('/auth/register', {
        email,
        name: 'New Owner',
        password: TEST_PASSWORD,
      });
      await client.post('/auth/verify-email', {
        token: tokenFromMail(ctx.mail, email, 'verify-email'),
      });
      await client.post('/auth/sign-in', { email, password: TEST_PASSWORD });
      const me = await client.get('/auth/me');

      const serialised = JSON.stringify([registered.body, me.body]);
      expect(serialised).not.toContain('passwordHash');
      expect(serialised).not.toContain(TEST_PASSWORD);
      expect(serialised).not.toContain('$scrypt$');
    });

    it('cannot be made a Super Admin through the registration body', async () => {
      const client = createClient(ctx.baseUrl);
      const email = uniqueEmail('sneaky');

      await client.post('/auth/register', {
        email,
        name: 'Sneaky Person',
        password: TEST_PASSWORD,
        isSuperAdmin: true,
        role: 'OWNER',
      });

      const row = await ctx.prisma.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
      expect(row.isSuperAdmin).toBe(false);
    });

    it('refuses a duplicate address', async () => {
      const email = uniqueEmail('owner');
      const client = createClient(ctx.baseUrl);

      await client.post('/auth/register', { email, name: 'First', password: TEST_PASSWORD });
      const second = await client.post('/auth/register', {
        email,
        name: 'Second',
        password: TEST_PASSWORD,
      });

      expect(second.status).toBe(409);
    });

    it('rejects a short password', async () => {
      const client = createClient(ctx.baseUrl);
      const response = await client.post('/auth/register', {
        email: uniqueEmail('owner'),
        name: 'Short Password',
        password: 'short',
      });

      expect(response.status).toBe(400);
    });

    it('verifies the address with a single-use link', async () => {
      const client = createClient(ctx.baseUrl);
      const email = uniqueEmail('owner');
      await client.post('/auth/register', { email, name: 'Owner', password: TEST_PASSWORD });
      const token = tokenFromMail(ctx.mail, email, 'verify-email');

      const first = await client.post('/auth/verify-email', { token });
      const second = await client.post('/auth/verify-email', { token });

      expect(first.status).toBe(200);
      expect(first.body.emailVerified).toBe(true);
      expect(second.status).toBe(400);
    });
  });

  describe('sign-in', () => {
    it('answers the same way for an unknown address and a wrong password', async () => {
      const user = await createVerifiedUser(ctx);
      const client = createClient(ctx.baseUrl);

      const wrongPassword = await client.post('/auth/sign-in', {
        email: user.email,
        password: 'definitely-not-the-password',
      });
      const unknownAddress = await client.post('/auth/sign-in', {
        email: uniqueEmail('nobody'),
        password: 'definitely-not-the-password',
      });

      expect(wrongPassword.status).toBe(401);
      expect(unknownAddress.status).toBe(401);
      expect(wrongPassword.body).toEqual(unknownAddress.body);
    });

    it('matches the address regardless of case and surrounding spaces', async () => {
      const user = await createVerifiedUser(ctx);
      const client = createClient(ctx.baseUrl);

      const response = await client.post('/auth/sign-in', {
        email: `  ${user.email.toUpperCase()}  `,
        password: TEST_PASSWORD,
      });

      expect(response.status).toBe(200);
    });

    it('requires a session for /auth/me', async () => {
      const anonymous = createClient(ctx.baseUrl);
      const response = await anonymous.get('/auth/me');
      expect(response.status).toBe(401);
    });
  });

  describe('password reset', () => {
    it('resets the password, invalidates the link and ends existing sessions', async () => {
      const user = await createVerifiedUser(ctx);
      expect((await user.client.get('/auth/me')).status).toBe(200);

      const anonymous = createClient(ctx.baseUrl);
      const requested = await anonymous.post('/auth/forgot-password', { email: user.email });
      expect(requested.status).toBe(202);

      // request() returns before it looks the account up, so the mail is sent
      // just after the response.
      const token = await waitForToken(ctx, user.email, 'reset-password');

      const reset = await anonymous.post('/auth/reset-password', {
        token,
        password: 'a-completely-different-passphrase',
      });
      expect(reset.status).toBe(200);

      // The old session is gone: a reset signs out whoever knew the old password.
      expect((await user.client.get('/auth/me')).status).toBe(401);

      // The link is single use.
      const reuse = await anonymous.post('/auth/reset-password', {
        token,
        password: 'yet-another-passphrase',
      });
      expect(reuse.status).toBe(400);

      // Old password no longer works, new one does.
      const fresh = createClient(ctx.baseUrl);
      expect(
        (await fresh.post('/auth/sign-in', { email: user.email, password: TEST_PASSWORD })).status,
      ).toBe(401);
      expect(
        (
          await fresh.post('/auth/sign-in', {
            email: user.email,
            password: 'a-completely-different-passphrase',
          })
        ).status,
      ).toBe(200);
    });

    it('accepts a request for an address with no account, without saying so', async () => {
      const anonymous = createClient(ctx.baseUrl);
      const unknown = uniqueEmail('nobody');

      const response = await anonymous.post('/auth/forgot-password', { email: unknown });

      expect(response.status).toBe(202);
      expect(response.body).toEqual({ accepted: true });
      expect(ctx.mail.lastTo(unknown)).toBeUndefined();
    });
  });

  describe('business onboarding', () => {
    it('refuses to create a business before the address is verified', async () => {
      const client = createClient(ctx.baseUrl);
      const email = uniqueEmail('owner');
      await client.post('/auth/register', { email, name: 'Owner', password: TEST_PASSWORD });
      await client.post('/auth/sign-in', { email, password: TEST_PASSWORD });

      const response = await client.post('/businesses', { name: 'Too Early', type: 'VILLA' });

      expect(response.status).toBe(403);
      expect(await ctx.prisma.business.count()).toBe(0);
    });

    it('creates the business and the Owner membership together', async () => {
      const user = await createVerifiedUser(ctx);

      const response = await user.client.post('/businesses', {
        name: 'YARA RETREAT',
        type: 'VILLA',
      });

      expect(response.status).toBe(201);
      expect(response.body.created).toBe(true);

      const membership = await ctx.prisma.membership.findUniqueOrThrow({
        where: {
          businessId_userId: { businessId: response.body.business.id, userId: user.userId },
        },
      });
      expect(membership.role).toBe('OWNER');
      expect(membership.invitedByUserId).toBeNull();
    });

    it('accepts a Restaurant as well as a Villa', async () => {
      const user = await createVerifiedUser(ctx);

      const response = await user.client.post('/businesses', {
        name: 'Dickwella Kitchen',
        type: 'RESTAURANT',
      });

      expect(response.status).toBe(201);
      expect(response.body.business.type).toBe('RESTAURANT');
    });

    it('rejects an unknown business type', async () => {
      const user = await createVerifiedUser(ctx);

      const response = await user.client.post('/businesses', { name: 'Odd', type: 'HOTEL' });
      expect(response.status).toBe(400);
    });

    it('returns the same workspace on a repeat submit', async () => {
      const user = await createVerifiedUser(ctx);

      const first = await user.client.post('/businesses', { name: 'Villa One', type: 'VILLA' });
      const second = await user.client.post('/businesses', { name: 'Villa One', type: 'VILLA' });

      expect(first.body.business.id).toBe(second.body.business.id);
      expect(first.body.created).toBe(true);
      expect(second.body.created).toBe(false);
      expect(await ctx.prisma.business.count()).toBe(1);
    });

    it('returns the same workspace when two submits race', async () => {
      const user = await createVerifiedUser(ctx);

      const [a, b] = await Promise.all([
        user.client.post('/businesses', { name: 'Double Click Villa', type: 'VILLA' }),
        user.client.post('/businesses', { name: 'Double Click Villa', type: 'VILLA' }),
      ]);

      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(a.body.business.id).toBe(b.body.business.id);
      expect(await ctx.prisma.business.count()).toBe(1);

      const owners = await ctx.prisma.membership.count({ where: { role: 'OWNER' } });
      expect(owners).toBe(1);
    });

    it('never claims a pre-existing business that happens to share the name', async () => {
      // Stands in for the seeded YARA RETREAT row on the development branch:
      // a business that exists with no owner membership.
      const preexisting = await ctx.prisma.business.create({
        data: { displayName: 'YARA RETREAT', slug: 'yara-retreat', type: 'VILLA' },
      });

      const user = await createVerifiedUser(ctx);
      const response = await user.client.post('/businesses', {
        name: 'YARA RETREAT',
        type: 'VILLA',
      });

      expect(response.status).toBe(201);
      expect(response.body.business.id).not.toBe(preexisting.id);
      // A distinct slug, so the two rows coexist.
      expect(response.body.business.slug).not.toBe('yara-retreat');

      // Nobody was given a membership of the pre-existing business.
      const claimed = await ctx.prisma.membership.count({
        where: { businessId: preexisting.id },
      });
      expect(claimed).toBe(0);
    });

    it('reports the role to the member who enters the workspace', async () => {
      const owner = await createOwnerWithBusiness(ctx, { name: 'Role Villa' });

      const response = await owner.client.get(`/businesses/${owner.businessId}`);

      expect(response.status).toBe(200);
      expect(response.body.role).toBe('OWNER');
      expect(response.body.business.displayName).toBe('Role Villa');
    });
  });

  describe('public health endpoint', () => {
    it('is reachable without a session and reports only a status', async () => {
      const anonymous = createClient(ctx.baseUrl);

      const response = await anonymous.get('/health');

      expect(response.status).toBe(200);
      expect(response.body.status).toBe('ok');
      // Infrastructure detail must not be public.
      expect(response.body).not.toHaveProperty('database');
      expect(JSON.stringify(response.body)).not.toMatch(/PostgreSQL|neon|serverVersion/i);
    });
  });
});

/** The reset mail is sent just after the 202, so give it a moment to arrive. */
async function waitForToken(ctx: TestApp, email: string, fragment: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const message = ctx.mail
      .list()
      .find(
        (candidate) =>
          candidate.to.toLowerCase() === email.toLowerCase() &&
          candidate.actionUrl?.includes(fragment),
      );
    if (message?.actionUrl) {
      return new URL(message.actionUrl).searchParams.get('token') as string;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`No ${fragment} mail arrived for ${email}`);
}
