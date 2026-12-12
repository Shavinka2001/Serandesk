import { Body, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { parseCheckIn } from './check-in.input.js';
import { CheckInService } from './check-in.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * A stay's check-in: the guest who actually arrived.
 *
 * Owner and Reception, through `checkIn`. The record holds an identity
 * document, so it is never part of a booking list - it is read here, one stay
 * at a time, by the people doing the check-in.
 */
@Controller('businesses/:businessId/bookings/:bookingId/check-in')
export class CheckInController {
  constructor(
    private readonly checkIns: CheckInService,
    private readonly policy: BusinessPolicy,
  ) {}

  /** The stay, and what was recorded at check-in (null until it happens). */
  @Can(BusinessPolicy, 'checkIn', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async read(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
  ) {
    return this.checkIns.read(
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(bookingIdParam, 'bookingId'),
    );
  }

  /**
   * Checks the guest in, or corrects what was recorded.
   *
   * PUT because it is: the body is the whole record, and sending it again
   * leaves the same record. `firstCheckIn` says which of the two happened.
   *
   * A form with faults answers 400 with `errors`, one sentence per field, all
   * at once. A stay that has not started or was cancelled is 409, and so is
   * one that has ended - unless the caller is the Owner, who may record a
   * past stay after the fact.
   */
  @Can(BusinessPolicy, 'checkIn', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Put()
  @HttpCode(200)
  async save(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const bookingId = requireUuid(bookingIdParam, 'bookingId');

    const input = parseCheckIn(body);
    const mayRecordPast = await this.policy.recordPastStays(actor, businessId);

    return this.checkIns.save(actor, businessId, bookingId, input, { mayRecordPast });
  }
}
