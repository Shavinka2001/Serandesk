import type { Booking, RoomBlock, RoomBlockReason } from "./api";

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
 * The new-booking address for free nights of one room: the bookings screen
 * with the form open, the dates and the room filled in. One night unless a
 * departure is given.
 */
export function newBookingHref(
  businessId: string,
  roomId: string,
  arrival: string,
  departure: string = addDays(arrival, 1),
): string {
  const query = new URLSearchParams({
    new: "1",
    arrival,
    departure,
    room: roomId,
  });
  return `/app/${businessId}/bookings?${query.toString()}`;
}

// ---------------------------------------------------------------------------
// Room blocks
// ---------------------------------------------------------------------------

/** A block in the shape the night arithmetic above reads. */
export function blockAsStay(
  block: Pick<RoomBlock, "roomId" | "start" | "end">,
): Pick<Booking, "roomId" | "arrival" | "departure"> {
  return { roomId: block.roomId, arrival: block.start, departure: block.end };
}

/** The words for a block's reason, on the bar and in the sheet. */
export const BLOCK_REASON_LABEL: Record<RoomBlockReason, string> = {
  MAINTENANCE: "Maintenance",
  OWNER_USE: "Owner’s use",
  OTHER: "Blocked",
};

/** A block's name on the calendar: its note when it has one, else the reason. */
export function blockTitle(block: Pick<RoomBlock, "reason" | "note">): string {
  return block.note ?? BLOCK_REASON_LABEL[block.reason];
}

/** Room-nights off sale in a view, and rooms off sale tonight (null out of view). */
export function blockedFigures(
  blocks: Pick<RoomBlock, "roomId" | "start" | "end">[],
  from: string,
  length: number,
  today: string,
): { blockedNights: number; blockedTonight: number | null } {
  let blockedNights = 0;
  for (const block of blocks)
    blockedNights += nightsInView(blockAsStay(block), from, length).length;

  const todayIndex = daysBetween(from, today);
  const tonightInView = todayIndex >= 0 && todayIndex < length;

  return {
    blockedNights,
    blockedTonight: tonightInView
      ? new Set(
          blocks
            .filter((block) => block.start <= today && block.end > today)
            .map((block) => block.roomId),
        ).size
      : null,
  };
}

// ---------------------------------------------------------------------------
// Choosing nights
// ---------------------------------------------------------------------------

/** A run of free nights in one room, as column indexes, `last` included. */
export type NightSelection = { roomId: string; first: number; last: number };

/**
 * The free nights between where a drag began and where the pointer is now.
 *
 * Only ever a run with no gap: the selection grows from the anchor towards
 * the pointer and stops at the first night that is not free, so dragging
 * across a stay never selects nights on its far side.
 */
export function stretchSelection(
  free: ReadonlySet<number>,
  anchor: number,
  pointer: number,
): { first: number; last: number } {
  if (!free.has(anchor)) return { first: anchor, last: anchor };
  const step = pointer >= anchor ? 1 : -1;
  let reached = anchor;
  while (reached !== pointer && free.has(reached + step)) reached += step;
  return step === 1
    ? { first: anchor, last: reached }
    : { first: reached, last: anchor };
}

/**
 * The most nights a selection starting at `first` may hold.
 *
 * Inside the view it stops at the next night that is taken. A run that
 * reaches the last column may go on past it, up to `beyond` nights in all:
 * those nights are not on screen, and the booking form or the API checks
 * them instead.
 */
export function longestFrom(
  free: ReadonlySet<number>,
  first: number,
  length: number,
  beyond = 60,
): number {
  let count = 0;
  while (first + count < length && free.has(first + count)) count += 1;
  if (count === 0) return 0;
  return first + count === length ? Math.max(count, beyond) : count;
}

/** The longest a room can be blocked in one go, as the API allows. */
export const BLOCK_MAX_NIGHTS = 366;
export const BLOCK_NOTE_MAX = 120;

export type BlockFormProblems = Partial<
  Record<"room" | "start" | "end" | "note", string>
>;

/**
 * What is wrong with a block before it is sent, field by field, in the
 * API's own rules. The API stays the authority; this saves a round trip and
 * says it beside the field.
 */
export function blockFormProblems(
  values: {
    roomId: string;
    start: string;
    end: string;
    reason: RoomBlockReason;
    note: string;
  },
  today: string,
): BlockFormProblems {
  const problems: BlockFormProblems = {};
  if (!values.roomId) problems.room = "Choose the room.";

  if (!isIsoDate(values.start)) problems.start = "Choose the first night.";
  else if (values.start < today)
    problems.start = "That night has passed. Choose tonight or later.";

  if (!isIsoDate(values.end)) problems.end = "Choose the day it is free again.";
  else if (isIsoDate(values.start) && values.end <= values.start)
    problems.end = "This must be at least one day after the first night.";
  else if (
    isIsoDate(values.start) &&
    daysBetween(values.start, values.end) > BLOCK_MAX_NIGHTS
  )
    problems.end = `Block at most ${BLOCK_MAX_NIGHTS} nights at a time.`;

  const note = values.note.trim();
  if (values.reason === "OTHER" && !note)
    problems.note = "Say what the room is blocked for.";
  else if (note.length > BLOCK_NOTE_MAX)
    problems.note = `Use at most ${BLOCK_NOTE_MAX} characters.`;

  return problems;
}

// ---------------------------------------------------------------------------
// Changing a stay on the calendar
// ---------------------------------------------------------------------------

/** What a drag on a stay's bar does: the whole bar, or one of its ends. */
export type DragMode = "move" | "start" | "end";

type ChangeableStay = Pick<
  Booking,
  | "id"
  | "roomId"
  | "arrival"
  | "departure"
  | "checkedInAt"
  | "checkedOutAt"
  | "imported"
>;

/**
 * What may be changed about a stay, the way the API allows it, so the
 * calendar never offers a drag that would only be refused. Null when nothing
 * may: a channel's stay, a checked-out stay, or one already over.
 *
 * A checked-in guest keeps the arrival date, so the bar's start and its
 * dates as a whole stay put; they may still move room and change the
 * departure. A final bill is not known here, and the API says so on saving.
 */
export function stayChanges(
  stay: ChangeableStay,
  today: string,
): { dates: boolean; start: boolean; end: boolean; room: boolean } | null {
  if (stay.imported || stay.checkedOutAt) return null;
  if (stay.checkedInAt)
    return { dates: false, start: false, end: true, room: true };
  if (stay.departure <= today) return null;
  return { dates: true, start: true, end: true, room: true };
}

/** A stay's room and dates, as a drag or the form proposes them. */
export type StayPlan = { roomId: string; arrival: string; departure: string };

/**
 * Where a drag puts a stay: `days` columns along, and into `roomId`.
 *
 * Held to what the API accepts, so the shadow never shows a place the stay
 * cannot go: nothing moves into the past (a stay is pushed to start today
 * instead), a stay keeps at least one night, and a checked-in guest's
 * arrival does not move.
 */
export function planDrag(
  stay: ChangeableStay,
  mode: DragMode,
  days: number,
  roomId: string,
  today: string,
): StayPlan {
  const rules = stayChanges(stay, today);
  const unchanged = {
    roomId: stay.roomId,
    arrival: stay.arrival,
    departure: stay.departure,
  };
  if (!rules) return unchanged;

  if (mode === "move") {
    const room = rules.room ? roomId : stay.roomId;
    if (!rules.dates || days === 0) return { ...unchanged, roomId: room };
    const nights = daysBetween(stay.arrival, stay.departure);
    let arrival = addDays(stay.arrival, days);
    if (arrival < today) arrival = today;
    return { roomId: room, arrival, departure: addDays(arrival, nights) };
  }

  if (mode === "end") {
    if (!rules.end || days === 0) return unchanged;
    const earliest = [
      addDays(stay.arrival, 1),
      stay.checkedInAt ? today : addDays(today, 1),
    ].sort()[1];
    let departure = addDays(stay.departure, days);
    if (departure < earliest) departure = earliest;
    return { ...unchanged, departure };
  }

  if (!rules.start || days === 0) return unchanged;
  let arrival = addDays(stay.arrival, days);
  if (arrival < today) arrival = today;
  const latest = addDays(stay.departure, -1);
  if (arrival > latest) arrival = latest;
  return { ...unchanged, arrival };
}

/** True when a plan is where the stay already is. */
export function samePlan(stay: StayPlan, plan: StayPlan): boolean {
  return (
    stay.roomId === plan.roomId &&
    stay.arrival === plan.arrival &&
    stay.departure === plan.departure
  );
}

/**
 * What stands in the way of a plan on screen: another stay's guest name or a
 * block's title, or null. Advice only, from what was read; the API decides.
 */
export function planClash(
  plan: StayPlan,
  stayId: string,
  bookings: Pick<
    Booking,
    "id" | "roomId" | "arrival" | "departure" | "guestName"
  >[],
  blocks: Pick<RoomBlock, "roomId" | "start" | "end" | "reason" | "note">[],
): string | null {
  const overlaps = (arrival: string, departure: string) =>
    arrival < plan.departure && departure > plan.arrival;

  const stay = bookings.find(
    (other) =>
      other.id !== stayId &&
      other.roomId === plan.roomId &&
      overlaps(other.arrival, other.departure),
  );
  if (stay) return stay.guestName;

  const block = blocks.find(
    (other) => other.roomId === plan.roomId && overlaps(other.start, other.end),
  );
  return block ? `a block (${blockTitle(block)})` : null;
}
