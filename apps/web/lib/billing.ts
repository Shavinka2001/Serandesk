/**
 * Money on screen, and the rules for amounts typed at the desk.
 *
 * Amounts are integer cents end to end. `parseAmount` mirrors the API's
 * (`apps/api/src/common/money.ts`), so a fault is shown beside the field
 * before anything is sent, and the API's own refusal lands in the same place.
 */

import type { Bill, Currency, PaymentCollector, PaymentMethod } from './api';

export const RATE_SCALE = 10_000;
export const MAX_AMOUNT = 1_000_000_000;

/** "1,250.50" typed by a person, as cents, or null when it is not an amount. */
export function parseAmount(value: string, max = MAX_AMOUNT): number | null {
  const text = value.trim().replace(/[,\s]/g, '');
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents <= max ? cents : null;
}

/** "298.5" typed by a person, as ten-thousandths, or null. */
export function parseRate(value: string): number | null {
  const text = value.trim().replace(/[,\s]/g, '');
  const match = /^(\d{1,6})(?:\.(\d{1,4}))?$/.exec(text);
  if (!match) return null;
  const rate = Number(match[1]) * RATE_SCALE + Number((match[2] ?? '').padEnd(4, '0'));
  return rate >= RATE_SCALE && rate <= 100_000 * RATE_SCALE ? rate : null;
}

/** "LKR 53,730.00". */
export function formatMoney(cents: number, currency: Currency | string = 'LKR'): string {
  const value = (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${value}`;
}

/** Cents as the plain number a field holds: 5373000 -> "53730", 18010 -> "180.10". */
export function amountInput(cents: number | null): string {
  if (cents === null) return '';
  const whole = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0')}`;
}

/** "298.50" from ten-thousandths, trimmed to what matters. */
export function formatRate(rate: number): string {
  const value = rate / RATE_SCALE;
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

/** A dollar amount in rupee cents at a rate, as the API rounds it. */
export function toLkr(amount: number, currency: Currency, rate: number | null): number | null {
  if (currency === 'LKR') return amount;
  if (rate === null) return null;
  const product = BigInt(amount) * BigInt(rate);
  const scale = BigInt(RATE_SCALE);
  const whole = product / scale;
  return Number((product % scale) * BigInt(2) >= scale ? whole + BigInt(1) : whole);
}

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  BANK_TRANSFER: 'Bank transfer',
  OTHER: 'Other',
};

export const COLLECTOR_LABEL: Record<PaymentCollector, string> = {
  VILLA: 'The villa',
  CHANNEL: 'The channel',
};

/** The guest's balance in one short phrase, for lists and badges. */
export function dueLabel(bill: Pick<Bill, 'totals' | 'status'>): string {
  const due = bill.totals.due;
  if (due === null) return 'Room charge needed';
  if (due <= 0) return bill.status === 'FINAL' ? 'Paid in full' : 'Nothing due';
  return `${formatMoney(due)} due`;
}
