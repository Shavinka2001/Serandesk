import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  type ExecutionContext,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { requireIsoDate } from '../common/dates.js';
import { CURRENCIES, parseAmount, type Currency } from '../common/money.js';
import { requireString, requireUuid } from '../common/validate.js';
import { BusinessPolicy } from '../policies/business.policy.js';
import { RoomPricesService, type SeasonInput } from './room-prices.service.js';
import type { AuthUser } from '../auth/auth.types.js';

const businessIdOf = (context: ExecutionContext): readonly [string] => [
  context.switchToHttp().getRequest<{ params: { businessId: string } }>().params.businessId,
];

const AMOUNT_SENTENCE = 'Enter a price for one night, like 25000 or 180.50.';

/** A 400 naming every field at fault, the way the bill's own errors do. */
function fieldErrors(errors: Record<string, string>): BadRequestException {
  const fields = Object.keys(errors);
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    message:
      fields.length === 1 ? errors[fields[0]] : `${fields.length} prices need attention.`,
    errors,
  });
}

/** A price for one night: a positive amount, in minor units. */
function nightPrice(value: unknown): number | null {
  const amount = parseAmount(value);
  return amount !== null && amount > 0 ? amount : null;
}

function currencyOf(value: unknown): Currency | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!(CURRENCIES as readonly string[]).includes(raw)) {
    throw fieldErrors({ currency: 'Choose rupees (LKR) or US dollars (USD).' });
  }
  return raw as Currency;
}

function seasonInput(body: unknown): SeasonInput {
  const fields = (body ?? {}) as Record<string, unknown>;
  const name = requireString(body, 'name', { max: 40 });
  const start = requireIsoDate(fields.start, 'start');
  const end = requireIsoDate(fields.end, 'end');
  if (!Array.isArray(fields.rates)) throw new BadRequestException('rates: must be a list');

  const errors: Record<string, string> = {};
  const rates: SeasonInput['rates'] = [];
  for (const entry of fields.rates as unknown[]) {
    const roomId = requireUuid((entry as Record<string, unknown> | null)?.roomId, 'roomId');
    const amount = nightPrice((entry as Record<string, unknown>).amount);
    if (amount === null) errors[`room:${roomId}`] = AMOUNT_SENTENCE;
    else rates.push({ roomId, amount });
  }
  if (Object.keys(errors).length > 0) throw fieldErrors(errors);
  return { name, start, end, rates };
}

/**
 * The villa's room prices: each room's usual nightly price, and seasons.
 * Everyone reads them - the desk quotes from them - and the Owner sets them.
 */
@Controller('businesses/:businessId/room-prices')
export class RoomPricesController {
  constructor(private readonly prices: RoomPricesService) {}

  @Can(BusinessPolicy, 'viewBookings', businessIdOf)
  @Get()
  async overview(@Param('businessId') businessId: string) {
    return this.prices.overview(requireUuid(businessId, 'businessId'));
  }

  /** `?roomId=&arrival=&departure=`: one stay, priced night by night. */
  @Can(BusinessPolicy, 'viewBookings', businessIdOf)
  @Get('quote')
  async quote(
    @Param('businessId') businessId: string,
    @Query('roomId') roomId: unknown,
    @Query('arrival') arrival: unknown,
    @Query('departure') departure: unknown,
  ) {
    const from = requireIsoDate(arrival, 'arrival');
    const to = requireIsoDate(departure, 'departure');
    if (to <= from) throw new BadRequestException('departure: must be after the arrival');
    return this.prices.quote(requireUuid(businessId, 'businessId'), requireUuid(roomId, 'roomId'), from, to);
  }

  /**
   * `{ currency?, rooms: [{ roomId, nightlyRate }] }`. A rate of null or ""
   * clears that room's price. Every price is checked before any is saved.
   */
  @Can(BusinessPolicy, 'managePrices', businessIdOf)
  @Put()
  async setPrices(
    @Param('businessId') businessId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const fields = (body ?? {}) as Record<string, unknown>;
    const currency = currencyOf(fields.currency);
    const list = fields.rooms ?? [];
    if (!Array.isArray(list)) throw new BadRequestException('rooms: must be a list');

    const errors: Record<string, string> = {};
    const rooms: { roomId: string; nightlyRate: number | null }[] = [];
    for (const entry of list as unknown[]) {
      const roomId = requireUuid((entry as Record<string, unknown> | null)?.roomId, 'roomId');
      const raw = (entry as Record<string, unknown>).nightlyRate;
      if (raw === null || raw === '' || raw === undefined) {
        rooms.push({ roomId, nightlyRate: null });
        continue;
      }
      const amount = nightPrice(raw);
      if (amount === null) errors[`room:${roomId}`] = AMOUNT_SENTENCE;
      else rooms.push({ roomId, nightlyRate: amount });
    }
    if (Object.keys(errors).length > 0) throw fieldErrors(errors);

    return this.prices.setPrices(actor, requireUuid(businessId, 'businessId'), { currency, rooms });
  }

  /** `{ name, start, end, rates: [{ roomId, amount }] }`; `end` is the first night after. */
  @Can(BusinessPolicy, 'managePrices', businessIdOf)
  @Post('seasons')
  @HttpCode(201)
  async createSeason(
    @Param('businessId') businessId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.prices.createSeason(actor, requireUuid(businessId, 'businessId'), seasonInput(body));
  }

  @Can(BusinessPolicy, 'managePrices', businessIdOf)
  @Put('seasons/:seasonId')
  async updateSeason(
    @Param('businessId') businessId: string,
    @Param('seasonId') seasonId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.prices.updateSeason(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(seasonId, 'seasonId'),
      seasonInput(body),
    );
  }

  @Can(BusinessPolicy, 'managePrices', businessIdOf)
  @Delete('seasons/:seasonId')
  async removeSeason(
    @Param('businessId') businessId: string,
    @Param('seasonId') seasonId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.prices.removeSeason(
      actor,
      requireUuid(businessId, 'businessId'),
      requireUuid(seasonId, 'seasonId'),
    );
  }
}
