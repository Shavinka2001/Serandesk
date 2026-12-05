import type { Booking } from "./api";

/**
 * The room timeline's arithmetic, kept apart from the screen so it can be
 * tested on its own.
 *
 * Every date here is a calendar date, `YYYY-MM-DD`, worked in UTC. They are
 * days on the villa's wall calendar, not instants, so the browser's own time
 * zone must never touch them.
 */

const DAY = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The view lengths offered: a week, a fortnight, a month. */
export const VIEW_LENGTHS = [7, 14, 30] as const;
export type ViewLength = (typeof VIEW_LENGTHS)[number];

/** Days shown before today when the calendar opens, for this morning's departures. */
export const LEAD_DAYS = 1;

export function isIsoDate(value: string | null | undefined): value is string {
  if (!value || !ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

/** The calendar date a whole number of days after (or before) another. */
export function addDays(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * DAY)
    .toISOString()
    .slice(0, 10);
}

/** Whole days from one calendar date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00.000Z`).getTime() -
      new Date(`${from}T00:00:00.000Z`).getTime()) /
      DAY,
  );
}

/**
 * Today on a zone's wall calendar.
 *
 * Only a first guess, so the calendar can ask for the right days on its very
 * first read. The API's own `today` is what the screen marks, and it replaces
 * this as soon as it arrives.
 */
export function todayInZone(timeZone: string, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const part = (type: string) =>
      parts.find((entry) => entry.type === type)?.value;
    const [year, month, day] = [part("year"), part("month"), part("day")];
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // An unknown zone: UTC is a day out at most, and the API corrects it.
  }
  return now.toISOString().slice(0, 10);
}

/** Where a view of `length` days starts so that `today` is near its left edge. */
export function startFor(today: string): string {
  return addDays(today, -LEAD_DAYS);
}

/** The days of a view, in order. */
export function daysOf(from: string, length: number): string[] {
  return Array.from({ length }, (_, index) => addDays(from, index));
}

/** One column heading: "Sat" over "5", with the month on the 1st and the first column. */
export type DayHeading = {
  date: string;
  weekday: string;
  day: number;
  /** "Dec", shown where a month starts and on the first column. */
  month: string | null;
  weekend: boolean;
};

export function headingFor(date: string, first: boolean): DayHeading {
  const value = new Date(`${date}T00:00:00.000Z`);
  const day = value.getUTCDate();
  const weekdayIndex = value.getUTCDay();

  return {
    date,
    weekday: new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      weekday: "short",
    }).format(value),
    day,
    month:
      first || day === 1
        ? new Intl.DateTimeFormat("en-GB", {
            timeZone: "UTC",
            month: "short",
          }).format(value)
        : null,
    // Saturday and Sunday: the nights a villa fills first.
    weekend: weekdayIndex === 0 || weekdayIndex === 6,
  };
}

/** "5 – 18 Dec 2026", or across months "28 Dec – 10 Jan 2027". */
export function rangeLabel(from: string, length: number): string {
  const last = addDays(from, length - 1);
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${last}T00:00:00.000Z`);
  const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(
      date,
    );

  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${format(start, { day: "numeric", month: "short", year: "numeric" })} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  if (start.getUTCMonth() !== end.getUTCMonth()) {
    return `${format(start, { day: "numeric", month: "short" })} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
  }
  return `${start.getUTCDate()} – ${format(end, { day: "numeric", month: "short", year: "numeric" })}`;
}

/**
 * Where a stay's bar sits in a view, as fractions of the row's width.
 *
 * A stay is drawn from the middle of its arrival day to the middle of its
 * departure day, the way a tape chart is read: the guest arrives in the
 * afternoon and leaves in the morning, so one guest out and the next in on
 * the same day share that day without overlapping. A stay that began before
 * the view, or ends after it, runs to the edge and says so.
 */
export type BarPlacement = {
  left: number;
  width: number;
  /** Began before the first day shown. */
  clippedStart: boolean;
  /** Ends after the last day shown. */
  clippedEnd: boolean;
};

export function placeBar(
  booking: Pick<Booking, "arrival" | "departure">,
  from: string,
  length: number,
): BarPlacement | null {
  const start = daysBetween(from, booking.arrival) + 0.5;
  const end = daysBetween(from, booking.departure) + 0.5;

  // Nothing of it is inside the view.
  if (end <= 0 || start >= length) return null;

  const clippedStart = start < 0;
  const clippedEnd = end > length;
  const left = Math.max(start, 0);
  const right = Math.min(end, length);

  return {
    left: left / length,
    width: (right - left) / length,
    clippedStart,
    clippedEnd,
  };
}

/** The nights of a stay that fall in a view, as indexes of its columns. */
export function nightsInView(
  booking: Pick<Booking, "arrival" | "departure">,
  from: string,
  length: number,
): number[] {
  const first = Math.max(daysBetween(from, booking.arrival), 0);
  const last = Math.min(daysBetween(from, booking.departure), length);
  return Array.from(
    { length: Math.max(last - first, 0) },
    (_, index) => first + index,
  );
}

/**
 * Where a stay stands, which is what its colour says.
 *
 *   - `in-house`: checked in and not yet out;
 *   - `departed`: checked out;
 *   - `no-show`: should have arrived by now and has not checked in;
 *   - `upcoming`: everything else, coloured by where it was booked.
 */
export type StayState = "in-house" | "departed" | "no-show" | "upcoming";

export function stayState(
  booking: Pick<
    Booking,
    "arrival" | "departure" | "checkedInAt" | "checkedOutAt"
  >,
  today: string,
): StayState {
  if (booking.checkedOutAt) return "departed";
  if (booking.checkedInAt) return "in-house";
  if (booking.arrival < today) return "no-show";
  return "upcoming";
}

/** A person's words for a stay state, for the legend and for screen readers. */
export const STATE_LABEL: Record<StayState, string> = {
  "in-house": "In house",
  departed: "Checked out",
  "no-show": "Not checked in yet",
  upcoming: "Coming",
};

/** How full the villa is over a view, and tonight. */
export type Occupancy = {
  /** Room-nights booked in the view, against rooms × days. */
  bookedNights: number;
  totalNights: number;
  /** Rooms with a stay holding tonight, or null when tonight is not in view. */
  tonight: number | null;
  arrivalsToday: number;
  departuresToday: number;
};

export function occupancy(
  bookings: Pick<Booking, "roomId" | "arrival" | "departure">[],
  roomCount: number,
  from: string,
  length: number,
  today: string,
): Occupancy {
  const taken = new Set<string>();
  for (const booking of bookings) {
    for (const night of nightsInView(booking, from, length)) {
      taken.add(`${booking.roomId}:${night}`);
    }
  }

  const todayIndex = daysBetween(from, today);
  const tonightInView = todayIndex >= 0 && todayIndex < length;

  return {
    bookedNights: taken.size,
    totalNights: roomCount * length,
    tonight: tonightInView
      ? new Set(
          bookings
            .filter(
              (booking) =>
                booking.arrival <= today && booking.departure > today,
            )
            .map((booking) => booking.roomId),
        ).size
      : null,
    arrivalsToday: bookings.filter((booking) => booking.arrival === today)
      .length,
    departuresToday: bookings.filter((booking) => booking.departure === today)
      .length,
  };
}

/** A whole percentage, rounded, never NaN. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/**
 * The nights of each room that are free to book from the calendar: inside
 * the view, not in the past, and not held by a stay. Keyed `roomId`, each a
 * set of column indexes.
 */
export function freeNights(
  roomIds: string[],
  bookings: Pick<Booking, "roomId" | "arrival" | "departure">[],
  from: string,
  length: number,
  today: string,
): Map<string, Set<number>> {
  const firstBookable = Math.max(daysBetween(from, today), 0);
  const free = new Map<string, Set<number>>();

  for (const roomId of roomIds) {
    const nights = new Set<number>();
    for (let index = firstBookable; index < length; index += 1)
      nights.add(index);
    free.set(roomId, nights);
  }

  for (const booking of bookings) {
    const nights = free.get(booking.roomId);
    if (!nights) continue;
    for (const night of nightsInView(booking, from, length))
      nights.delete(night);
  }

  return free;
}

/**
 * The new-booking address for one free night of one room: the bookings
 * screen with the form open, the dates and the room filled in.
 */
export function newBookingHref(
  businessId: string,
  roomId: string,
  night: string,
): string {
  const query = new URLSearchParams({
    new: "1",
    arrival: night,
    departure: addDays(night, 1),
    room: roomId,
  });
  return `/app/${businessId}/bookings?${query.toString()}`;
}
