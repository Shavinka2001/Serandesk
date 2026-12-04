/**
 * Grants or revokes the Platform Super Admin privilege.
 *
 * This is the ONLY way the flag is ever set. There is no API route, no
 * registration option and no invitation path that can grant it: the column
 * keeps its default of false everywhere else in the codebase.
 *
 * It is an operator action, run from a terminal with database credentials:
 *
 *   npm run admin:grant  -- owner@example.com
 *   npm run admin:revoke -- owner@example.com
 *
 * The account must already exist and have a verified email address, so the
 * privilege cannot be attached to an address nobody has proved they control.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const revoke = process.env.SERANDESK_ADMIN_REVOKE === '1';
  const rawEmail = process.argv[2];

  if (!rawEmail) {
    console.error('Usage: npm run admin:grant -- <email>');
    process.exitCode = 2;
    return;
  }

  const email = rawEmail.normalize('NFC').trim().toLowerCase();

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, name: true, emailVerified: true, isSuperAdmin: true },
  });

  if (!user) {
    console.error(`No account found for ${email}. Register and verify it first.`);
    process.exitCode = 1;
    return;
  }

  if (!revoke && !user.emailVerified) {
    console.error(
      `${email} has not verified its email address yet. Verify it before granting platform access.`,
    );
    process.exitCode = 1;
    return;
  }

  const target = !revoke;

  if (user.isSuperAdmin === target) {
    console.log(`${email} is already ${target ? 'a Super Admin' : 'a normal account'}. Nothing to do.`);
    return;
  }

  await prisma.user.update({ where: { id: user.id }, data: { isSuperAdmin: target } });

  // Recorded without an actor: this happened outside any request.
  await prisma.auditLog.create({
    data: {
      action: target ? 'platform.super_admin_granted' : 'platform.super_admin_revoked',
      targetUserId: user.id,
      targetEmail: user.email,
      metadata: { grantedBy: 'operator-cli' },
    },
  });

  console.log(
    target
      ? `${email} is now a Platform Super Admin. Existing sessions pick this up on their next request.`
      : `${email} is no longer a Platform Super Admin.`,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error instanceof Error ? error.message : error);
    await prisma.$disconnect();
    process.exit(1);
  });
