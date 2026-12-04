/**
 * Money, as integer minor units (cents), and the dollar rate.
 *
 * Nothing here uses floating point for a stored amount: "180.10" typed at the
 * desk becomes 18010 cents by reading the digits, not by multiplying 180.1 by
 * 100 (which is 18009.999…). A rate is integer ten-thousandths of a rupee per
 * dollar, so 298.5 is 2985000, and a conversion is one integer multiply and
 * one rounding.
 */

export const CURRENCIES = ['LKR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Rate scale: ten-thousandths of a rupee. */
export const RATE_SCALE = 10_000;

/** The most one amount may be: LKR 10,000,000.00 (or $10,000,000.00). */
export const MAX_AMOUNT = 1_000_000_000;

/**
 * An amount typed by a person, as cents, or null when it is not one.
 *
 * Accepts "1,250", "1250.5", "1250.50" and plain numbers; refuses a third
 * decimal, a minus sign, letters, and anything over `max`.
 */
export function parseAmount(value: unknown, max = MAX_AMOUNT): number | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim().replace(/[,\s]/g, '');
  } else {
    return null;
  }

  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;

  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents <= max ? cents : null;
}

/** A rate typed by a person ("298.5"), as ten-thousandths, or null. Between 1 and 100,000. */
export function parseRate(value: unknown): number | null {
  const text =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : typeof value === 'string'
        ? value.trim().replace(/[,\s]/g, '')
        : '';

  const match = /^(\d{1,6})(?:\.(\d{1,4}))?$/.exec(text);
  if (!match) return null;

  const rate = Number(match[1]) * RATE_SCALE + Number((match[2] ?? '').padEnd(4, '0'));
  return rate >= RATE_SCALE && rate <= 100_000 * RATE_SCALE ? rate : null;
}

/** A rate from a market feed (a float like 298.4567), as ten-thousandths, or null. */
export function rateFromFloat(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rate = Math.round(value * RATE_SCALE);
  return rate >= RATE_SCALE && rate <= 100_000 * RATE_SCALE ? rate : null;
}

/**
 * An amount in rupee cents. Rupees pass through; dollars are multiplied by
 * the rate and rounded half away from zero to the nearest cent. Null when a
 * dollar amount has no rate to go by.
 */
export function toLkr(amount: number, currency: Currency, rate: number | null): number | null {
  if (currency === 'LKR') return amount;
  if (rate === null) return null;
  // BigInt: 10^9 cents × 10^9 ten-thousandths overflows a double's exact range.
  const product = BigInt(amount) * BigInt(rate);
  const scale = BigInt(RATE_SCALE);
  const whole = product / scale;
  const rest = product % scale;
  return Number(rest * 2n >= scale ? whole + 1n : whole);
}

/** "LKR 53,730.00" / "USD 180.00", for sentences the API writes. */
export function formatMoney(cents: number, currency: Currency | string = 'LKR'): string {
  const value = (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${value}`;
}

/** "298.5000" from ten-thousandths. */
export function formatRate(rate: number): string {
  return (rate / RATE_SCALE).toFixed(4);
}
