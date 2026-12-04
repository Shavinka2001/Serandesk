import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookingStatus, BusinessType, MessageKind, PropertyKind } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { fieldError } from '../common/field-error.js';
import { normalizePhone, PHONE_HINT } from '../common/phone.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BookingsService, type BookingSummary } from './bookings.service.js';
import {
  DEFAULT_TEMPLATES,
  MESSAGE_KINDS,
  PLACEHOLDERS,
  templateProblem,
} from './message-templates.js';
import type { AuthUser } from '../auth/auth.types.js';

export type TemplateView = {
  kind: MessageKind;
  body: string;
  /** False while the villa uses the standard wording. */
  custom: boolean;
  /** The standard wording, so the screen can offer it back. */
  standard: string;
  updatedAt: Date | null;
};

export type MessageEntry = {
  id: string;
  kind: MessageKind;
  sentAt: Date;
  sentBy: { id: string; name: string } | null;
};

/**
 * WhatsApp messages to guests, sent by click-to-chat.
 *
 * Nothing here talks to WhatsApp. The villa's wording is kept, the guest's
 * number is kept in the one form a link can use, and each message the desk
 * opens is noted against the stay - so the next person on shift can see the
 * guest has already been welcomed.
 */
@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
  ) {}

  /** Every kind, with the villa's wording where it has one. */
  async templates(businessId: string): Promise<{
    villa: string;
    placeholders: readonly string[];
    templates: TemplateView[];
  }> {
    const business = await this.requireVilla(businessId);
    const rows = await this.prisma.messageTemplate.findMany({
      where: { businessId: business.id },
      select: { kind: true, body: true, updatedAt: true },
    });
    const byKind = new Map(rows.map((row) => [row.kind, row]));

    return {
      villa: business.displayName,
      placeholders: PLACEHOLDERS,
      templates: MESSAGE_KINDS.map((kind) => {
        const row = byKind.get(kind);
        return {
          kind,
          body: row?.body ?? DEFAULT_TEMPLATES[kind],
          custom: Boolean(row),
          standard: DEFAULT_TEMPLATES[kind],
          updatedAt: row?.updatedAt ?? null,
        };
      }),
    };
  }

  async saveTemplate(
    actor: AuthUser,
    businessId: string,
    kind: MessageKind,
    rawBody: unknown,
  ): Promise<{ template: TemplateView }> {
    const business = await this.requireVilla(businessId);

    const body =
      typeof rawBody === 'string' ? rawBody.replace(/\r\n?/g, '\n').trim() : '';
    const problem = templateProblem(kind, body);
    if (problem) throw fieldError('body', problem);

    const row = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.messageTemplate.upsert({
        where: { businessId_kind: { businessId: business.id, kind } },
        create: { businessId: business.id, kind, body, updatedByUserId: actor.id },
        update: { body, updatedByUserId: actor.id },
        select: { body: true, updatedAt: true },
      });

      await this.audit.record(
        {
          action: 'message_template.updated',
          actorUserId: actor.id,
          businessId: business.id,
          metadata: { kind },
        },
        tx,
      );

      return saved;
    });

    return {
      template: {
        kind,
        body: row.body,
        custom: true,
        standard: DEFAULT_TEMPLATES[kind],
        updatedAt: row.updatedAt,
      },
    };
  }

  /** Back to the standard wording. Safe to repeat. */
  async resetTemplate(
    actor: AuthUser,
    businessId: string,
    kind: MessageKind,
  ): Promise<{ template: TemplateView }> {
    const business = await this.requireVilla(businessId);

    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.messageTemplate.deleteMany({
        where: { businessId: business.id, kind },
      });
      if (removed.count > 0) {
        await this.audit.record(
          {
            action: 'message_template.reset',
            actorUserId: actor.id,
            businessId: business.id,
            metadata: { kind },
          },
          tx,
        );
      }
    });

    return {
      template: {
        kind,
        body: DEFAULT_TEMPLATES[kind],
        custom: false,
        standard: DEFAULT_TEMPLATES[kind],
        updatedAt: null,
      },
    };
  }

  /** The messages already opened for a stay, newest first. */
  async history(businessId: string, bookingId: string): Promise<{ messages: MessageEntry[] }> {
    const stay = await this.requireStay(businessId, bookingId);
    return { messages: await this.entries(stay.id) };
  }

  /**
   * Notes that a message was opened in WhatsApp for this stay.
   *
   * Called by the web app as the link opens. A cancelled stay is refused,
   * and so is one with no number, because no link could have been built.
   */
  async record(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    kind: MessageKind,
  ): Promise<{ message: MessageEntry; messages: MessageEntry[] }> {
    const stay = await this.requireStay(businessId, bookingId);

    if (stay.status !== BookingStatus.CONFIRMED) {
      throw new ConflictException('This booking has been cancelled, so the guest is not messaged from here.');
    }
    if (!stay.guestPhone) {
      throw new ConflictException('Add the guest’s WhatsApp number first.');
    }

    const created = await this.prisma.guestMessage.create({
      data: { bookingId: stay.id, kind, sentByUserId: actor.id },
      select: { id: true },
    });

    const messages = await this.entries(stay.id);
    const message = messages.find((entry) => entry.id === created.id)!;

    return { message, messages };
  }

  /**
   * Keeps the guest's number on the stay, brought to international form.
   * An empty value clears it.
   */
  async setPhone(
    businessId: string,
    bookingId: string,
    raw: unknown,
  ): Promise<{ booking: BookingSummary }> {
    const stay = await this.requireStay(businessId, bookingId);

    let guestPhone: string | null = null;
    if (raw !== null && raw !== undefined && !(typeof raw === 'string' && raw.trim() === '')) {
      guestPhone = typeof raw === 'string' ? normalizePhone(raw) : null;
      if (!guestPhone) throw fieldError('guestPhone', PHONE_HINT);
    }

    await this.prisma.booking.update({ where: { id: stay.id }, data: { guestPhone } });

    return { booking: await this.bookings.readBooking(stay.id) };
  }

  private async entries(bookingId: string): Promise<MessageEntry[]> {
    const rows = await this.prisma.guestMessage.findMany({
      where: { bookingId },
      orderBy: { sentAt: 'desc' },
      take: 50,
      select: {
        id: true,
        kind: true,
        sentAt: true,
        sentBy: { select: { id: true, name: true } },
      },
    });
    return rows;
  }

  private async requireVilla(businessId: string) {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId, type: BusinessType.VILLA },
      select: { id: true, displayName: true },
    });
    if (!business) throw new NotFoundException('This workspace does not message guests.');
    return business;
  }

  /** A stay of this business's villa; another business's is a 404. */
  private async requireStay(businessId: string, bookingId: string) {
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        property: {
          businessId,
          kind: PropertyKind.VILLA,
          business: { type: BusinessType.VILLA },
        },
      },
      select: { id: true, status: true, guestPhone: true },
    });
    if (!booking) throw new NotFoundException('Booking not found.');
    return booking;
  }
}

export { fieldError } from '../common/field-error.js';
