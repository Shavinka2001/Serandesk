'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ButtonLink,
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  SectionTitle,
  Spinner,
  StatusDot,
  TextLink,
} from '../../components/ui';
import {
  canManageBookings,
  canManageTeam,
  hasRooms,
  useWorkspace,
} from '../../components/workspace';
import { formatCheckedIn } from '@/lib/check-in';
import { CheckInSheet } from './check-in-sheet';
import { CheckOutSheet } from './check-out-sheet';
import { WhatsAppSheet } from './whatsapp-sheet';
import { BillSheet } from './bill-sheet';
import { WhatsAppIcon } from '../../components/sheet';
import {
  api,
  type Booking,
  type HousekeepingStatus,
  type MessageKind,
  type PendingInvitation,
  type Property,
  type TeamMember,
} from '@/lib/api';
import {
  formatStayDate,
  friendly,
  kindOf,
  nextDay,
  sourceLabel,
  type ApiFailure,
} from '@/lib/messages';

/**
 * The screen a member lands in.
 *
 * For a villa this is the front desk: one day at a time, who arrives and who
 * leaves, on the property's own wall calendar. It is the first thing read at
 * the start of a shift and the thing glanced at on a phone behind the desk,
 * so it is built for that width first and only then given room to spread out.
 *
 * A restaurant has no rooms and no arrivals, so it keeps the plain workspace
 * overview below. Breakfast orders and covers are a later milestone, and
 * nothing that is not built is dressed up here as a feature.
 *
 * The business name, the signed-in address and the role all live in the
 * chrome, so nothing here repeats them. Team management lives on the sidebar,
 * which is where an Owner goes for it.
 */
export default function OverviewPage() {
  const { business } = useWorkspace();

  // Housekeeping never gets here: the workspace chrome takes them to their
  // board instead.
  return hasRooms(business.type) ? <FrontDesk /> : <BusinessOverview />;
}

/** Whether each room is ready, by room id; null until read, or if it could not be. */
type Readiness = Map<string, HousekeepingStatus> | null;

/* ------------------------------------------------------------------ *
 * The front desk
 * ------------------------------------------------------------------ */

/** Which of the two days the desk is looking at. */
type DayChoice = 'today' | 'tomorrow';

/**
 * What is known about one day.
 *
 * `ready` with two empty lists is a real answer — a quiet day — and is shown
 * as one. `failed` is the request not arriving, which is a different sentence
 * and a different action, and the two are never allowed to collapse into each
 * other: "no arrivals today" and "we could not find out" ask opposite things
 * of whoever is on shift.
 */
type DayState =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      /** Today, on the property's wall calendar, as the API measures it. */
      today: string;
      /** The day these lists are for. */
      date: string;
      timezone: string;
      arrivals: Booking[];
      departures: Booking[];
      /** Guests in the villa who neither arrive nor leave that day. */
      staying: Booking[];
    }
  | { kind: 'failed'; message: string; retryable: boolean };

function FrontDesk() {
  const { businessId, role } = useWorkspace();
  const mayBook = canManageBookings(role);

  const [state, setState] = useState<DayState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  /**
   * Which day was last asked for.
   *
   * Only ever used to work out which date to request. What the screen *says*
   * is derived from the answer instead, so a desk that crossed midnight while
   * sitting on Tomorrow is corrected by the next read rather than left
   * labelling today as tomorrow.
   */
  const [choice, setChoice] = useState<DayChoice>('today');

  /**
   * Today, as the last successful read reported it.
   *
   * Needed to work out what tomorrow is, and deliberately taken from the API
   * rather than the browser: a laptop whose clock or time zone is wrong must
   * not move the villa's day. It is updated on every successful read, so it
   * follows the property across midnight.
   */
  const [today, setToday] = useState<string | null>(null);

  /**
   * Whether each room is ready for its guest, from the housekeeping board.
   * A nice-to-have beside the day: if it cannot be read, the arrivals are
   * shown without it rather than not at all.
   */
  const [readiness, setReadiness] = useState<Readiness>(null);
  const readReadiness = useCallback(async () => {
    const result = await api.housekeeping(businessId);
    if (result.ok) {
      setReadiness(new Map(result.data.board.rooms.map((room) => [room.id, room.status])));
    }
  }, [businessId]);

  useEffect(() => {
    let live = true;
    void api.housekeeping(businessId).then((result) => {
      if (live && result.ok) {
        setReadiness(new Map(result.data.board.rooms.map((room) => [room.id, room.status])));
      }
    });
    return () => {
      live = false;
    };
  }, [businessId]);

  /** The arrival whose check-in sheet is open, if any. */
  const [checkingIn, setCheckingIn] = useState<Booking | null>(null);
  const closeCheckIn = useCallback(() => setCheckingIn(null), []);

  /** The departing guest whose check-out sheet is open, if any. */
  const [checkingOut, setCheckingOut] = useState<Booking | null>(null);
  const closeCheckOut = useCallback(() => setCheckingOut(null), []);

  /** The guest whose WhatsApp sheet is open, if any. */
  const [messaging, setMessaging] = useState<{ booking: Booking; kind?: MessageKind } | null>(null);
  const closeMessaging = useCallback(() => setMessaging(null), []);
  const openMessaging = useCallback((booking: Booking) => setMessaging({ booking }), []);

  /** The guest whose bill is open, if any. */
  const [billing, setBilling] = useState<Booking | null>(null);
  const closeBilling = useCallback(() => setBilling(null), []);

  /** A saved check-in, folded into the lists without reading the day again. */
  const applySaved = useCallback((saved: Booking) => {
    setState((current) =>
      current.kind === 'ready'
        ? {
            ...current,
            arrivals: current.arrivals.map((entry) => (entry.id === saved.id ? saved : entry)),
            departures: current.departures.map((entry) => (entry.id === saved.id ? saved : entry)),
            staying: current.staying.map((entry) => (entry.id === saved.id ? saved : entry)),
          }
        : current,
    );
  }, []);

  /**
   * Reads one day.
   *
   * Today is asked for by asking for no date at all, which is the one way to
   * be sure the day is the property's and not this browser's. Tomorrow is the
   * day after the API's own today, so it is only ever requested once a
   * successful read has said what today is.
   */
  const read = useCallback(
    async (date?: string): Promise<DayState> => {
      const result = await api.bookingDay(businessId, date);

      if (result.ok) {
        return {
          kind: 'ready',
          today: result.data.today,
          date: result.data.date,
          timezone: result.data.timezone,
          arrivals: result.data.arrivals,
          departures: result.data.departures,
          // An API from before this list existed sends none.
          staying: result.data.staying ?? [],
        };
      }

      const failure = result as ApiFailure;

      return {
        kind: 'failed',
        message: friendly(failure, 'bookings'),
        retryable: kindOf(failure) !== 'denied',
      };
    },
    [businessId],
  );

  useEffect(() => {
    // The state is set after the await, and skipped once this screen is gone,
    // so a slow response cannot write over a page that has moved on.
    let cancelled = false;

    void (async () => {
      const next = await read();
      if (cancelled) return;

      setState(next);
      if (next.kind === 'ready') setToday(next.today);
    })();

    return () => {
      cancelled = true;
    };
  }, [read]);

  /**
   * Shows one of the two days, reading it fresh.
   *
   * Pressing the day already on screen is a refresh, which is what somebody
   * at the desk reaches for after a booking is taken on another device. The
   * previous day's lists are left in place while the new ones are read, so
   * the screen does not blink back to a spinner on every press.
   */
  function show(which: DayChoice) {
    setChoice(which);
    setRetrying(true);

    const date = which === 'tomorrow' && today ? nextDay(today) : undefined;

    void read(date)
      .then((next) => {
        setState(next);
        if (next.kind === 'ready') setToday(next.today);
      })
      .finally(() => setRetrying(false));
  }

  const action = mayBook ? (
    <ButtonLink href={`/app/${businessId}/bookings?new=1`}>New booking</ButtonLink>
  ) : undefined;

  if (state.kind === 'loading') {
    return (
      <>
        <PageHeader title="Front desk" action={action} />
        <Spinner label="Reading today’s arrivals…" />
      </>
    );
  }

  // Nothing is known about the day, so there are no lists and no counts: an
  // empty state here would be a quiet day we invented. The one thing worth
  // offering is another go — and a new booking, which does not depend on this
  // read having worked.
  if (state.kind === 'failed') {
    return (
      <>
        <PageHeader title="Front desk" action={action} />
        <LoadFailure
          title="Couldn’t load the day"
          onRetry={state.retryable ? () => show(choice) : undefined}
          retrying={retrying}
          retryLabel="Retry"
          extra={<TextLink href={`/app/${businessId}/bookings`}>Open Bookings</TextLink>}
        >
          {state.message}
        </LoadFailure>
      </>
    );
  }

  // Which day the answer is actually about, read off the answer itself rather
  // than off the button that was pressed.
  const showing = relativeDay(state.date, state.today);

  // How the day is named in a sentence. "today" and "tomorrow" are what the
  // desk says; anything else — a screen that has just crossed midnight while
  // sitting on tomorrow — is named by its date rather than by a word that
  // would be wrong.
  const when = showing === null ? `on ${formatStayDate(state.date, { year: false })}` : showing;

  const turnovers = turnoversOf(state.arrivals, state.departures);
  const turnoverRoomIds = new Set(turnovers.map((turnover) => turnover.roomId));

  return (
    <>
      <PageHeader
        title="Front desk"
        hint="Arrivals, departures and the guests staying, on the villa’s own calendar."
        action={action}
      />

      <div className="flex flex-col gap-3">
        <DaySwitch selected={showing} busy={retrying} onSelect={show} />

        {/* The day in full, so "today" is never the only thing to go on. */}
        <p className="text-sm text-ink-soft">
          {formatStayDate(state.date)} · {state.timezone}
        </p>
      </div>

      {/* A screen reader gets the shape of the day in one sentence, because on
          a phone the two lists are a long way apart. */}
      <p aria-live="polite" className="sr-only">
        {`${formatStayDate(state.date)}: ${countLabel(state.arrivals.length, 'arrival')}, ` +
          `${countLabel(state.departures.length, 'departure')}, ` +
          `${countLabel(state.staying.length, 'guest')} staying.`}
      </p>

      {turnovers.length > 0 && (
        <Notice
          tone="attention"
          title={
            turnovers.length === 1
              ? `1 room turns over ${when}`
              : `${turnovers.length} rooms turn over ${when}`
          }
        >
          <ul className="flex flex-col gap-1.5">
            {turnovers.map((turnover) => (
              <li key={turnover.roomId} className="break-anywhere">
                <span className="font-medium">{turnover.roomName}</span>:{' '}
                {turnover.departing.guestName} out, {turnover.arriving.guestName} in.
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {/* One column on a phone, two once there is room. Arrivals first: it is
          what the shift is planned around. */}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
        <DayList
          heading="Arrivals"
          bookings={state.arrivals}
          when={when}
          turnoverRoomIds={turnoverRoomIds}
          direction="arrival"
          action={action}
          mayBook={mayBook}
          // Only today's arrivals can be checked in: the API holds a first
          // check-in to the stay's own days.
          onCheckIn={showing === 'today' ? setCheckingIn : undefined}
          onMessage={openMessaging}
          onBill={setBilling}
          readiness={showing === 'today' ? readiness : null}
        />
        <DayList
          heading="Departures"
          bookings={state.departures}
          when={when}
          turnoverRoomIds={turnoverRoomIds}
          direction="departure"
          onCheckOut={setCheckingOut}
          onMessage={openMessaging}
          onBill={setBilling}
        />
      </div>

      {/* Everyone else in the villa: arrived on an earlier day, leaving on a
          later one. Below the day's comings and goings, which are what the
          shift is planned around. */}
      <DayList
        heading="In house"
        bookings={state.staying}
        when={when}
        turnoverRoomIds={turnoverRoomIds}
        direction="staying"
        // A guest mid-stay who was never checked in can still be, today.
        onCheckIn={showing === 'today' ? setCheckingIn : undefined}
        onCheckOut={setCheckingOut}
        onMessage={openMessaging}
        onBill={setBilling}
      />

      <p className="text-sm text-ink-soft">
        <TextLink href={`/app/${businessId}/bookings`}>See every upcoming booking</TextLink>
      </p>

      {checkingIn && (
        <CheckInSheet
          businessId={businessId}
          booking={checkingIn}
          onClose={closeCheckIn}
          onSaved={applySaved}
        />
      )}

      {checkingOut && (
        <CheckOutSheet
          businessId={businessId}
          booking={checkingOut}
          onClose={closeCheckOut}
          onChanged={(saved) => {
            applySaved(saved);
            // A check-out marks the room to clean.
            void readReadiness();
          }}
          onOpenBill={(booking) => {
            setCheckingOut(null);
            setBilling(booking);
          }}
          onSendWhatsApp={(booking, kind) => {
            setCheckingOut(null);
            setMessaging({ booking, kind });
          }}
        />
      )}

      {billing && (
        <BillSheet
          businessId={businessId}
          booking={billing}
          onClose={closeBilling}
          onSendWhatsApp={(booking) => {
            setBilling(null);
            setMessaging({ booking, kind: 'BILL' });
          }}
        />
      )}

      {messaging && (
        <WhatsAppSheet
          businessId={businessId}
          booking={messaging.booking}
          initialKind={messaging.kind}
          today={state.today}
          onClose={closeMessaging}
          onUpdated={applySaved}
        />
      )}
    </>
  );
}

/**
 * Today or tomorrow.
 *
 * Two buttons rather than a date picker: the desk works a shift at a time,
 * and the two days it needs are the two it is given. Each one fills half the
 * width on a phone so both clear a 44px target at 360px, and they shrink to
 * their labels once the screen is wider.
 *
 * A toggle rather than a tab list: there is no panel to own, and both buttons
 * re-read the day they name, so pressing the one already selected is a
 * refresh. `aria-pressed` says which is showing without promising arrow-key
 * navigation that is not there.
 */
function DaySwitch({
  selected,
  busy,
  onSelect,
}: {
  selected: DayChoice | null;
  busy: boolean;
  onSelect: (which: DayChoice) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Which day"
      aria-busy={busy || undefined}
      className="flex w-full gap-1 rounded-xl border border-sand-deep bg-porcelain p-1 sm:w-fit"
    >
      {(['today', 'tomorrow'] as const).map((which) => {
        const active = selected === which;

        return (
          <button
            key={which}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(which)}
            className={`min-h-11 flex-1 rounded-lg px-4 text-[0.9375rem] transition-colors focus-ring sm:flex-initial sm:px-6 ${
              active
                ? 'bg-lagoon font-semibold text-porcelain'
                : 'font-medium text-ink-soft hover:bg-sand-soft hover:text-ink'
            }`}
          >
            {which === 'today' ? 'Today' : 'Tomorrow'}
          </button>
        );
      })}
    </div>
  );
}

/**
 * One side of the day: the arrivals, or the departures.
 *
 * The same component for both, because they are the same rows read from the
 * two ends of a stay, and a desk should not have to learn two layouts. What
 * differs is the one line of context under each guest: an arrival is told how
 * long they are staying and when they leave, a departure when they arrived.
 *
 * An empty list is only ever rendered after a successful read — the caller
 * shows a failure instead — so "No arrivals today" always means the villa is
 * quiet and never that the screen does not know.
 */
/** Which part of the day a guest is in. */
type Direction = 'arrival' | 'departure' | 'staying';

function DayList({
  heading,
  bookings,
  when,
  turnoverRoomIds,
  direction,
  action,
  mayBook = false,
  onCheckIn,
  onCheckOut,
  onMessage,
  onBill,
  readiness = null,
}: {
  heading: string;
  bookings: Booking[];
  /** How the day reads in a sentence: "today", "tomorrow", or "on Wed 3 Mar". */
  when: string;
  turnoverRoomIds: Set<string>;
  direction: Direction;
  /** The one primary action, repeated here only where it helps. */
  action?: ReactNode;
  mayBook?: boolean;
  /** Opens the check-in for an arrival; absent where check-in is not open. */
  onCheckIn?: (booking: Booking) => void;
  /** Opens the check-out for a departing guest. */
  onCheckOut?: (booking: Booking) => void;
  /** Opens the WhatsApp sheet for a guest. */
  onMessage?: (booking: Booking) => void;
  /** Opens the guest's bill. */
  onBill?: (booking: Booking) => void;
  /** Whether each room is ready, for arrivals still to check in. */
  readiness?: Readiness;
}) {
  const empty = {
    arrival: { title: `No arrivals ${when}`, text: 'Nobody is due to check in.' },
    departure: { title: `No departures ${when}`, text: 'Nobody is due to check out.' },
    staying: {
      title: `No other guests staying ${when}`,
      text: 'Guests who arrived on an earlier day and leave on a later one show here.',
    },
  }[direction];

  return (
    <section aria-label={`${heading} ${when}`} className="flex min-w-0 flex-col gap-3 lg:gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <SectionTitle>{heading}</SectionTitle>
        {bookings.length > 0 && (
          <p className="shrink-0 text-sm text-ink-soft tabular-nums">{bookings.length}</p>
        )}
      </div>

      {bookings.length === 0 ? (
        <EmptyState
          title={empty.title}
          action={direction === 'arrival' && mayBook ? action : undefined}
        >
          {empty.text}
        </EmptyState>
      ) : (
        <ul className="flex min-w-0 flex-col gap-3">
          {bookings.map((booking) => (
            <li key={booking.id} className="min-w-0">
              <DayEntry
                booking={booking}
                direction={direction}
                turnover={turnoverRoomIds.has(booking.roomId)}
                onCheckIn={onCheckIn}
                onCheckOut={onCheckOut}
                onMessage={onMessage}
                onBill={onBill}
                ready={readiness?.get(booking.roomId)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One guest, as the desk needs them.
 *
 * Built for a phone first: the name, then the room, then one quiet line of
 * context, each on its own line and each able to wrap — a guest name and a
 * room name are both somebody else's words and neither has a length we may
 * assume. Nothing is truncated away, because the name is the whole point.
 *
 * The dates are rendered in UTC on purpose. They are calendar dates, not
 * instants: handing them to the browser's own zone would print the day before
 * for anybody west of Greenwich.
 */
function DayEntry({
  booking,
  direction,
  turnover,
  onCheckIn,
  onCheckOut,
  onMessage,
  onBill,
  ready,
}: {
  booking: Booking;
  direction: Direction;
  turnover: boolean;
  onCheckIn?: (booking: Booking) => void;
  onCheckOut?: (booking: Booking) => void;
  onMessage?: (booking: Booking) => void;
  onBill?: (booking: Booking) => void;
  /** The room's housekeeping status, when known. */
  ready?: HousekeepingStatus;
}) {
  const checkedIn = booking.checkedInAt !== null;
  const checkedOut = booking.checkedOutAt !== null;
  // Only a guest who was checked in can be checked out; the API holds that.
  // A guest mid-stay is checked out from here only when leaving early, so
  // that button is a quiet link rather than the departures' main action.
  const offerCheckOut = direction === 'departure' && onCheckOut !== undefined && checkedIn;
  const offerEarlyCheckOut =
    direction === 'staying' && onCheckOut !== undefined && checkedIn && !checkedOut;
  const offerCheckIn = direction !== 'departure' && onCheckIn !== undefined;
  // A bill is for a guest who is staying or leaving, not one still to arrive.
  const offerBill = onBill !== undefined && (direction === 'departure' || checkedIn);

  return (
    <article
      className={`rounded-2xl border bg-porcelain px-4 py-3.5 transition-colors ${
        checkedOut
          ? 'border-sand-deep/50 bg-porcelain/70'
          : checkedIn && direction !== 'departure'
            ? 'border-lagoon/30'
            : 'border-sand-deep/70'
      }`}
    >
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h3 className="min-w-0 font-medium text-ink break-anywhere">{booking.guestName}</h3>
            {turnover && (
              <span className="inline-flex shrink-0 items-center rounded-full bg-apricot/40 px-2 py-0.5 text-[0.6875rem] font-semibold tracking-[0.06em] text-ink uppercase">
                Turnover
              </span>
            )}
          </div>

          <p className="mt-1 text-[0.9375rem] text-ink break-anywhere">
            <span className="text-ink-soft">Room </span>
            {booking.roomName}
          </p>

          {/* Whether the room is ready, for a guest still to arrive: the desk
          should not hand over a key to a room nobody has cleaned. */}
          {direction === 'arrival' && !checkedIn && ready && (
            <p className="mt-1.5" data-room-ready={ready}>
              <StatusDot tone={ready === 'CLEAN' ? 'ok' : ready === 'CLEANING' ? 'waiting' : 'stale'}>
                {ready === 'CLEAN'
                  ? 'Room ready'
                  : ready === 'CLEANING'
                    ? 'Room being cleaned'
                    : 'Room not cleaned yet'}
              </StatusDot>
            </p>
          )}

          {/* The rest of the stay, so an arrival is not a name without a length
          and a departure is not one without a history. */}
          <p className="mt-1.5 text-sm text-ink-soft">
            {direction === 'arrival'
              ? `${nightsLabel(booking.nights)} · leaves ${formatStayDate(booking.departure, { year: false })}`
              : direction === 'staying'
                ? `arrived ${formatStayDate(booking.arrival, { year: false })} · leaves ${formatStayDate(booking.departure, { year: false })}`
                : `arrived ${formatStayDate(booking.arrival, { year: false })} · ${nightsLabel(booking.nights)}`}
          </p>

          {/* Where it came from, and the channel's own number under it. Recorded
          by hand — a note of what staff were told, not a link to anything. */}
          <p className="mt-1.5 text-sm text-ink-soft break-anywhere">
            <span className="sr-only">Booked through </span>
            {sourceLabel(booking.source)}
            {booking.channelReference && (
              <>
                {' · '}
                <span className="sr-only">Confirmation number </span>
                {booking.channelReference}
              </>
            )}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
          {checkedOut && (
            <CheckedOutBadge
              at={booking.checkedOutAt!}
              guestName={booking.guestName}
              onOpen={onCheckOut ? () => onCheckOut(booking) : undefined}
            />
          )}

          {offerCheckOut && !checkedOut && (
            <div className="shrink-0">
              <button
                type="button"
                onClick={() => onCheckOut!(booking)}
                aria-label={`Check out ${booking.guestName}`}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-lagoon px-4 text-sm font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring sm:w-auto"
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 4h2.5A1.5 1.5 0 0116 5.5v9a1.5 1.5 0 01-1.5 1.5H12M8 6.5L4.5 10 8 13.5M4.5 10H12" />
                </svg>
                Check out
              </button>
            </div>
          )}

          {/* A departure the desk never checked in: there is nothing to check
              out, and saying so beats a button that would only be refused. */}
          {direction === 'departure' && !checkedIn && (
            <span className="text-xs text-ink-soft">Not checked in</span>
          )}

          {direction !== 'departure' && checkedIn && !checkedOut && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
              <CheckedInBadge at={booking.checkedInAt!} />
              {onCheckIn && (
                <button
                  type="button"
                  onClick={() => onCheckIn(booking)}
                  className="rounded text-sm font-medium text-lagoon underline decoration-lagoon/40 underline-offset-2 hover:decoration-lagoon focus-ring"
                >
                  View details
                </button>
              )}
              {offerEarlyCheckOut && (
                <button
                  type="button"
                  onClick={() => onCheckOut!(booking)}
                  aria-label={`Check out ${booking.guestName} early`}
                  className="rounded text-sm font-medium text-ink-soft underline decoration-ink-soft/40 underline-offset-2 hover:text-ink focus-ring"
                >
                  Leaving early? Check out
                </button>
              )}
            </div>
          )}

          {/* A guest mid-stay nobody checked in, on a day it cannot be done
              from here (tomorrow's view). */}
          {direction === 'staying' && !checkedIn && !onCheckIn && (
            <span className="text-xs text-ink-soft">Not checked in</span>
          )}

          {offerCheckIn && !checkedIn && (
            <div className="shrink-0">
              <button
                type="button"
                onClick={() => onCheckIn(booking)}
                aria-label={`Check in ${booking.guestName}`}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-lagoon px-4 text-sm font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring sm:w-auto"
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 4H5.5A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8M12 6.5L15.5 10 12 13.5M15.5 10H8" />
                </svg>
                Check in
              </button>
            </div>
          )}

          <div className="flex flex-wrap gap-2 sm:justify-end">
            {offerBill && (
              <button
                type="button"
                onClick={() => onBill(booking)}
                aria-label={`Bill for ${booking.guestName}`}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-sand-deep bg-porcelain px-3.5 text-sm font-semibold text-ink transition-colors hover:bg-sand-soft focus-ring"
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M5 2.8h10v14.4l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3z" />
                  <path d="M7.5 7h5M7.5 10h5M7.5 13h3" />
                </svg>
                Bill
              </button>
            )}
            {onMessage && <MessageButton booking={booking} onMessage={onMessage} />}
          </div>
        </div>
      </div>
    </article>
  );
}

/**
 * Opens the WhatsApp sheet for a guest. A tick says a message has already
 * gone from SeranDesk, so the next person on shift does not send it twice.
 */
function MessageButton({
  booking,
  onMessage,
}: {
  booking: Booking;
  onMessage: (booking: Booking) => void;
}) {
  const sent = booking.messagesSent.length > 0;
  return (
    <button
      type="button"
      onClick={() => onMessage(booking)}
      aria-label={`WhatsApp ${booking.guestName}${sent ? ', messaged before' : ''}`}
      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#1f8f4e]/30 bg-porcelain px-3.5 text-sm font-semibold text-[#1f8f4e] transition-colors hover:bg-[#1f8f4e]/8 focus-ring"
    >
      <WhatsAppIcon className="size-4" />
      WhatsApp
      {sent && (
        <span aria-hidden="true" className="text-xs">
          ✓
        </span>
      )}
    </button>
  );
}

/**
 * A guest who has left, with the time. A button when the check-out can be
 * opened from here - to see what was owed, or to undo it.
 */
function CheckedOutBadge({
  at,
  guestName,
  onOpen,
}: {
  at: string;
  guestName: string;
  onOpen?: () => void;
}) {
  const content = (
    <>
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="size-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3.5 8.5l3 3 6-6.5" />
      </svg>
      Checked out {formatCheckedIn(at)}
    </>
  );
  const style =
    'inline-flex items-center gap-1.5 rounded-full bg-ink/8 px-2.5 py-1 text-xs font-semibold text-ink-soft';

  return onOpen ? (
    <button
      type="button"
      onClick={onOpen}
      className={`${style} min-h-8 transition-colors hover:bg-ink/12 focus-ring`}
    >
      {content}
      <span className="sr-only">, open {guestName}&rsquo;s check-out</span>
    </button>
  ) : (
    <span className={style}>{content}</span>
  );
}

/** A guest who has arrived, with the time they were checked in. */
function CheckedInBadge({ at }: { at: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-lagoon/10 px-2.5 py-1 text-xs font-semibold text-lagoon">
      <svg
        viewBox="0 0 16 16"
        aria-hidden="true"
        className="size-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M3.5 8.5l3 3 6-6.5" />
      </svg>
      Checked in {formatCheckedIn(at)}
    </span>
  );
}

/* ------------------------------------------------------------------ *
 * Working out the day
 * ------------------------------------------------------------------ */

/** A room that empties and fills on the same day, with both guests. */
type Turnover = {
  roomId: string;
  roomName: string;
  departing: Booking;
  arriving: Booking;
};

/**
 * The rooms with a guest out and a guest in on the one day.
 *
 * This is the thing the desk has to plan around: the room has to be cleaned
 * between two named people, so both names are carried rather than a count.
 * Derived here rather than asked of the API, because both lists are already
 * on the screen and the answer is just the overlap between them.
 *
 * At most one stay can arrive in a room on a given day, and at most one can
 * leave it, because no room is let twice for one night — so a match is a
 * pair and never a crowd.
 */
function turnoversOf(arrivals: Booking[], departures: Booking[]): Turnover[] {
  const result: Turnover[] = [];

  for (const departing of departures) {
    const arriving = arrivals.find((booking) => booking.roomId === departing.roomId);
    if (!arriving) continue;

    result.push({
      roomId: departing.roomId,
      roomName: departing.roomName,
      departing,
      arriving,
    });
  }

  return result;
}

/**
 * Which of the two days this date is, measured against the property's today.
 *
 * `null` for anything else, which is what a desk left open across midnight
 * briefly reads as: the date itself is then named instead of a word that
 * would be wrong.
 */
function relativeDay(date: string, today: string): DayChoice | null {
  if (date === today) return 'today';
  if (date === nextDay(today)) return 'tomorrow';

  return null;
}

function countLabel(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function nightsLabel(nights: number): string {
  return `${nights} ${nights === 1 ? 'night' : 'nights'}`;
}

/* ------------------------------------------------------------------ *
 * A workspace without rooms
 * ------------------------------------------------------------------ */

type TeamState =
  | { kind: 'loading' }
  | { kind: 'ready'; members: TeamMember[]; invitations: PendingInvitation[] }
  | { kind: 'failed'; message: string; retryable: boolean };

/**
 * The overview of a workspace that has no arrivals.
 *
 * A restaurant has tables and covers, not rooms, so there is no day at the
 * desk to show it yet. It answers one question per role instead: for an
 * Owner, is the desk staffed and where do I invite somebody; for Reception,
 * what is this workspace. Everything on it is read from the API — there are
 * no placeholder figures.
 */
function BusinessOverview() {
  const { businessId, role } = useWorkspace();
  const mayManageTeam = canManageTeam(role);

  const [properties, setProperties] = useState<Property[] | null>(null);
  const [team, setTeam] = useState<TeamState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const result = await api.properties(businessId);
      if (!cancelled) setProperties(result.ok ? result.data.properties : []);
    })();

    return () => {
      cancelled = true;
    };
  }, [businessId]);

  /**
   * Reads the team.
   *
   * A refusal and a failure are kept apart. Only an Owner may read the team,
   * so a 403 means the panel simply does not belong on this screen; anything
   * else is a failure that must say so, because a team that could not be read
   * is not a team of nobody.
   */
  const loadTeam = useCallback(async (): Promise<TeamState> => {
    const result = await api.team(businessId);

    if (result.ok) {
      return {
        kind: 'ready',
        members: result.data.members,
        invitations: result.data.pendingInvitations,
      };
    }

    const failure = result as ApiFailure;

    return {
      kind: 'failed',
      message: friendly(failure, 'team'),
      retryable: kindOf(failure) !== 'denied',
    };
  }, [businessId]);

  useEffect(() => {
    if (!mayManageTeam) return;

    let cancelled = false;

    void (async () => {
      const next = await loadTeam();
      if (!cancelled) setTeam(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [loadTeam, mayManageTeam]);

  const teamHref = `/app/${businessId}/team`;

  return (
    <>
      {/* One heading, and nothing under it. The business and its type are
          named in the top bar, so repeating them here would say the same
          thing twice on one screen. */}
      <PageHeader title="Overview" />

      {mayManageTeam && (
        <section aria-labelledby="team-summary" className="max-w-2xl">
          <div id="team-summary" className="sr-only">
            Team
          </div>

          {team.kind === 'loading' && (
            <div className="rounded-2xl border border-sand-deep/70 bg-porcelain">
              <Spinner label="Reading your team…" />
            </div>
          )}

          {team.kind === 'failed' && (
            <LoadFailure
              title="Couldn’t load team"
              onRetry={
                team.retryable
                  ? () => {
                      setRetrying(true);
                      void loadTeam()
                        .then(setTeam)
                        .finally(() => setRetrying(false));
                    }
                  : undefined
              }
              retrying={retrying}
              extra={<TextLink href={teamHref}>Open Team</TextLink>}
            >
              {team.message}
            </LoadFailure>
          )}

          {team.kind === 'ready' && (
            <TeamSummary
              members={team.members}
              invitations={team.invitations}
              teamHref={teamHref}
            />
          )}
        </section>
      )}

      {properties && properties.length > 0 && (
        <section className="max-w-2xl rounded-2xl border border-sand-deep/70 bg-porcelain px-5 py-5">
          <SectionTitle>{properties.length === 1 ? 'Property' : 'Properties'}</SectionTitle>
          <ul className="mt-3 flex flex-col divide-y divide-sand-deep">
            {properties.map((property) => (
              <li
                key={property.id}
                className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 py-2.5 first:pt-0 last:pb-0"
              >
                <span className="font-medium text-ink break-anywhere">{property.name}</span>
                {[property.locality, property.country].filter(Boolean).length > 0 && (
                  <span className="text-sm text-ink-soft">
                    {[property.locality, property.country].filter(Boolean).join(', ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * The Owner's one operational summary.
 *
 * An owner working alone is told so plainly and given the single action that
 * changes it. Once anybody else is on the team, the same strip carries the
 * real totals instead — both read from the API, never defaulted.
 */
function TeamSummary({
  members,
  invitations,
  teamHref,
}: {
  members: TeamMember[];
  invitations: PendingInvitation[];
  teamHref: string;
}) {
  const alone = members.length === 1 && invitations.length === 0;

  if (alone) {
    // The action sits beside its own sentence rather than at the far edge of
    // a wide card, so the thing to do and the reason for it are read in one
    // movement of the eye.
    return (
      <div className="rounded-2xl border border-sand-deep/70 bg-porcelain px-5 py-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-5">
          <div className="min-w-0">
            <p className="font-medium text-ink">Invite your first receptionist</p>
            <p className="mt-1 text-sm leading-relaxed text-ink-soft">
              They get an email with a link that works once.
            </p>
          </div>
          <div className="shrink-0">
            <ButtonLink href={`${teamHref}?invite=1`}>Invite member</ButtonLink>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-sand-deep/70 bg-porcelain px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <dl className="flex flex-wrap items-baseline gap-x-10 gap-y-3">
        <Figure
          term={members.length === 1 ? 'Team member' : 'Team members'}
          value={members.length}
        />
        <Figure
          term={invitations.length === 1 ? 'Invitation waiting' : 'Invitations waiting'}
          value={invitations.length}
        />
      </dl>
      <div className="shrink-0">
        <TextLink href={teamHref}>Manage team</TextLink>
      </div>
    </div>
  );
}

/** One counted figure: the label first, the number under it. */
function Figure({ term, value }: { term: string; value: number }) {
  return (
    <div>
      <dt className="text-xs text-ink-soft">{term}</dt>
      <dd className="mt-0.5 text-[1.375rem] leading-none font-semibold text-ink tabular-nums">
        {value}
      </dd>
    </div>
  );
}
