import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { BusinessType, type Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { fieldError } from '../common/field-error.js';
import { parseRate, rateFromFloat } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

/**
 * The dollar rate a villa converts Booking.com's prices at.
 *
 * Two rates are kept side by side:
 * - the **market** rate, fetched from a public rates service at most every
 *   few hours, when a bill asks for it;
 * - the **house** rate, the owner's own (many villas use a little under the
 *   bank's). While it is set it wins.
 *
 * A rates service being down never stops a bill: the last market rate is
 * used, and when there has never been one the desk is asked to set the house
 * rate. A bill keeps the rate it was finalised at, so neither rate moving
 * later changes a bill already given to a guest.
 */

export const RATE_CURRENCY = 'USD';

const DEFAULT_URL = 'https://open.er-api.com/v6/latest/USD';

/** A market rate older than this is fetched again. */
const FRESH_FOR_MS = 6 * 60 * 60 * 1000;

/** After a failed fetch, how long to leave it before trying again. */
const RETRY_AFTER_MS = 10 * 60 * 1000;

const FETCH_TIMEOUT_MS = 5000;

export type RateView = {
  currency: typeof RATE_CURRENCY;
  /** The rate bills use now, in ten-thousandths of a rupee; null if none. */
  rate: number | null;
  source: 'HOUSE' | 'MARKET' | null;
  market: { rate: number; asOf: Date } | null;
  house: { rate: number; setAt: Date | null; setBy: { id: string; name: string } | null } | null;
};

type RateRow = Prisma.ExchangeRateGetPayload<{
  include: { houseSetBy: { select: { id: true; name: true } } };
}>;

/**
 * Where the market rate is read from. `EXCHANGE_RATE_URL` overrides it; an
 * empty value turns fetching off. Off by default under tests, which point it
 * at a local fake when they need one.
 */
function providerUrl(): string | null {
  const configured = process.env.EXCHANGE_RATE_URL;
  if (configured !== undefined) return configured.trim() || null;
  return process.env.NODE_ENV === 'test' ? null : DEFAULT_URL;
}

@Injectable()
export class ExchangeRateService {
  private readonly logger = new Logger(ExchangeRateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The rate now, fetching a fresh market rate first if it is due. */
  async current(businessId: string): Promise<RateView> {
    await this.requireVilla(businessId);
    let row = await this.read(businessId);

    const now = Date.now();
    const stale = !row?.marketAsOf || now - row.marketAsOf.getTime() > FRESH_FOR_MS;
    const mayTry = !row?.marketAttemptedAt || now - row.marketAttemptedAt.getTime() > RETRY_AFTER_MS;
    if (stale && mayTry && providerUrl()) {
      await this.fetchMarket(businessId);
      row = await this.read(businessId);
    }

    return toView(row);
  }

  /** The rate bills use now, without fetching: for inside a transaction. */
  async effective(
    businessId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<number | null> {
    const row = await client.exchangeRate.findUnique({
      where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
      select: { houseRate: true, marketRate: true },
    });
    return row?.houseRate ?? row?.marketRate ?? null;
  }

  /**
   * Fetches the market rate now, whenever it was last fetched. Says whether
   * it worked; the view is what bills will use either way.
   */
  async refresh(businessId: string): Promise<{ rate: RateView; refreshed: boolean; problem: string | null }> {
    await this.requireVilla(businessId);
    if (!providerUrl()) {
      return {
        rate: toView(await this.read(businessId)),
        refreshed: false,
        problem: 'Fetching the market rate is turned off on this server. Set your house rate instead.',
      };
    }
    const refreshed = await this.fetchMarket(businessId);
    return {
      rate: toView(await this.read(businessId)),
      refreshed,
      problem: refreshed
        ? null
        : 'The rates service did not answer just now. The last rate is still in use; you can set your house rate instead.',
    };
  }

  async setHouse(actor: AuthUser, businessId: string, value: unknown): Promise<{ rate: RateView }> {
    await this.requireVilla(businessId);
    const rate = parseRate(value);
    if (rate === null) {
      throw fieldError('rate', 'Enter how many rupees one US dollar is, like 298.50.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.exchangeRate.upsert({
        where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
        create: {
          businessId,
          currency: RATE_CURRENCY,
          houseRate: rate,
          houseSetAt: new Date(),
          houseSetByUserId: actor.id,
        },
        update: { houseRate: rate, houseSetAt: new Date(), houseSetByUserId: actor.id },
      });
      await this.audit.record(
        {
          action: 'exchange_rate.house_set',
          actorUserId: actor.id,
          businessId,
          metadata: { currency: RATE_CURRENCY, rate },
        },
        tx,
      );
    });

    return { rate: toView(await this.read(businessId)) };
  }

  /** Back to the market rate. Safe to repeat. */
  async clearHouse(actor: AuthUser, businessId: string): Promise<{ rate: RateView }> {
    await this.requireVilla(businessId);
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.exchangeRate.updateMany({
        where: { businessId, currency: RATE_CURRENCY, houseRate: { not: null } },
        data: { houseRate: null, houseSetAt: null, houseSetByUserId: null },
      });
      if (changed.count > 0) {
        await this.audit.record(
          {
            action: 'exchange_rate.house_cleared',
            actorUserId: actor.id,
            businessId,
            metadata: { currency: RATE_CURRENCY },
          },
          tx,
        );
      }
    });
    return { rate: toView(await this.read(businessId)) };
  }

  private async fetchMarket(businessId: string): Promise<boolean> {
    const url = providerUrl();
    if (!url) return false;

    // Noted first, so a slow or failing service is not asked again by every
    // request in the next few minutes.
    await this.prisma.exchangeRate.upsert({
      where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
      create: { businessId, currency: RATE_CURRENCY, marketAttemptedAt: new Date() },
      update: { marketAttemptedAt: new Date() },
    });

    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`status ${response.status}`);

      const body = (await response.json()) as { rates?: Record<string, unknown> };
      const rate = rateFromFloat(body?.rates?.LKR);
      if (rate === null) throw new Error('no LKR rate in the answer');

      await this.prisma.exchangeRate.update({
        where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
        data: { marketRate: rate, marketAsOf: new Date() },
      });
      return true;
    } catch (error) {
      this.logger.warn(`Market rate fetch failed: ${(error as Error).message}`);
      return false;
    }
  }

  private read(businessId: string): Promise<RateRow | null> {
    return this.prisma.exchangeRate.findUnique({
      where: { businessId_currency: { businessId, currency: RATE_CURRENCY } },
      include: { houseSetBy: { select: { id: true, name: true } } },
    });
  }

  private async requireVilla(businessId: string): Promise<void> {
    const business = await this.prisma.business.findFirst({
      where: { id: businessId, type: BusinessType.VILLA },
      select: { id: true },
    });
    if (!business) throw new NotFoundException('This workspace does not keep bills.');
  }
}

function toView(row: RateRow | null): RateView {
  const market =
    row?.marketRate && row.marketAsOf ? { rate: row.marketRate, asOf: row.marketAsOf } : null;
  const house = row?.houseRate
    ? { rate: row.houseRate, setAt: row.houseSetAt, setBy: row.houseSetBy }
    : null;
  return {
    currency: RATE_CURRENCY,
    rate: house?.rate ?? market?.rate ?? null,
    source: house ? 'HOUSE' : market ? 'MARKET' : null,
    market,
    house,
  };
}
