import { randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BusinessStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { fieldError } from '../common/field-error.js';
import { MAX_LOGO_BYTES, MAX_LOGO_SIDE, MIN_LOGO_SIDE, sniffImage } from '../common/image.js';
import { normalizePhone } from '../common/phone.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BusinessesService, type BusinessSummary } from './businesses.service.js';
import type { AuthUser } from '../auth/auth.types.js';

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/**
 * The villa's own details - its name, how guests reach it, and its logo -
 * which the Owner keeps on the Settings page.
 *
 * Every fault in a save is reported at once, beside its field. The logo is
 * read from its own bytes (see `sniffImage`), stored in the database, and
 * served under a key that changes with every upload, so browsers may keep it
 * for good and a new logo is never hidden behind an old copy.
 */
@Injectable()
export class BusinessSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly businesses: BusinessesService,
  ) {}

  async update(businessId: string, actor: AuthUser, body: unknown): Promise<BusinessSummary> {
    const changes = parseDetails(body);

    if (Object.keys(changes).length > 0) {
      await this.prisma.$transaction(async (tx) => {
        await tx.business.update({ where: { id: businessId }, data: changes });
        await this.audit.record(
          {
            action: 'business.updated',
            actorUserId: actor.id,
            businessId,
            metadata: { fields: Object.keys(changes) },
          },
          tx,
        );
      });
    }

    return this.summary(businessId);
  }

  async setLogo(businessId: string, actor: AuthUser, body: unknown): Promise<BusinessSummary> {
    if (!(body instanceof Buffer) || body.length === 0) {
      throw fieldError('logo', 'Choose a PNG, JPEG or WebP image.');
    }
    if (body.length > MAX_LOGO_BYTES) {
      throw fieldError('logo', 'The image is larger than 512 KB. Choose a smaller one.');
    }
    const image = sniffImage(body);
    if (!image) {
      throw fieldError('logo', 'That file is not a PNG, JPEG or WebP image. SVG and GIF are not accepted.');
    }
    if (Math.min(image.width, image.height) < MIN_LOGO_SIDE) {
      throw fieldError('logo', `The image is too small (${image.width} × ${image.height}). Use one at least 64 pixels across.`);
    }
    if (Math.max(image.width, image.height) > MAX_LOGO_SIDE) {
      throw fieldError('logo', `The image is too large (${image.width} × ${image.height}). Use one at most 4096 pixels across.`);
    }

    const logo = {
      key: randomBytes(16).toString('hex'),
      contentType: image.type,
      data: new Uint8Array(body),
      width: image.width,
      height: image.height,
      updatedAt: new Date(),
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.businessLogo.upsert({
        where: { businessId },
        create: { businessId, ...logo },
        update: logo,
      });
      await this.audit.record(
        {
          action: 'business.logo_set',
          actorUserId: actor.id,
          businessId,
          metadata: { type: image.type, width: image.width, height: image.height, bytes: body.length },
        },
        tx,
      );
    });

    return this.summary(businessId);
  }

  /** Removing a logo that is already gone is not an error: the answer is the same. */
  async removeLogo(businessId: string, actor: AuthUser): Promise<BusinessSummary> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.businessLogo.deleteMany({ where: { businessId } });
      if (count > 0) {
        await this.audit.record(
          { action: 'business.logo_removed', actorUserId: actor.id, businessId },
          tx,
        );
      }
    });
    return this.summary(businessId);
  }

  /** The logo's bytes, for anyone with its key; nothing for a suspended business. */
  async publicLogo(key: string): Promise<{ contentType: string; data: Buffer }> {
    if (!/^[0-9a-f]{32}$/.test(key)) throw new NotFoundException('Logo not found.');
    const row = await this.prisma.businessLogo.findUnique({
      where: { key },
      select: { contentType: true, data: true, business: { select: { status: true } } },
    });
    if (!row || row.business.status !== BusinessStatus.ACTIVE) {
      throw new NotFoundException('Logo not found.');
    }
    return { contentType: row.contentType, data: Buffer.from(row.data) };
  }

  private async summary(businessId: string): Promise<BusinessSummary> {
    const business = await this.businesses.findById(businessId);
    if (!business) throw new NotFoundException('Business not found.');
    return business;
  }
}

type DetailChanges = {
  displayName?: string;
  address?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
};

/** The fields sent, checked together. A field left out is left as it is. */
export function parseDetails(body: unknown): DetailChanges {
  const source = (body ?? {}) as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const out: DetailChanges = {};

  if (source.displayName !== undefined) {
    const name = typeof source.displayName === 'string' ? source.displayName.trim().replace(/\s+/g, ' ') : '';
    if (name.length < 2) errors.displayName = 'Enter the villa’s name, at least 2 characters.';
    else if (name.length > 120) errors.displayName = 'Use at most 120 characters.';
    else out.displayName = name;
  }

  if (source.address !== undefined) {
    if (source.address === null || source.address === '') out.address = null;
    else if (typeof source.address !== 'string') errors.address = 'Must be text.';
    else {
      // Line breaks are kept: an address is written on several lines.
      const text = source.address
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/\s+/g, ' '))
        .filter(Boolean)
        .join('\n');
      if (text.length > 300) errors.address = 'Use at most 300 characters.';
      else out.address = text || null;
    }
  }

  if (source.contactPhone !== undefined) {
    if (source.contactPhone === null || source.contactPhone === '') out.contactPhone = null;
    else {
      const phone = typeof source.contactPhone === 'string' ? normalizePhone(source.contactPhone) : null;
      if (!phone) errors.contactPhone = 'Enter a phone number like +94 77 123 4567 or 077 123 4567.';
      else out.contactPhone = phone;
    }
  }

  if (source.contactEmail !== undefined) {
    if (source.contactEmail === null || source.contactEmail === '') out.contactEmail = null;
    else {
      const email = typeof source.contactEmail === 'string' ? source.contactEmail.trim().toLowerCase() : '';
      if (!EMAIL.test(email) || email.length > 254) errors.contactEmail = 'Enter an email address like stay@yourvilla.com.';
      else out.contactEmail = email;
    }
  }

  const count = Object.keys(errors).length;
  if (count > 0) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: count === 1 ? Object.values(errors)[0] : `${count} details need attention.`,
      errors,
    });
  }
  return out;
}
