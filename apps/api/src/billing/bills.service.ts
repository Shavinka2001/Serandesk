import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  BillStatus,
  BookingSource,
  BookingStatus,
  BusinessStatus,
  BusinessType,
  MenuSection,
  PaymentCollector,
  PaymentMethod,
  PropertyKind,
  type Prisma,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service.js';
import { nightsBetween, toIsoDate, todayInZone } from '../common/dates.js';
import { fieldError } from '../common/field-error.js';
import { CURRENCIES, formatMoney, parseAmount, toLkr, type Currency } from '../common/money.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ExchangeRateService } from './exchange-rate.service.js';
import { RoomPricesService } from './room-prices.service.js';
import type { StayQuote } from './pricing.js';
import type { AuthUser } from '../auth/auth.types.js';

export const PAYMENT_METHODS = [
  PaymentMethod.CASH,
  PaymentMethod.CARD,
  PaymentMethod.BANK_TRANSFER,
  PaymentMethod.OTHER,
] as const;

export type BillTotals = {
  /** The room charge in rupee cents; null while it is unknown. */
  room: number | null;
  extras: number;
  /** The whole stay, room included: null while the room charge is unknown. */
  total: number | null;
  /** The part a channel took from the guest. */
  paidToChannel: number | null;
  /** What the villa itself charges the guest. */
  villaCharges: number | null;
  paid: number;
  /** What the guest still owes the villa; null while it cannot be known. */
  due: number | null;
};

export type BillView = {
  bookingId: string;
  status: BillStatus;
  invoiceNumber: string | null;
  finalizedAt: Date | null;
  finalizedBy: { id: string; name: string } | null;
  room: {
    amount: number | null;
    currency: Currency;
    collectedBy: PaymentCollector;
    /** The rate the room charge converts at, if it is in dollars. */
    rate: number | null;
    /** True once the bill has been finalised at that rate. */
    rateLocked: boolean;
    /**
     * The charge was worked out from the room prices, and follows the stay
     * when its dates or room change. False once someone typed their own.
     */
    fromPrices: boolean;
    /**
     * What the stay costs at the room prices now, night by night, for a
     * direct stay; null for a channel's, which the channel prices.
     */
    quote: StayQuote | null;
  };
  lines: {
    id: string;
    description: string;
    menuItemId: string | null;
    unitPrice: number;
    quantity: number;
    total: number;
    createdAt: Date;
  }[];
  payments: {
    id: string;
    amount: number;
    method: PaymentMethod;
    note: string | null;
    receivedAt: Date;
    receivedBy: { id: string; name: string } | null;
  }[];
  totals: BillTotals;
  /** What stands between this bill and finalising it, one sentence each. */
  problems: string[];
  publicToken: string;
};

const BILL_INCLUDE = {
  finalizedBy: { select: { id: true, name: true } },
  lines: { orderBy: { createdAt: 'asc' } },
  payments: {
    orderBy: { receivedAt: 'asc' },
    include: { receivedBy: { select: { id: true, name: true } } },
  },
} as const satisfies Prisma.BillInclude;

type BillRow = Prisma.BillGetPayload<{ include: typeof BILL_INCLUDE }>;

/** The bill row as locked in a transaction, with the view read under that lock. */
export type LockedBill = {
  status: BillStatus;
  invoiceNumber: string | null;
  lockedRate: number | null;
  view: BillView;
};

/** A stay as the bill needs it. Check-out builds one for its own transaction. */
export type BillStay = {
  id: string;
  businessId: string;
  timezone: string;
  status: BookingStatus;
  source: BookingSource;
};

/**
 * One bill per stay.
 *
 * The room charge (in rupees, or in dollars at the villa's rate), the extras
 * from the paid menu or typed by hand, and the payments the villa took. A
 * room charge a channel collected - Airbnb, Agoda - is on the bill for the
 * record and is not owed to the villa.
 *
 * Finalising gives the bill its invoice number and keeps the dollar rate it
 * was finalised at; the charges are then fixed, and payments may still be
 * taken. An Owner can reopen a final bill to correct it; it keeps its number
 * and its rate.
 *
 * Every write locks the bill row first, so two people at two desks cannot
 * finalise and add an extra at the same moment, and every add carries the
 * client's request key, so a double press or a retry adds once.
 */
@Injectable()
export class BillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rates: ExchangeRateService,
    private readonly prices: RoomPricesService,
  ) {}

  /** The stay's bill, started with sensible defaults the first time it is asked for. */
  async read(businessId: string, bookingId: string): Promise<{ bill: BillView }> {
    const stay = await this.requireStay(businessId, bookingId);
    await this.ensure(stay);

    // A dollar room charge on an open bill wants today's rate; asking the
    // rate service refreshes it when it is due. Never fatal.
    await this.rates.current(stay.businessId).catch(() => undefined);

    return { bill: await this.view(stay.id) };
  }

  async setRoom(
    businessId: string,
    bookingId: string,
    body: unknown,
  ): Promise<{ bill: BillView }> {
    const source = (body ?? {}) as Record<string, unknown>;
    const errors: Record<string, string> = {};

    let amount: number | null | undefined;
    if (source.amount !== undefined) {
      if (source.amount === null || source.amount === '') amount = null;
      else {
        amount = parseAmount(source.amount);
        if (amount === null) errors.amount = 'Enter the room charge for the whole stay, like 54000 or 180.50.';
      }
    }

    let currency: Currency | undefined;
    if (source.currency !== undefined) {
      const raw = typeof source.currency === 'string' ? source.currency.trim().toUpperCase() : '';
      if ((CURRENCIES as readonly string[]).includes(raw)) currency = raw as Currency;
      else errors.currency = 'Choose rupees (LKR) or US dollars (USD).';
    }

    // "Use the room prices": the charge is worked out, not typed.
    const usePrices = source.usePrices === true;
    if (usePrices && (source.amount !== undefined || source.currency !== undefined)) {
      errors.amount = 'Either type the room charge or use the room prices, not both.';
    }

    let collectedBy: PaymentCollector | undefined;
    if (source.collectedBy !== undefined) {
      const raw = typeof source.collectedBy === 'string' ? source.collectedBy.trim().toUpperCase() : '';
      if (raw === 'VILLA' || raw === 'CHANNEL') collectedBy = raw;
      else errors.collectedBy = 'Choose whether the villa or the channel takes the room charge.';
    }

    if (Object.keys(errors).length > 0) throw manyErrors(errors);

    const stay = await this.requireStay(businessId, bookingId);
    await this.ensure(stay);

    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(tx, stay);
      let priced: StayQuote | null = null;
      if (usePrices) {
        priced = await this.quoteFor(stay.id, tx);
        if (!priced || priced.total === null) {
          const missing = priced?.missingNights ?? 0;
          throw new ConflictException(
            `This room has no price for ${missing} ${missing === 1 ? 'night' : 'nights'} of the stay. ` +
              'Set it under Room prices, or type the room charge.',
          );
        }
      }
      // A charge typed by hand is the desk's own, and no longer follows the
      // room prices when the stay moves.
      const typed = amount !== undefined || currency !== undefined;
      await tx.bill.update({
        where: { bookingId: stay.id },
        data: {
          ...(amount !== undefined ? { roomAmount: amount } : {}),
          ...(currency !== undefined ? { roomCurrency: currency } : {}),
          ...(collectedBy !== undefined ? { collectedBy } : {}),
          ...(typed ? { roomFromPrices: false } : {}),
          ...(priced
            ? { roomAmount: priced.total, roomCurrency: priced.currency, roomFromPrices: true }
            : {}),
        },
      });
    });

    return { bill: await this.view(stay.id) };
  }

  /** Adds an extra: a dish from the paid menu, or a description and a price. */
  async addLine(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    body: unknown,
  ): Promise<{ bill: BillView; duplicate: boolean }> {
    const source = (body ?? {}) as Record<string, unknown>;
    const requestKey = requireKey(source.requestKey);
    const quantity = parseQuantity(source.quantity);

    const stay = await this.requireStay(businessId, bookingId);

    let description: string;
    let unitPrice: number;
    let menuItemId: string | null = null;

    if (source.menuItemId !== undefined && source.menuItemId !== null) {
      const item = await this.prisma.menuItem.findFirst({
        where: {
          id: typeof source.menuItemId === 'string' ? source.menuItemId : '',
          businessId: stay.businessId,
        },
        select: { id: true, name: true, price: true, section: true, active: true },
      }).catch(() => null);
      if (!item) throw fieldError('menuItemId', 'That dish is not on this villa’s menu.');
      if (item.section !== MenuSection.PAID) {
        throw fieldError('menuItemId', 'Free breakfast is not charged, so it does not go on a bill.');
      }
      if (!item.active) throw fieldError('menuItemId', 'That dish is no longer on the menu.');
      description = item.name;
      unitPrice = item.price;
      menuItemId = item.id;
    } else {
      const errors: Record<string, string> = {};
      const text =
        typeof source.description === 'string' ? source.description.trim().replace(/\s+/g, ' ') : '';
      if (!text) errors.description = 'Say what the charge is for, like “Airport pickup”.';
      else if (text.length > 80) errors.description = 'Use at most 80 characters.';
      const price = parseAmount(source.unitPrice, 100_000_000);
      if (price === null || price === 0) errors.unitPrice = 'Enter the price in rupees, like 2500.';
      if (Object.keys(errors).length) throw manyErrors(errors);
      description = text;
      unitPrice = price!;
    }

    await this.ensure(stay);

    // The cheap path for a retry whose first attempt did commit.
    const already = await this.prisma.billLine.findUnique({
      where: { bookingId_requestKey: { bookingId: stay.id, requestKey } },
      select: { id: true },
    });
    if (already) return { bill: await this.view(stay.id), duplicate: true };

    let duplicate = false;
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(tx, stay);
      const inserted = await tx.billLine.createMany({
        data: [
          {
            id: randomUUID(),
            bookingId: stay.id,
            menuItemId,
            description,
            unitPrice,
            quantity,
            requestKey,
            createdByUserId: actor.id,
          },
        ],
        skipDuplicates: true,
      });
      duplicate = inserted.count === 0;
    });

    return { bill: await this.view(stay.id), duplicate };
  }

  async removeLine(businessId: string, bookingId: string, lineId: string): Promise<{ bill: BillView }> {
    const stay = await this.requireStay(businessId, bookingId);
    await this.ensure(stay);

    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(tx, stay);
      // Already gone is fine: the press that removed it was answered first.
      await tx.billLine.deleteMany({ where: { id: lineId, bookingId: stay.id } });
    });

    return { bill: await this.view(stay.id) };
  }

  /**
   * Records money the villa received, in rupees. Allowed on a final bill too
   * - a guest often pays after the bill is given. More than the balance is
   * refused, so a slip of the finger cannot record a refund owed.
   */
  async addPayment(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    body: unknown,
  ): Promise<{ bill: BillView; duplicate: boolean }> {
    const source = (body ?? {}) as Record<string, unknown>;
    const requestKey = requireKey(source.requestKey);
    const errors: Record<string, string> = {};

    const amount = parseAmount(source.amount);
    if (amount === null || amount === 0) errors.amount = 'Enter the amount received in rupees, like 25000.';

    const methodRaw = typeof source.method === 'string' ? source.method.trim().toUpperCase() : '';
    if (!(PAYMENT_METHODS as readonly string[]).includes(methodRaw)) {
      errors.method = 'Choose cash, card, bank transfer or other.';
    }

    let note: string | null = null;
    if (source.note !== undefined && source.note !== null && source.note !== '') {
      const text = typeof source.note === 'string' ? source.note.trim().replace(/\s+/g, ' ') : '';
      if (text.length > 120) errors.note = 'Use at most 120 characters.';
      else note = text || null;
    }
    if (Object.keys(errors).length) throw manyErrors(errors);

    const stay = await this.requireStay(businessId, bookingId, { allowCancelled: false });
    await this.ensure(stay);

    const already = await this.prisma.payment.findUnique({
      where: { bookingId_requestKey: { bookingId: stay.id, requestKey } },
      select: { id: true },
    });
    if (already) return { bill: await this.view(stay.id), duplicate: true };

    let duplicate = false;
    await this.prisma.$transaction(async (tx) => {
      await this.lockBill(tx, stay);

      const current = await this.view(stay.id, tx);
      if (current.totals.due !== null && amount! > current.totals.due) {
        throw fieldError(
          'amount',
          current.totals.due <= 0
            ? 'Nothing is owed on this bill.'
            : `That is more than the balance of ${formatMoney(current.totals.due)}.`,
        );
      }

      const inserted = await tx.payment.createMany({
        data: [
          {
            id: randomUUID(),
            bookingId: stay.id,
            amount: amount!,
            method: methodRaw as PaymentMethod,
            note,
            requestKey,
            receivedByUserId: actor.id,
          },
        ],
        skipDuplicates: true,
      });
      duplicate = inserted.count === 0;

      if (!duplicate) {
        await this.audit.record(
          {
            action: 'bill.payment_recorded',
            actorUserId: actor.id,
            businessId: stay.businessId,
            metadata: { bookingId: stay.id, amount: amount!, method: methodRaw },
          },
          tx,
        );
      }
    });

    return { bill: await this.view(stay.id), duplicate };
  }

  /** Removes a payment entered by mistake. Open bills only. */
  async removePayment(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
    paymentId: string,
  ): Promise<{ bill: BillView }> {
    const stay = await this.requireStay(businessId, bookingId);
    await this.ensure(stay);

    await this.prisma.$transaction(async (tx) => {
      await this.lockOpen(tx, stay, 'This bill is final. Reopen it to remove a payment.');
      const removed = await tx.payment.deleteMany({ where: { id: paymentId, bookingId: stay.id } });
      if (removed.count > 0) {
        await this.audit.record(
          {
            action: 'bill.payment_removed',
            actorUserId: actor.id,
            businessId: stay.businessId,
            metadata: { bookingId: stay.id, paymentId },
          },
          tx,
        );
      }
    });

    return { bill: await this.view(stay.id) };
  }

  /**
   * Finalises the bill: its invoice number, and the dollar rate it keeps.
   * Safe to repeat; a final bill comes back as it is.
   */
  async finalize(
    actor: AuthUser,
    businessId: string,
    bookingId: string,
  ): Promise<{ bill: BillView; alreadyFinal: boolean }> {
    const stay = await this.requireStay(businessId, bookingId, { allowCancelled: false });
    await this.ensure(stay);
    await this.rates.current(stay.businessId).catch(() => undefined);

    let alreadyFinal = false;
    await this.prisma.$transaction(async (tx) => {
      alreadyFinal = !(await this.finalizeLocked(tx, actor, stay)).finalizedNow;
    });

    return { bill: await this.view(stay.id), alreadyFinal };
  }

  /**
   * The work check-out does before it opens its transaction: the stay has a
   * bill, and the dollar rate is fresh. Kept out of the transaction because
   * refreshing the rate may go to the network, and nothing slow belongs
   * between a row lock and its commit.
   */
  async prepareForCheckOut(stay: BillStay): Promise<void> {
    await this.ensure(stay);
    await this.rates.current(stay.businessId).catch(() => undefined);
  }

  /**
   * The bill as it stands, read under its row lock in the caller's
   * transaction, so nothing can be added or paid between this read and the
   * caller's commit.
   */
  async lockAndView(tx: Prisma.TransactionClient, stay: BillStay): Promise<LockedBill> {
    const locked = await this.lockBill(tx, stay);
    return { ...locked, view: await this.view(stay.id, tx) };
  }

  /**
   * Finalises the bill inside the caller's transaction, if it is still open,
   * from what `lockAndView` read under the same lock - so it is not read a
   * second time. `finalizedNow` is true when this call finalised it.
   */
  async finalizeWithin(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    stay: BillStay,
    locked: LockedBill,
  ): Promise<{ finalizedNow: boolean; invoiceNumber: string | null }> {
    return this.finalizeLocked(tx, actor, stay, locked);
  }

  /** The bill as the desk reads it, outside any transaction. */
  async viewOf(bookingId: string): Promise<BillView> {
    return this.view(bookingId);
  }

  /**
   * Locks the bill and finalises it. False when it was already final, and
   * nothing was written. Refused with the first problem while it has one.
   *
   * `locked` is the bill already read under this transaction's lock, when
   * the caller has it; otherwise it is locked and read here.
   */
  private async finalizeLocked(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    stay: BillStay,
    locked?: LockedBill,
  ): Promise<{ finalizedNow: boolean; invoiceNumber: string | null }> {
    const bill = locked ?? (await this.lockBill(tx, stay));
    if (bill.status === BillStatus.FINAL) {
      return { finalizedNow: false, invoiceNumber: bill.invoiceNumber };
    }

    const current = locked?.view ?? (await this.view(stay.id, tx));
    if (current.problems.length > 0) throw new ConflictException(current.problems[0]);

    const rate =
      current.room.currency === 'USD' && current.room.amount !== null ? current.room.rate : null;

    let invoiceNumber = bill.invoiceNumber;
    if (!invoiceNumber) {
      const year = Number(todayInZone(stay.timezone).slice(0, 4));
      const [row] = await tx.$queryRaw<{ last_number: number }[]>`
        INSERT INTO "invoice_sequence" ("business_id", "year", "last_number")
        VALUES (${stay.businessId}::uuid, ${year}, 1)
        ON CONFLICT ("business_id", "year")
        DO UPDATE SET "last_number" = "invoice_sequence"."last_number" + 1
        RETURNING "last_number"
      `;
      invoiceNumber = `INV-${year}-${String(row.last_number).padStart(4, '0')}`;
    }

    await tx.bill.update({
      where: { bookingId: stay.id },
      data: {
        status: BillStatus.FINAL,
        invoiceNumber,
        lockedRate: bill.lockedRate ?? rate,
        finalizedAt: new Date(),
        finalizedByUserId: actor.id,
      },
    });

    await this.audit.record(
      {
        action: 'bill.finalized',
        actorUserId: actor.id,
        businessId: stay.businessId,
        metadata: {
          bookingId: stay.id,
          invoiceNumber,
          total: current.totals.total,
          due: current.totals.due,
        },
      },
      tx,
    );

    return { finalizedNow: true, invoiceNumber };
  }

  /** Owner only. Opens a final bill for correction; it keeps its number and rate. */
  async reopen(actor: AuthUser, businessId: string, bookingId: string): Promise<{ bill: BillView }> {
    const stay = await this.requireStay(businessId, bookingId);
    await this.ensure(stay);

    await this.prisma.$transaction(async (tx) => {
      const bill = await this.lockBill(tx, stay);
      if (bill.status !== BillStatus.FINAL) return;
      await tx.bill.update({
        where: { bookingId: stay.id },
        data: { status: BillStatus.OPEN },
      });
      await this.audit.record(
        {
          action: 'bill.reopened',
          actorUserId: actor.id,
          businessId: stay.businessId,
          metadata: { bookingId: stay.id, invoiceNumber: bill.invoiceNumber },
        },
        tx,
      );
    });

    return { bill: await this.view(stay.id) };
  }

  /**
   * The bill as the guest sees it, through the link in their message. The
   * token is the whole of the access control: anything else is a plain 404.
   */
  async publicView(token: string) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw new NotFoundException('Bill not found.');

    const row = await this.prisma.bill.findUnique({
      where: { publicToken: token },
      select: {
        bookingId: true,
        business: {
          select: {
            displayName: true,
            status: true,
            currency: true,
            address: true,
            contactPhone: true,
            contactEmail: true,
            logo: { select: { key: true, width: true, height: true } },
          },
        },
        booking: {
          select: {
            guestName: true,
            arrivalDate: true,
            departureDate: true,
            source: true,
            room: { select: { name: true } },
          },
        },
      },
    });
    if (!row || row.business.status !== BusinessStatus.ACTIVE) {
      throw new NotFoundException('Bill not found.');
    }

    const bill = await this.view(row.bookingId);
    const arrival = toIsoDate(row.booking.arrivalDate);
    const departure = toIsoDate(row.booking.departureDate);

    return {
      villa: row.business.displayName,
      villaContact: {
        address: row.business.address,
        phone: row.business.contactPhone,
        email: row.business.contactEmail,
      },
      villaLogo: row.business.logo,
      guestName: row.booking.guestName,
      roomName: row.booking.room.name,
      arrival,
      departure,
      nights: nightsBetween(arrival, departure),
      source: row.booking.source,
      status: bill.status,
      invoiceNumber: bill.invoiceNumber,
      finalizedAt: bill.finalizedAt,
      // What the guest was charged, not how the desk worked it out: today's
      // room prices are the villa's business, not part of this bill.
      room: {
        amount: bill.room.amount,
        currency: bill.room.currency,
        collectedBy: bill.room.collectedBy,
        rate: bill.room.rate,
        rateLocked: bill.room.rateLocked,
      },
      lines: bill.lines.map(({ description, unitPrice, quantity, total }) => ({
        description,
        unitPrice,
        quantity,
        total,
      })),
      payments: bill.payments.map(({ amount, method, receivedAt }) => ({ amount, method, receivedAt })),
      totals: bill.totals,
    };
  }

  /* -------------------------------------------------------------- */

  private async view(bookingId: string, client: Prisma.TransactionClient = this.prisma): Promise<BillView> {
    const row = await client.bill.findUniqueOrThrow({
      where: { bookingId },
      include: BILL_INCLUDE,
    });
    const liveRate = row.lockedRate ?? (await this.rates.effective(row.businessId, client));
    return toView(row, liveRate, await this.quoteFor(bookingId, client));
  }

  /** The stay as booked now, priced at the room prices; null for a channel's stay. */
  private async quoteFor(
    bookingId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<StayQuote | null> {
    const booking = await client.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { propertyId: true, roomId: true, source: true, arrivalDate: true, departureDate: true },
    });
    if (booking.source !== BookingSource.DIRECT) return null;
    const quotes = await this.prices.quoteRooms(
      client,
      booking.propertyId,
      [booking.roomId],
      toIsoDate(booking.arrivalDate),
      toIsoDate(booking.departureDate),
    );
    return quotes.get(booking.roomId) ?? null;
  }

  /**
   * Starts the stay's bill if it has none, with defaults from where it came
   * from - and, for a direct stay, its room charge from the room prices.
   */
  private async ensure(stay: BillStay): Promise<void> {
    const exists = await this.prisma.bill.findUnique({
      where: { bookingId: stay.id },
      select: { bookingId: true },
    });
    if (exists) return;
    const booking = await this.prisma.booking.findUniqueOrThrow({
      where: { id: stay.id },
      select: { propertyId: true, roomId: true, arrivalDate: true, departureDate: true },
    });
    await this.prices.startBill(this.prisma, {
      id: stay.id,
      businessId: stay.businessId,
      propertyId: booking.propertyId,
      roomId: booking.roomId,
      source: stay.source,
      arrival: toIsoDate(booking.arrivalDate),
      departure: toIsoDate(booking.departureDate),
    });
  }

  private async lockBill(tx: Prisma.TransactionClient, stay: BillStay) {
    const [bill] = await tx.$queryRaw<
      { status: BillStatus; invoice_number: string | null; locked_rate: number | null }[]
    >`
      SELECT "status", "invoice_number", "locked_rate" FROM "bill"
      WHERE "booking_id" = ${stay.id}::uuid
      FOR UPDATE
    `;
    return {
      status: bill.status,
      invoiceNumber: bill.invoice_number,
      lockedRate: bill.locked_rate,
    };
  }

  /** Locks the bill and refuses a final one or a cancelled stay's. */
  private async lockOpen(
    tx: Prisma.TransactionClient,
    stay: BillStay,
    finalMessage = 'This bill is final. Reopen it to change the charges.',
  ) {
    if (stay.status !== BookingStatus.CONFIRMED) {
      throw new ConflictException('This booking has been cancelled, so its bill is not changed.');
    }
    const bill = await this.lockBill(tx, stay);
    if (bill.status === BillStatus.FINAL) throw new ConflictException(finalMessage);
    return bill;
  }

  /** A stay of this business's villa; another business's is a 404. */
  private async requireStay(
    businessId: string,
    bookingId: string,
    options: { allowCancelled?: boolean } = {},
  ): Promise<BillStay> {
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        property: {
          businessId,
          kind: PropertyKind.VILLA,
          business: { type: BusinessType.VILLA },
        },
      },
      select: {
        id: true,
        status: true,
        source: true,
        property: { select: { businessId: true, business: { select: { timezone: true } } } },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found.');
    if (options.allowCancelled === false && booking.status !== BookingStatus.CONFIRMED) {
      throw new ConflictException('This booking has been cancelled, so its bill is not changed.');
    }
    return {
      id: booking.id,
      businessId: booking.property.businessId,
      timezone: booking.property.business.timezone,
      status: booking.status,
      source: booking.source,
    };
  }
}

function toView(row: BillRow, rate: number | null, quote: StayQuote | null): BillView {
  const currency = row.roomCurrency as Currency;
  const room = row.roomAmount === null ? null : toLkr(row.roomAmount, currency, rate);
  const extras = row.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const paid = row.payments.reduce((sum, payment) => sum + payment.amount, 0);
  const byChannel = row.collectedBy === PaymentCollector.CHANNEL;

  const villaCharges = byChannel ? extras : room === null ? null : room + extras;
  const totals: BillTotals = {
    room,
    extras,
    total: room === null ? null : room + extras,
    paidToChannel: byChannel ? room : 0,
    villaCharges,
    paid,
    due: villaCharges === null ? null : villaCharges - paid,
  };

  const problems: string[] = [];
  if (row.roomAmount === null && !byChannel) {
    problems.push('Enter the room charge before finalising the bill.');
  } else if (row.roomAmount !== null && currency === 'USD' && rate === null) {
    problems.push('Set the dollar rate before finalising: there is no rate to convert the room charge at.');
  }

  return {
    bookingId: row.bookingId,
    status: row.status,
    invoiceNumber: row.invoiceNumber,
    finalizedAt: row.status === BillStatus.FINAL ? row.finalizedAt : null,
    finalizedBy: row.status === BillStatus.FINAL ? row.finalizedBy : null,
    room: {
      amount: row.roomAmount,
      currency,
      collectedBy: row.collectedBy,
      rate: currency === 'USD' ? rate : null,
      rateLocked: currency === 'USD' && row.lockedRate !== null,
      fromPrices: row.roomFromPrices,
      quote,
    },
    lines: row.lines.map((line) => ({
      id: line.id,
      description: line.description,
      menuItemId: line.menuItemId,
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      total: line.unitPrice * line.quantity,
      createdAt: line.createdAt,
    })),
    payments: row.payments.map((payment) => ({
      id: payment.id,
      amount: payment.amount,
      method: payment.method,
      note: payment.note,
      receivedAt: payment.receivedAt,
      receivedBy: payment.receivedBy,
    })),
    totals,
    problems,
    publicToken: row.publicToken,
  };
}

function requireKey(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
  ) {
    throw fieldError('requestKey', 'requestKey: must be a UUID');
  }
  return value.trim().toLowerCase();
}

function parseQuantity(value: unknown): number {
  if (value === undefined || value === null || value === '') return 1;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 99) {
    throw fieldError('quantity', 'Enter how many, from 1 to 99.');
  }
  return number;
}

/** A 400 naming every field at fault. */
function manyErrors(errors: Record<string, string>) {
  const count = Object.keys(errors).length;
  const error = fieldError(Object.keys(errors)[0], Object.values(errors)[0]);
  const response = error.getResponse() as Record<string, unknown>;
  response.errors = errors;
  if (count > 1) response.message = `${count} details need attention.`;
  return error;
}
