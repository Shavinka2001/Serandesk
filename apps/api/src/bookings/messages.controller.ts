import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  type ExecutionContext,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { MessageKind } from '@prisma/client';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { MESSAGE_KINDS } from './message-templates.js';
import { fieldError, MessagesService } from './messages.service.js';
import type { AuthUser } from '../auth/auth.types.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

/** A kind from the path, in either case: `welcome` or `WELCOME`. */
function requireKind(value: unknown, field = 'kind'): MessageKind {
  const upper = typeof value === 'string' ? value.trim().toUpperCase().replace(/-/g, '_') : '';
  if (!(MESSAGE_KINDS as readonly string[]).includes(upper)) {
    throw fieldError(field, 'Choose one of the messages: confirmation, before arrival, welcome, thank you or bill.');
  }
  return upper as MessageKind;
}

/**
 * The villa's message wording. Everyone reads it - it is what the desk
 * sends - and only an Owner changes it.
 */
@Controller('businesses/:businessId/message-templates')
export class MessageTemplatesController {
  constructor(private readonly messages: MessagesService) {}

  @Can(BusinessPolicy, 'viewBookings', businessIdOf)
  @Get()
  async list(@Param('businessId') businessId: string) {
    return this.messages.templates(requireUuid(businessId, 'businessId'));
  }

  @Can(BusinessPolicy, 'manageMessages', businessIdOf)
  @Put(':kind')
  @HttpCode(200)
  async save(
    @Param('businessId') businessId: string,
    @Param('kind') kind: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.messages.saveTemplate(
      actor,
      requireUuid(businessId, 'businessId'),
      requireKind(kind),
      (body as Record<string, unknown> | null)?.body,
    );
  }

  /** Back to the standard wording. */
  @Can(BusinessPolicy, 'manageMessages', businessIdOf)
  @Delete(':kind')
  @HttpCode(200)
  async reset(
    @Param('businessId') businessId: string,
    @Param('kind') kind: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.messages.resetTemplate(actor, requireUuid(businessId, 'businessId'), requireKind(kind));
  }
}

/** A stay's WhatsApp number, and the messages opened for it. Owner and Reception. */
@Controller('businesses/:businessId/bookings/:bookingId')
export class GuestMessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Can(BusinessPolicy, 'messageGuests', businessIdOf)
  @Get('messages')
  async history(@Param('businessId') businessId: string, @Param('bookingId') bookingId: string) {
    return this.messages.history(
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
    );
  }

  /** Notes a message opened in WhatsApp. 201 with the stay's history. */
  @Can(BusinessPolicy, 'messageGuests', businessIdOf)
  @Post('messages')
  @HttpCode(201)
  async record(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.messages.record(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      requireKind((body as Record<string, unknown> | null)?.kind),
    );
  }

  /** Sets or clears the guest's number. Answers with the stay. */
  @Can(BusinessPolicy, 'messageGuests', businessIdOf)
  @Put('guest-phone')
  @HttpCode(200)
  async setPhone(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Body() body: unknown,
  ) {
    return this.messages.setPhone(
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      (body as Record<string, unknown> | null)?.guestPhone,
    );
  }
}
