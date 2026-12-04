import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { CheckOutService, parseCheckOut } from './check-out.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * A stay's check-out: the guest leaving, and the bill settled with it.
 *
 * Owner and Reception, through `checkOut`.
 */
@Controller('businesses/:businessId/bookings/:bookingId/check-out')
export class CheckOutController {
  constructor(private readonly checkOuts: CheckOutService) {}

  /** The stay, its bill, and the check-out (null until it happens). */
  @Can(BusinessPolicy, 'checkOut', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Get()
  async read(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
  ) {
    return this.checkOuts.read(
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(bookingIdParam, 'bookingId'),
    );
  }

  /**
   * Checks the guest out, finalising the bill with it.
   *
   * `{ balanceNote?, expectedDue? }`. Safe to repeat: a stay already checked
   * out answers 200 with `alreadyCheckedOut: true`. A balance left owing
   * without a note is 400 on `balanceNote`; a cancelled or never checked-in
   * stay, a bill that cannot be finalised, an overpaid bill, or a balance
   * that is no longer `expectedDue` is 409 with a sentence.
   */
  @Can(BusinessPolicy, 'checkOut', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Post()
  @HttpCode(200)
  async checkOut(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const businessId = requireUuid(businessIdParam, 'businessId');
    const bookingId = requireUuid(bookingIdParam, 'bookingId');

    return this.checkOuts.checkOut(actor, businessId, bookingId, parseCheckOut(body));
  }

  /** Undoes a check-out pressed by mistake. Safe to repeat. The bill stays final. */
  @Can(BusinessPolicy, 'checkOut', (context) => [
    context.switchToHttp().getRequest().params.businessId,
  ])
  @Delete()
  @HttpCode(200)
  async undo(
    @Param('businessId') businessIdParam: string,
    @Param('bookingId') bookingIdParam: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.checkOuts.undo(
      actor,
      requireUuid(businessIdParam, 'businessId'),
      requireUuid(bookingIdParam, 'bookingId'),
    );
  }
}
