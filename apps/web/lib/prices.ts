/**
 * Room prices on screen: amounts as people say them, quotes as one line, and
 * the checks a season form makes before anything is sent.
 *
 * Amounts are integer minor units, as everywhere; `parseAmount` is the bill's
 * own, so a price is typed the same way a room charge is.
 */

import type { BillRepriced, Currency, PriceRun, StayQuote } from './api';
import { parseAmount } from './billing';
import { addDays, isIsoDate } from './calendar';

/** "LKR 25,000" for a whole amount, "USD 95.50" otherwise: a price, not a ledger. */
export function priceText(amount: number, currency: Currency): string {
  const whole = amount % 100 === 0;
  const value = (amount / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${currency} ${value}`;
}

/** " Room charge now LKR 100,000 (was LKR 50,000)." after a stay moved. */
export function repricedText(repriced: BillRepriced | null): string {
  if (!repriced) return '';
  const was =
    repriced.previous.amount === null
      ? ''
      : ` (was ${priceText(repriced.previous.amount, repriced.previous.currency)})`;
  return ` Room charge now ${priceText(repriced.amount, repriced.currency)}${was}.`;
}

const nights = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`;

/** "2 nights × LKR 40,000 · High season", or "1 night · no price set". */
export function runText(run: PriceRun, currency: Currency): string {
  const price = run.amount === null ? 'no price set' : `× ${priceText(run.amount, currency)}`;
  const joiner = run.amount === null ? ' · ' : ' ';
  return `${nights(run.nights)}${joiner}${price}${run.season ? ` · ${run.season.name}` : ''}`;
}

/**
 * A quote in two short phrases: the total, and how it is made up.
 * One run: "LKR 25,000 a night". More: "2 prices" with a season named.
 */
export function quoteSummary(quote: StayQuote): { total: string; detail: string } {
  if (quote.total === null) {
    return {
      total: 'No price',
      detail:
        quote.missingNights === quote.nights
          ? 'No price set for this room'
          : `No price for ${nights(quote.missingNights)}`,
    };
  }
  const total = priceText(quote.total, quote.currency);
  if (quote.runs.length === 1) {
    const run = quote.runs[0];
    return {
      total,
      detail: `${priceText(run.amount ?? 0, quote.currency)} a night${run.season ? ` · ${run.season.name}` : ''}`,
    };
  }
  const seasons = [...new Set(quote.runs.flatMap((run) => (run.season ? [run.season.name] : [])))];
  return {
    total,
    detail: seasons.length > 0 ? `Includes ${seasons.join(', ')}` : `${quote.runs.length} prices`,
  };
}

/** "+60%" or "−20%" against the usual price; null when there is nothing to compare. */
export function changeAgainst(usual: number | null, amount: number | null): string | null {
  if (usual === null || amount === null || usual === 0) return null;
  const change = Math.round(((amount - usual) / usual) * 100);
  if (change === 0) return 'same';
  return change > 0 ? `+${change}%` : `−${Math.abs(change)}%`;
}

/** A price raised or lowered by a percentage, to the whole unit: 25,000 +20% is 30,000. */
export function adjustBy(usual: number, percent: number): number {
  return Math.max(100, Math.round((usual * (100 + percent)) / 100 / 100) * 100);
}

export const SEASON_MAX_NIGHTS = 366;
export const SEASON_NAME_MAX = 40;

export type SeasonDraft = {
  name: string;
  /** First night of the season, as people say it. */
  first: string;
  /** Last night of the season, as people say it: the API's end is the day after. */
  last: string;
  /** A typed price per room id; "" keeps that room's usual price. */
  rates: Record<string, string>;
};

/** What is wrong with a season form, field by field; empty when it can be sent. */
export function seasonProblems(draft: SeasonDraft): Record<string, string> {
  const problems: Record<string, string> = {};
  const name = draft.name.trim();
  if (!name) problems.name = 'Give the season a name, like “High season”.';
  else if (name.length > SEASON_NAME_MAX) problems.name = `Use at most ${SEASON_NAME_MAX} characters.`;

  if (!isIsoDate(draft.first)) problems.first = 'Choose the first night.';
  if (!isIsoDate(draft.last)) problems.last = 'Choose the last night.';
  else if (isIsoDate(draft.first)) {
    if (draft.last < draft.first) problems.last = 'The last night cannot be before the first.';
    else if (nightsOf(draft) > SEASON_MAX_NIGHTS)
      problems.last = `A season can run for at most ${SEASON_MAX_NIGHTS} nights. Make two for longer.`;
  }

  let priced = 0;
  for (const [roomId, typed] of Object.entries(draft.rates)) {
    if (!typed.trim()) continue;
    const amount = parseAmount(typed);
    if (amount === null || amount <= 0) problems[`room:${roomId}`] = 'Enter a price, like 30000 or 180.50.';
    else priced += 1;
  }
  if (priced === 0 && !Object.keys(problems).some((key) => key.startsWith('room:'))) {
    problems.rates = 'Give at least one room a price in this season.';
  }
  return problems;
}

/** Nights in a season form, its first and last night both counted. */
export function nightsOf(draft: Pick<SeasonDraft, 'first' | 'last'>): number {
  if (!isIsoDate(draft.first) || !isIsoDate(draft.last) || draft.last < draft.first) return 0;
  return Math.round((Date.parse(draft.last) - Date.parse(draft.first)) / 86_400_000) + 1;
}

/** The season as the API takes it: `end` is the morning after the last night. */
export function seasonBody(draft: SeasonDraft) {
  return {
    name: draft.name.trim(),
    start: draft.first,
    end: addDays(draft.last, 1),
    rates: Object.entries(draft.rates)
      .filter(([, typed]) => typed.trim() !== '')
      .map(([roomId, amount]) => ({ roomId, amount: amount.trim() })),
  };
}
