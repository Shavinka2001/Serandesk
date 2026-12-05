"use client";

import type { StayQuote } from "@/lib/api";
import { formatStayDate } from "@/lib/messages";
import { priceText, runText } from "@/lib/prices";

const nightsText = (count: number) =>
  `${count} ${count === 1 ? "night" : "nights"}`;

/** A stay at the room prices: the total, then each run of nights at one price. */
export function QuoteLines({ quote }: { quote: StayQuote }) {
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-ink-soft">{nightsText(quote.nights)}</span>
        <span
          className={`font-display text-2xl tabular-nums ${quote.total === null ? "text-rust" : "text-ink"}`}
        >
          {quote.total === null ? "No price" : priceText(quote.total, quote.currency)}
        </span>
      </p>
      <ul className="mt-2 flex flex-col gap-1 text-sm text-ink-soft">
        {quote.runs.map((run) => (
          <li key={run.from} className={run.amount === null ? "text-rust" : ""}>
            {formatStayDate(run.from, { year: false })}: {runText(run, quote.currency)}
          </li>
        ))}
      </ul>
      {quote.total === null && (
        <p className="mt-2 text-xs text-ink-soft">
          Give the room a usual price, or a season price for those nights.
        </p>
      )}
    </div>
  );
}
