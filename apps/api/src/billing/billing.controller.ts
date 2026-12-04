import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  type ExecutionContext,
} from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { BillsService } from './bills.service.js';
import { ExchangeRateService } from './exchange-rate.service.js';
import { MenuService } from './menu.service.js';
import type { AuthUser } from '../auth/auth.types.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

/** The villa's menus. Everyone reads them; the Owner changes them. */
@Controller('businesses/:businessId/menu')
export class MenuController {
  constructor(private readonly menu: MenuService) {}

  @Can(BusinessPolicy, 'viewBookings', businessIdOf)
  @Get()
  async list(@Param('businessId') businessId: string) {
    return this.menu.list(requireUuid(businessId, 'businessId'));
  }

  @Can(BusinessPolicy, 'manageMenu', businessIdOf)
  @Post()
  @HttpCode(201)
  async create(
    @Param('businessId') businessId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.menu.create(actor, requireUuid(businessId, 'businessId'), body);
  }

  /** Renames, reprices, retires (`active: false`) or restores a dish. */
  @Can(BusinessPolicy, 'manageMenu', businessIdOf)
  @Patch(':itemId')
  async update(
    @Param('businessId') businessId: string,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.menu.update(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(itemId, 'itemId'),
      body,
    );
  }
}

/** The dollar rate. Everyone reads it; the Owner sets the house rate. */
@Controller('businesses/:businessId/exchange-rate')
export class ExchangeRateController {
  constructor(private readonly rates: ExchangeRateService) {}

  @Can(BusinessPolicy, 'viewBookings', businessIdOf)
  @Get()
  async current(@Param('businessId') businessId: string) {
    return { rate: await this.rates.current(requireUuid(businessId, 'businessId')) };
  }

  /** Fetches the market rate now. Says whether it worked. */
  @Can(BusinessPolicy, 'manageRates', businessIdOf)
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Param('businessId') businessId: string) {
    return this.rates.refresh(requireUuid(businessId, 'businessId'));
  }

  @Can(BusinessPolicy, 'manageRates', businessIdOf)
  @Put('house')
  @HttpCode(200)
  async setHouse(
    @Param('businessId') businessId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.rates.setHouse(
      actor,
      requireUuid(businessId, 'businessId'),
      (body as Record<string, unknown> | null)?.rate,
    );
  }

  /** Back to the market rate. */
  @Can(BusinessPolicy, 'manageRates', businessIdOf)
  @Delete('house')
  @HttpCode(200)
  async clearHouse(@Param('businessId') businessId: string, @CurrentUser() actor: AuthUser) {
    return this.rates.clearHouse(actor, requireUuid(businessId, 'businessId'));
  }
}

/**
 * A stay's bill. Owner and Reception run it; only the Owner reopens a final
 * one. Every add carries a `requestKey`, so a retry adds once.
 */
@Controller('businesses/:businessId/bookings/:bookingId/bill')
export class BillsController {
  constructor(private readonly bills: BillsService) {}

  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Get()
  async read(@Param('businessId') businessId: string, @Param('bookingId') bookingId: string) {
    return this.bills.read(requireUuid(businessId, 'businessId'), requireUuid(bookingId, 'bookingId'));
  }

  /** `{ amount, currency, collectedBy }`, any of them. */
  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Put('room')
  @HttpCode(200)
  async setRoom(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Body() body: unknown,
  ) {
    return this.bills.setRoom(
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      body,
    );
  }

  /** `{ menuItemId, quantity, requestKey }` or `{ description, unitPrice, quantity, requestKey }`. */
  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Post('lines')
  @HttpCode(201)
  async addLine(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.bills.addLine(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      body,
    );
  }

  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Delete('lines/:lineId')
  @HttpCode(200)
  async removeLine(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Param('lineId') lineId: string,
  ) {
    return this.bills.removeLine(
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      requireUuid(lineId, 'lineId'),
    );
  }

  /** `{ amount, method, note?, requestKey }`, in rupees. */
  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Post('payments')
  @HttpCode(201)
  async addPayment(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.bills.addPayment(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      body,
    );
  }

  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Delete('payments/:paymentId')
  @HttpCode(200)
  async removePayment(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @Param('paymentId') paymentId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.bills.removePayment(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
      requireUuid(paymentId, 'paymentId'),
    );
  }

  @Can(BusinessPolicy, 'handleBills', businessIdOf)
  @Post('finalize')
  @HttpCode(200)
  async finalize(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.bills.finalize(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
    );
  }

  @Can(BusinessPolicy, 'reopenBills', businessIdOf)
  @Post('reopen')
  @HttpCode(200)
  async reopen(
    @Param('businessId') businessId: string,
    @Param('bookingId') bookingId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.bills.reopen(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(bookingId, 'bookingId'),
    );
  }
}

/** The guest's own link to their bill. The token is the access control. */
@Controller('public/bills')
export class PublicBillController {
  constructor(private readonly bills: BillsService) {}

  @Public()
  @Get(':token')
  @Header('cache-control', 'no-store')
  async read(@Param('token') token: string) {
    return { bill: await this.bills.publicView(token) };
  }
}
