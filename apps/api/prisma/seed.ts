/**
 * Seeds the real pilot tenant: YARA RETREAT in Hiriketiya, Sri Lanka.
 *
 * This is live configuration, not demo data - no sample bookings, guests or
 * figures are created. Safe to run repeatedly.
 */
import { PrismaClient, PropertyKind } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const business = await prisma.business.upsert({
    where: { slug: 'yara-retreat' },
    update: { displayName: 'YARA RETREAT' },
    create: {
      displayName: 'YARA RETREAT',
      slug: 'yara-retreat',
      timezone: 'Asia/Colombo',
      currency: 'LKR',
    },
  });

  const property = await prisma.property.upsert({
    where: {
      businessId_slug: {
        businessId: business.id,
        slug: 'yara-retreat-hiriketiya',
      },
    },
    update: {
      name: 'YARA RETREAT',
      locality: 'Hiriketiya',
      country: 'Sri Lanka',
    },
    create: {
      businessId: business.id,
      name: 'YARA RETREAT',
      slug: 'yara-retreat-hiriketiya',
      kind: PropertyKind.VILLA,
      locality: 'Hiriketiya',
      country: 'Sri Lanka',
    },
  });

  console.log(`Seeded business ${business.displayName} (${business.slug})`);
  console.log(
    `Seeded property ${property.name} - ${property.locality}, ${property.country}`,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
