import { BadRequestException } from '@nestjs/common';

/**
 * Property-local calendar dates.
 *
 * A stay is two dates on the property's own wall calendar, not two instants.
 * "Arriving on 1 December" means the same thing to the staff on the terrace
 * whatever time zone the server stands in, so every date crossing this API is
 * the plain string `YYYY-MM-DD`, stored in a DATE column, and never converted
 * to or from an instant along the way.
 *
 * The one place a time zone is needed is the question "what is today?", which
 * decides whether a stay is still upcoming. That is answered in the business's
 * own zone - `Asia/Colombo` for the YARA pilot - and nowhere else.
 */

/** A calendar date as `YYYY-MM-DD`. */
export type IsoDate = string;

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds in a day. Dates are whole days apart, so this is exact. */
const DAY = 86_400_000;

function fail(field: string, message: string): never {
  throw new BadRequestException(`${field}: ${message}`);
}

/**
 * A date from a request body or query string.
 *
 * The shape is checked, and then the date is checked for existing: `2026-02-30`
 * has the right shape and is not a day, and a database that silently rounded
 * it would give the villa a booking nobody made.
 */
export function requireIsoDate(value: unknown, field: string): IsoDate {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(field, 'is required');
  }

  const trimmed = (value as string).trim();
  const match = SHAPE.exec(trimmed);
  if (!match) fail(field, 'must be a date in the form YYYY-MM-DD');

  const [, year, month, day] = match;
  const asUtc = Date.UTC(Number(year), Number(month) - 1, Number(day));

  // Round-tripping is what catches a day that does not exist: the 30th of
  // February comes back as the 1st or 2nd of March and no longer matches.
  if (toIsoDate(new Date(asUtc)) !== trimmed) {
    fail(field, 'must be a real calendar date');
  }

  return trimmed;
}

/**
 * A DATE column read back through Prisma, as a calendar date again.
 *
 * Prisma hands a DATE to JavaScript as midnight UTC of that day, so the first
 * ten characters of the ISO form are the date itself. Never use the local
 * getters here: in a zone behind UTC they would report the day before.
 */
export function toIsoDate(value: Date): IsoDate {
  return value.toISOString().slice(0, 10);
}

/**
 * A calendar date as the value to send to a DATE column.
 *
 * Midnight UTC, to match how Prisma reads one back, so a comparison in a
 * query means what it says.
 */
export function toDateColumn(date: IsoDate): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/**
 * Today, on the given property's wall calendar.
 *
 * `Intl` is asked for the parts rather than for a formatted string, so the
 * answer does not depend on the locale the process happens to run under.
 *
 * An unusable zone falls back to UTC rather than failing the request: a
 * mistyped time zone on one business must not take its bookings screen down,
 * and being a few hours out about "today" is the smaller fault. The zone is
 * ours to set, not something a customer types.
 */
export function todayInZone(timeZone: string): IsoDate {
  return dateInZone(new Date(), timeZone);
}

/**
 * The calendar date an instant falls on, on the given zone's wall calendar.
 *
 * Used where an instant has to become a date - a channel's calendar that
 * sends a check-in as a UTC time rather than a plain date - and for today.
 * The same fallback as `todayInZone`: an unusable zone answers in UTC.
 */
export function dateInZone(instant: Date, timeZone: string): IsoDate {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(instant);

    const value = (type: string) => parts.find((part) => part.type === type)?.value;

    const year = value('year');
    const month = value('month');
    const day = value('day');

    if (!year || !month || !day) throw new Error('incomplete');

    return `${year}-${month}-${day}`;
  } catch {
    return toIsoDate(instant);
  }
}

/**
 * A calendar date in a sentence for a person: "Thu 10 Dec 2026". Formatted in
 * UTC because the value is a date, not an instant.
 */
export function formatLongDate(date: IsoDate): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
    .format(toDateColumn(date))
    .replace(',', '');
}

/** The calendar date a whole number of days after (or before) another. */
export function addDays(date: IsoDate, days: number): IsoDate {
  return toIsoDate(new Date(toDateColumn(date).getTime() + days * DAY));
}

/** Whole days between two calendar dates: the number of nights of a stay. */
export function nightsBetween(arrival: IsoDate, departure: IsoDate): number {
  return Math.round(
    (toDateColumn(departure).getTime() - toDateColumn(arrival).getTime()) / DAY,
  );
}

/**
 * A date from a query string that may legitimately be absent.
 *
 * Absent means "the caller did not choose a day", which the caller above
 * answers with the property's own today. A date that is present but not a
 * date is still a 400: a mistyped day must not silently become today, or the
 * desk would be shown one list while believing it asked for another.
 *
 * A blank string counts as absent, because that is what an empty query
 * parameter in a URL amounts to.
 */
export function optionalIsoDate(value: unknown, field: string): IsoDate | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  return requireIsoDate(value, field);
}
