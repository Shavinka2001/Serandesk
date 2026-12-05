import { addDays, nightsBetween, type IsoDate } from '../common/dates.js';
import type { Currency } from '../common/money.js';

/**
 * What a stay costs at the villa's room prices, night by night.
 *
 * Pure arithmetic over what was read: the room's usual nightly price and the
 * seasons touching the stay. A night inside a season costs the season's price
 * for this room when it has one, and the usual price otherwise; a night with
 * neither has no price, and then neither has the stay - a total that left
 * out a night would be a wrong bill, not a smaller one.
 */

export type PricedSeason = {
  id: string;
  name: string;
  /** Half-open, like a stay: [start, end) are the nights it prices. */
  start: IsoDate;
  end: IsoDate;
  /** This room's nightly price in the season; null keeps the usual price. */
  amount: number | null;
};

export type NightPrice = {
  date: IsoDate;
  amount: number | null;
  season: { id: string; name: string } | null;
};

/** Consecutive nights at one price, for reading a quote at a glance. */
export type PriceRun = {
  from: IsoDate;
  nights: number;
  amount: number | null;
  season: { id: string; name: string } | null;
};

export type StayQuote = {
  currency: Currency;
  nights: number;
  /** The whole stay, in minor units; null when any night has no price. */
  total: number | null;
  /** Nights with no price, usual or seasonal. */
  missingNights: number;
  runs: PriceRun[];
};

export function priceNights(
  arrival: IsoDate,
  departure: IsoDate,
  usual: number | null,
  seasons: PricedSeason[],
): NightPrice[] {
  const count = nightsBetween(arrival, departure);
  const nights: NightPrice[] = [];
  for (let index = 0; index < count; index += 1) {
    const date = addDays(arrival, index);
    const season = seasons.find((entry) => entry.start <= date && date < entry.end) ?? null;
    const amount = season?.amount ?? usual;
    nights.push({
      date,
      amount,
      season: season && season.amount !== null ? { id: season.id, name: season.name } : null,
    });
  }
  return nights;
}

export function quoteStay(
  arrival: IsoDate,
  departure: IsoDate,
  usual: number | null,
  seasons: PricedSeason[],
  currency: Currency,
): StayQuote {
  const nights = priceNights(arrival, departure, usual, seasons);
  const missingNights = nights.filter((night) => night.amount === null).length;
  const total =
    missingNights > 0 ? null : nights.reduce((sum, night) => sum + (night.amount ?? 0), 0);

  const runs: PriceRun[] = [];
  for (const night of nights) {
    const last = runs.at(-1);
    if (last && last.amount === night.amount && last.season?.id === night.season?.id) {
      last.nights += 1;
    } else {
      runs.push({ from: night.date, nights: 1, amount: night.amount, season: night.season });
    }
  }

  return { currency, nights: nights.length, total, missingNights, runs };
}
