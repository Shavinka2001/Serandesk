import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app.factory.js';
import { MailService } from '../src/mail/mail.service.js';

/**
 * Integration-test harness.
 *
 * Runs the real application against the isolated Neon `test` branch, over real
 * HTTP on an ephemeral port, so sessions, cookies, guards and policies all
 * behave as they do in production. Nothing is stubbed except mail delivery,
 * which `.env.test` sets to the in-process transport.
 */

export type TestApp = {
  app: INestApplication;
  prisma: PrismaClient;
  mail: MailService;
  baseUrl: string;
  close(): Promise<void>;
};

/** Every table the tests touch, in an order that CASCADE can resolve. */
const TABLES = [
  'audit_log',
  'business_logo',
  'payment',
  'bill_line',
  'bill',
  'invoice_sequence',
  'menu_item',
  'exchange_rate',
  'guest_message',
  'message_template',
  'guest_check_out',
  'guest_check_in',
  'room_block',
  'season_rate',
  'rate_season',
  'booking',
  'channel_feed',
  'invitation',
  'membership',
  'email_token',
  'session',
  'room',
  'property',
  'business',
  '"user"',
];

export async function startTestApp(): Promise<TestApp> {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set. Run the tests through "npm run test:e2e".');
  }

  const app = await createApp();
  await app.listen(0);

  const server = app.getHttpServer();
  const address = server.address() as AddressInfo;
  const prisma = new PrismaClient();

  return {
    app,
    prisma,
    mail: app.get(MailService),
    baseUrl: `http://127.0.0.1:${address.port}/api`,
    async close() {
      await prisma.$disconnect();
      await app.close();
    },
  };
}

/**
 * Empties the tables between tests so each one starts from a known state.
 *
 * Guarded on the branch name: this truncates everything, and must never be
 * pointed at the development or production branch by a stray env file.
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  const branch = process.env.NEON_BRANCH;
  if (branch !== 'test') {
    throw new Error(
      `Refusing to truncate: NEON_BRANCH is "${branch ?? 'unset'}", expected "test". ` +
        'Integration tests only run against the isolated test branch.',
    );
  }

  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`,
  );
}

// ---------------------------------------------------------------------------
// HTTP client with a cookie jar
// ---------------------------------------------------------------------------

export type Client = {
  get(path: string): Promise<Response_>;
  post(path: string, body?: unknown): Promise<Response_>;
  put(path: string, body?: unknown): Promise<Response_>;
  patch(path: string, body?: unknown): Promise<Response_>;
  del(path: string): Promise<Response_>;
  /** Sends raw bytes (a logo) with the given content type. */
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<Response_>;
  /** True once this client holds a session cookie. */
  hasSession(): boolean;
};

type Response_ = { status: number; body: any };

/**
 * One client per signed-in person. Cookies are captured and replayed by hand
 * rather than with a browser-like agent, so `Secure` attributes do not change
 * behaviour over plain HTTP in the test environment.
 */
export function createClient(baseUrl: string): Client {
  let cookie = '';

  async function call(
    path: string,
    method: string,
    body?: unknown,
    raw?: { bytes: Uint8Array; contentType: string },
  ): Promise<Response_> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': raw ? raw.contentType : 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: raw ? Buffer.from(raw.bytes) : body === undefined ? undefined : JSON.stringify(body),
    });

    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const pair = raw.split(';')[0];
      const [, value] = pair.split('=');
      // An empty value is the server clearing the cookie on sign-out.
      cookie = value ? pair : '';
    }

    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    return { status: response.status, body: parsed };
  }

  return {
    get: (path) => call(path, 'GET'),
    post: (path, body) => call(path, 'POST', body),
    put: (path, body) => call(path, 'PUT', body),
    patch: (path, body) => call(path, 'PATCH', body),
    del: (path) => call(path, 'DELETE'),
    upload: (path, bytes, contentType) => call(path, 'PUT', undefined, { bytes, contentType }),
    hasSession: () => cookie !== '',
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let counter = 0;
export function uniqueEmail(prefix: string): string {
  counter += 1;
  return `${prefix}.${Date.now()}.${counter}@example.test`;
}

export const TEST_PASSWORD = 'correct-horse-battery-staple';

/** Pulls the `?token=` out of the most recent message sent to an address. */
export function tokenFromMail(mail: MailService, email: string, pathFragment: string): string {
  const message = mail
    .list()
    .find(
      (candidate) =>
        candidate.to.toLowerCase() === email.toLowerCase() &&
        candidate.actionUrl?.includes(pathFragment),
    );

  if (!message?.actionUrl) {
    throw new Error(`No "${pathFragment}" message was sent to ${email}`);
  }

  const token = new URL(message.actionUrl).searchParams.get('token');
  if (!token) throw new Error(`No token on the ${pathFragment} link for ${email}`);
  return token;
}

/** Registers an account, verifies its address and signs it in. */
export async function createVerifiedUser(
  ctx: TestApp,
  options: { email?: string; name?: string } = {},
): Promise<{ client: Client; email: string; userId: string }> {
  const email = options.email ?? uniqueEmail('user');
  const name = options.name ?? 'Test Person';
  const client = createClient(ctx.baseUrl);

  const registered = await client.post('/auth/register', {
    email,
    name,
    password: TEST_PASSWORD,
  });
  if (registered.status !== 201) {
    throw new Error(`register failed: ${registered.status} ${JSON.stringify(registered.body)}`);
  }

  const token = tokenFromMail(ctx.mail, email, 'verify-email');
  const verified = await client.post('/auth/verify-email', { token });
  if (verified.status !== 200) {
    throw new Error(`verify failed: ${verified.status} ${JSON.stringify(verified.body)}`);
  }

  const signedIn = await client.post('/auth/sign-in', { email, password: TEST_PASSWORD });
  if (signedIn.status !== 200) {
    throw new Error(`sign-in failed: ${signedIn.status} ${JSON.stringify(signedIn.body)}`);
  }

  return { client, email, userId: registered.body.user.id };
}

/** A verified owner with a business of their own. */
export async function createOwnerWithBusiness(
  ctx: TestApp,
  options: { name?: string; type?: 'VILLA' | 'RESTAURANT'; email?: string } = {},
): Promise<{ client: Client; email: string; userId: string; businessId: string }> {
  const user = await createVerifiedUser(ctx, { email: options.email });

  const created = await user.client.post('/businesses', {
    name: options.name ?? 'Test Villa',
    type: options.type ?? 'VILLA',
  });
  if (created.status !== 201) {
    throw new Error(`business create failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  return { ...user, businessId: created.body.business.id };
}

/**
 * The business's founding property: the one `POST /businesses` wrote with it.
 *
 * Read rather than created, so the tests work with the same property the
 * application gives a real new owner.
 */
export async function firstPropertyId(ctx: TestApp, businessId: string): Promise<string> {
  const property = await ctx.prisma.property.findFirst({
    where: { businessId },
    orderBy: { createdAt: 'asc' },
  });

  if (!property) throw new Error(`business ${businessId} has no property`);
  return property.id;
}

/**
 * A second property for a business, written directly.
 *
 * There is no property-creation endpoint in this milestone, and the room
 * uniqueness rule is per property, so proving it needs two of them.
 */
export async function addProperty(
  ctx: TestApp,
  businessId: string,
  options: { name?: string; slug?: string; kind?: 'VILLA' | 'RESTAURANT' } = {},
): Promise<string> {
  counter += 1;
  const slug = options.slug ?? `extra-property-${Date.now()}-${counter}`;

  const property = await ctx.prisma.property.create({
    data: {
      businessId,
      name: options.name ?? 'Second Property',
      slug,
      kind: options.kind ?? 'VILLA',
    },
  });

  return property.id;
}

/** Invites an address as Reception and returns the live token. */
export async function inviteReception(
  ctx: TestApp,
  owner: Client,
  businessId: string,
  email: string,
): Promise<{ invitationId: string; token: string }> {
  const invited = await owner.post(`/businesses/${businessId}/team/invitations`, {
    email,
    role: 'RECEPTION',
  });
  if (invited.status !== 201) {
    throw new Error(`invite failed: ${invited.status} ${JSON.stringify(invited.body)}`);
  }

  return {
    invitationId: invited.body.invitation.invitationId,
    token: tokenFromMail(ctx.mail, email, 'invite'),
  };
}
