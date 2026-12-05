import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingSource,
  BusinessType,
  PaymentCollector,
  PropertyKind,
  type Prisma,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import {
  formatLongDate,
  nightsBetween,
  toDateColumn,
  toIsoDate,
  type IsoDate,
} from '../common/dates.js';
import type { Currency } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { quoteStay, type PricedSeason, type StayQuote } from './pricing.js';

/** Channels that take the guest's money themselves and pay the villa out. */
export const CHANNEL_COLLECTS: BookingSource[] = [
  BookingSource.AIRBNB,
  BookingSource.AGODA,
  BookingSource.EXPEDIA,
];

/** Channels that quote the villa in US dollars. */
export const QUOTED_IN_DOLLARS: BookingSource[] = [
  BookingSource.BOOKING_COM,
  BookingSource.AIRBNB,
  BookingSource.AGODA,
  BookingSource.EXPEDIA,
];

/** The longest a season may run: a year and a day, so "all of 2028" fits. */
export const SEASON_MAX_NIGHTS = 366;

export type SeasonSummary = {
  id: string;
  name: string;
  /** First night priced. */
  start: IsoDate;
  /** First night after the season: half-open, like a stay. */
  end: IsoDate;
  nights: number;
  /** One entry per room with a price of its own in this season. */
  rates: { roomId: string; amount: number }[];
};

export type PricesView = {
  currency: Currency;
  rooms: { id: string; name: string; nightlyRate: number | null }[];
  seasons: SeasonSummary[];
};

export type SeasonInput = {
  name: string;
  start: IsoDate;
  end: IsoDate;
  rates: { roomId: string; amount: number }[];
};

/** A stay, as starting or repricing its bill needs it. */
export type PricedStay = {
  id: string;
  businessId: string;
  propertyId: string;
  roomId: string;
  source: BookingSource;
  arrival: IsoDate;
  departure: IsoDate;
};

/** What repricing did to a bill's room charge. */
export type Repriced = {
  amount: number;
  currency: Currency;
  previous: { amount: number | null; currency: Currency };
};

/**
 * What a night costs: each room's usual nightly price, and seasons that price
 * some nights differently.
 *
 * The owner sets them; the desk reads them. They price a direct stay's room
 * charge when its bill starts, and follow that stay when its dates or room
 * change - unless someone typed a room charge of their own, which is then
 * theirs and is never overwritten. A channel's stay is priced by the channel
 * and is not touched here.
 */
@Injectable()
export class RoomPricesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async overview(businessId: string): Promise<{ prices: PricesView }> {
    const property = await this.requireVilla(businessId);
    return { prices: await this.view(property.id) };
  }

  /**
   * Sets the currency and any rooms' usual prices in one go: `{ currency?,
   * rooms: [{ roomId, nightlyRate }] }`, a null rate clearing one. A room of
   * another villa is a 404 and nothing is saved.
   */
  async setPrices(
    actor: AuthUser,
    businessId: string,
    input: {
      currency?: Currency;
      rooms: { roomId: string; nightlyRate: number | null }[];
    },
  ): Promise<{ prices: PricesView }> {
    const property = await this.requireVilla(businessId);
    const ids = [...new Set(input.rooms.map((room) => room.roomId))];
    if (ids.length !== input.rooms.length) {
      throw new BadRequestException('rooms: each room may appear once');
    }
    const owned = await this.prisma.room.count({
      where: { id: { in: ids }, propertyId: property.id },
    });
    if (owned !== ids.length) throw new NotFoundException('Room not found.');

    await this.prisma.$transaction(async (tx) => {
      if (input.currency && input.currency !== property.rateCurrency) {
        await tx.property.update({
          where: { id: property.id },
          data: { rateCurrency: input.currency },
        });
      }
      for (const room of input.rooms) {
        await tx.room.update({
          where: { id: room.roomId },
          data: { nightlyRate: room.nightlyRate },
        });
      }
      await this.audit.record(
        {
          action: 'room_prices.changed',
          actorUserId: actor.id,
          businessId,
          metadata: {
            propertyId: property.id,
            currency: input.currency ?? property.rateCurrency,
            rooms: input.rooms,
          },
        },
        tx,
      );
    });

    return { prices: await this.view(property.id) };
  }

  async createSeason(
    actor: AuthUser,
    businessId: string,
    input: SeasonInput,
  ): Promise<{ season: SeasonSummary; prices: PricesView }> {
    const property = await this.requireVilla(businessId);
    await this.checkSeason(property.id, input);

    const id = await this.prisma.$transaction(async (tx) => {
      await this.lockSeasons(tx, property.id);
      await this.refuseOverlap(tx, property.id, input, null);
      const season = await tx.rateSeason.create({
        data: {
          propertyId: property.id,
          name: input.name,
          startDate: toDateColumn(input.start),
          endDate: toDateColumn(input.end),
          createdByUserId: actor.id,
          rates: { create: input.rates.map(({ roomId, amount }) => ({ roomId, amount })) },
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          action: 'rate_season.created',
          actorUserId: actor.id,
          businessId,
          metadata: { propertyId: property.id, seasonId: season.id, ...input },
        },
        tx,
      );
      return season.id;
    });

    const prices = await this.view(property.id);
    return { season: prices.seasons.find((season) => season.id === id)!, prices };
  }

  /** Replaces a season's name, dates and prices with what is sent. */
  async updateSeason(
    actor: AuthUser,
    businessId: string,
    seasonId: string,
    input: SeasonInput,
  ): Promise<{ season: SeasonSummary; prices: PricesView }> {
    const property = await this.requireVilla(businessId);
    await this.requireSeason(property.id, seasonId);
    await this.checkSeason(property.id, input);

    await this.prisma.$transaction(async (tx) => {
      await this.lockSeasons(tx, property.id);
      await this.refuseOverlap(tx, property.id, input, seasonId);
      await tx.rateSeason.update({
        where: { id: seasonId },
        data: {
          name: input.name,
          startDate: toDateColumn(input.start),
          endDate: toDateColumn(input.end),
        },
      });
      await tx.seasonRate.deleteMany({ where: { seasonId } });
      await tx.seasonRate.createMany({
        data: input.rates.map(({ roomId, amount }) => ({ seasonId, roomId, amount })),
      });
      await this.audit.record(
        {
          action: 'rate_season.changed',
          actorUserId: actor.id,
          businessId,
          metadata: { propertyId: property.id, seasonId, ...input },
        },
        tx,
      );
    });

    const prices = await this.view(property.id);
    return { season: prices.seasons.find((season) => season.id === seasonId)!, prices };
  }

  async removeSeason(
    actor: AuthUser,
    businessId: string,
    seasonId: string,
  ): Promise<{ prices: PricesView }> {
    const property = await this.requireVilla(businessId);
    const season = await this.requireSeason(property.id, seasonId);
    await this.prisma.$transaction(async (tx) => {
      await tx.rateSeason.delete({ where: { id: seasonId } });
      await this.audit.record(
        {
          action: 'rate_season.removed',
          actorUserId: actor.id,
          businessId,
          metadata: { propertyId: property.id, seasonId, name: season.name },
        },
        tx,
      );
    });
    return { prices: await this.view(property.id) };
  }

  /** What one room costs for one stay, night by night. */
  async quote(
    businessId: string,
    roomId: string,
    arrival: IsoDate,
    departure: IsoDate,
  ): Promise<{ quote: StayQuote }> {
    const property = await this.requireVilla(businessId);
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, propertyId: property.id },
      select: { id: true },
    });
    if (!room) throw new NotFoundException('Room not found.');
    const quotes = await this.quoteRooms(this.prisma, property.id, [room.id], arrival, departure);
    return { quote: quotes.get(room.id)! };
  }

  /**
   * Quotes for several rooms of one villa and one stay, from two reads: the
   * rooms with their usual prices, and the seasons touching the stay.
   */
  async quoteRooms(
    client: Prisma.TransactionClient,
    propertyId: string,
    roomIds: string[],
    arrival: IsoDate,
    departure: IsoDate,
  ): Promise<Map<string, StayQuote>> {
    const quotes = new Map<string, StayQuote>();
    if (roomIds.length === 0 || departure <= arrival) return quotes;

    const [property, rooms, seasons] = await Promise.all([
      client.property.findUniqueOrThrow({
        where: { id: propertyId },
        select: { rateCurrency: true },
      }),
      client.room.findMany({
        where: { id: { in: roomIds }, propertyId },
        select: { id: true, nightlyRate: true },
      }),
      client.rateSeason.findMany({
        where: {
          propertyId,
          startDate: { lt: toDateColumn(departure) },
          endDate: { gt: toDateColumn(arrival) },
        },
        select: {
          id: true,
          name: true,
          startDate: true,
          endDate: true,
          rates: { where: { roomId: { in: roomIds } }, select: { roomId: true, amount: true } },
        },
      }),
    ]);

    const currency = property.rateCurrency as Currency;
    for (const room of rooms) {
      const priced: PricedSeason[] = seasons.map((season) => ({
        id: season.id,
        name: season.name,
        start: toIsoDate(season.startDate),
        end: toIsoDate(season.endDate),
        amount: season.rates.find((rate) => rate.roomId === room.id)?.amount ?? null,
      }));
      quotes.set(room.id, quoteStay(arrival, departure, room.nightlyRate, priced, currency));
    }
    return quotes;
  }

  /**
   * Starts a stay's bill if it has none. A direct stay whose nights all have
   * a price gets its room charge from the room prices, marked as such; any
   * other starts empty, in the currency and with the collector its channel
   * implies. Safe to call twice: an existing bill is left as it is.
   */
  async startBill(client: Prisma.TransactionClient, stay: PricedStay): Promise<void> {
    let priced: StayQuote | null = null;
    if (stay.source === BookingSource.DIRECT) {
      const quote = (
        await this.quoteRooms(client, stay.propertyId, [stay.roomId], stay.arrival, stay.departure)
      ).get(stay.roomId);
      if (quote && quote.total !== null) priced = quote;
    }

    await client.bill.createMany({
      data: [
        {
          bookingId: stay.id,
          businessId: stay.businessId,
          roomCurrency: priced
            ? priced.currency
            : QUOTED_IN_DOLLARS.includes(stay.source)
              ? 'USD'
              : 'LKR',
          collectedBy: CHANNEL_COLLECTS.includes(stay.source)
            ? PaymentCollector.CHANNEL
            : PaymentCollector.VILLA,
          ...(priced ? { roomAmount: priced.total, roomFromPrices: true } : {}),
        },
      ],
      skipDuplicates: true,
    });
  }

  /**
   * After a stay moved: a bill whose room charge came from the prices is
   * priced again for the new room and nights. The caller holds the bill's
   * lock and has checked it is open. `unchanged` when the price is the same,
   * `unpriced` when some new night has no price - the charge is then left as
   * it was, for a person to look at.
   */
  async reprice(
    tx: Prisma.TransactionClient,
    stay: PricedStay,
    bill: { roomAmount: number | null; roomCurrency: Currency },
  ): Promise<Repriced | 'unchanged' | 'unpriced'> {
    const quote = (
      await this.quoteRooms(tx, stay.propertyId, [stay.roomId], stay.arrival, stay.departure)
    ).get(stay.roomId);
    if (!quote || quote.total === null) return 'unpriced';
    if (quote.total === bill.roomAmount && quote.currency === bill.roomCurrency) {
      return 'unchanged';
    }

    await tx.bill.update({
      where: { bookingId: stay.id },
      data: { roomAmount: quote.total, roomCurrency: quote.currency, roomFromPrices: true },
    });
    return {
      amount: quote.total,
      currency: quote.currency,
      previous: { amount: bill.roomAmount, currency: bill.roomCurrency },
    };
  }

  /* -------------------------------------------------------------- */

  private async view(propertyId: string): Promise<PricesView> {
    const [property, rooms, seasons] = await Promise.all([
      this.prisma.property.findUniqueOrThrow({
        where: { id: propertyId },
        select: { rateCurrency: true },
      }),
      this.prisma.room.findMany({
        where: { propertyId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, nightlyRate: true },
      }),
      this.prisma.rateSeason.findMany({
        where: { propertyId },
        orderBy: { startDate: 'asc' },
        select: {
          id: true,
          name: true,
          startDate: true,
          endDate: true,
          rates: { select: { roomId: true, amount: true } },
        },
      }),
    ]);
    const order = new Map(rooms.map((room, index) => [room.id, index]));
    return {
      currency: property.rateCurrency as Currency,
      rooms,
      seasons: seasons.map((season) => {
        const start = toIsoDate(season.startDate);
        const end = toIsoDate(season.endDate);
        return {
          id: season.id,
          name: season.name,
          start,
          end,
          nights: nightsBetween(start, end),
          rates: [...season.rates].sort(
            (a, b) => (order.get(a.roomId) ?? 0) - (order.get(b.roomId) ?? 0),
          ),
        };
      }),
    };
  }

  /** The rules a season is held to that need no lock: shape and rooms. */
  private async checkSeason(propertyId: string, input: SeasonInput) {
    if (input.end <= input.start) {
      throw new BadRequestException('end: the season must have at least one night');
    }
    if (nightsBetween(input.start, input.end) > SEASON_MAX_NIGHTS) {
      throw new BadRequestException(
        `end: a season can run for at most ${SEASON_MAX_NIGHTS} nights; make two for longer`,
      );
    }
    if (input.rates.length === 0) {
      throw new BadRequestException('rates: give at least one room a price in this season');
    }
    const ids = new Set(input.rates.map((rate) => rate.roomId));
    if (ids.size !== input.rates.length) {
      throw new BadRequestException('rates: each room may appear once');
    }
    const owned = await this.prisma.room.count({
      where: { id: { in: [...ids] }, propertyId },
    });
    if (owned !== ids.size) throw new NotFoundException('Room not found.');
  }

  /**
   * One season writer at a time per villa, so two overlapping seasons saved
   * at once are told apart by the overlap read, with the exclusion constraint
   * `rate_season_one_per_night` behind it.
   */
  private async lockSeasons(tx: Prisma.TransactionClient, propertyId: string) {
    await tx.$queryRaw`SELECT 1 FROM "property" WHERE "id" = ${propertyId}::uuid FOR NO KEY UPDATE`;
  }

  private async refuseOverlap(
    tx: Prisma.TransactionClient,
    propertyId: string,
    input: SeasonInput,
    exceptId: string | null,
  ) {
    const other = await tx.rateSeason.findFirst({
      where: {
        propertyId,
        startDate: { lt: toDateColumn(input.end) },
        endDate: { gt: toDateColumn(input.start) },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      orderBy: { startDate: 'asc' },
      select: { name: true, startDate: true, endDate: true },
    });
    if (other) {
      const start = toIsoDate(other.startDate);
      const lastNight = toIsoDate(new Date(other.endDate.getTime() - 86_400_000));
      throw new ConflictException(
        `Those dates overlap ${other.name} (${formatLongDate(start)} to ${formatLongDate(lastNight)}). ` +
          'A night has one season: change the dates, or change that season.',
      );
    }
  }

  private async requireSeason(propertyId: string, seasonId: string) {
    const season = await this.prisma.rateSeason.findFirst({
      where: { id: seasonId, propertyId },
      select: { id: true, name: true },
    });
    if (!season) throw new NotFoundException('Season not found.');
    return season;
  }

  private async requireVilla(businessId: string) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { type: true },
    });
    if (!business) throw new NotFoundException('Business not found.');
    if (business.type !== BusinessType.VILLA) {
      throw new NotFoundException('This workspace does not have rooms to price.');
    }
    const property = await this.prisma.property.findFirst({
      where: { businessId, kind: PropertyKind.VILLA },
      orderBy: { createdAt: 'asc' },
      select: { id: true, rateCurrency: true },
    });
    if (!property) throw new NotFoundException('This workspace does not have rooms to price.');
    return property;
  }
}
