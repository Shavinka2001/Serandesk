/**
 * Proves the Neon connection works end to end: a real read, a real write, and a
 * rollback that leaves no residue.
 *
 * Run with: npm run db:verify   (from the repository root)
 *
 * Never prints the connection string.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

class Rollback extends Error {}

async function main() {
  let failures = 0;
  const check = (name: string, passed: boolean, detail: string) => {
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
    if (!passed) failures += 1;
  };

  // 1. Read: a real query executed by the Postgres server.
  const [meta] = await prisma.$queryRaw<
    { version: string; db: string; now: Date }[]
  >`
    SELECT version() AS version, current_database() AS db, now() AS now
  `;
  check(
    'server reachable',
    Boolean(meta),
    `${meta?.version.split(' on ')[0]}, database "${meta?.db}"`,
  );

  // 2. Read: the seeded pilot property, through the Prisma model layer.
  const property = await prisma.property.findFirst({
    include: { business: true },
  });
  check(
    'pilot property readable',
    property?.name === 'YARA RETREAT',
    `${property?.name} - ${property?.locality}, currency ${property?.business.currency}`,
  );

  // 3. Write: insert and read back inside a transaction, then roll it back so
  //    the real data is untouched.
  const probeSlug = `connection-probe-${Date.now()}`;
  let wroteAndRead = false;
  try {
    await prisma.$transaction(async (tx) => {
      const created = await tx.business.create({
        data: { displayName: 'Connection probe', slug: probeSlug },
      });
      const readBack = await tx.business.findUnique({
        where: { id: created.id },
      });
      wroteAndRead = readBack?.slug === probeSlug;
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  check(
    'write accepted',
    wroteAndRead,
    'inserted a row and read it back inside a transaction',
  );

  // 4. Confirm the rollback actually discarded the probe row.
  const leftover = await prisma.business.findUnique({
    where: { slug: probeSlug },
  });
  check(
    'rollback clean',
    leftover === null,
    'probe row is not present after rollback',
  );

  // 5. Confirm the schema the app depends on is present and readable.
  const businesses = await prisma.business.count();
  const properties = await prisma.property.count();
  const users = await prisma.user.count();
  const memberships = await prisma.membership.count();
  check(
    'application tables readable',
    businesses >= 1 && properties >= 1,
    `${businesses} business(es), ${properties} propertie(s), ${users} user(s), ${memberships} membership(s)`,
  );

  console.log(
    failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`,
  );
  return failures;
}

main()
  .then(async (failures) => {
    await prisma.$disconnect();
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch(async (error) => {
    console.error(
      'Verification could not run:',
      error instanceof Error ? error.message : error,
    );
    await prisma.$disconnect();
    process.exit(1);
  });
