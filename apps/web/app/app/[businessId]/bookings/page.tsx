'use client';

import { useSearchParams } from 'next/navigation';
import { CheckInSheet } from '../check-in-sheet';
import { CheckOutSheet } from '../check-out-sheet';
import { WhatsAppSheet } from '../whatsapp-sheet';
import { BillSheet } from '../bill-sheet';
import { EditStaySheet } from '../edit-stay-sheet';
import { stayChanges } from '@/lib/calendar';
import { priceText, quoteSummary, repricedText } from '@/lib/prices';
import { WhatsAppIcon } from '../../../components/sheet';
import { errorsFrom } from '@/lib/check-in';
import { formatPhone, normalizePhone, PHONE_HINT } from '@/lib/whatsapp';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActionMenu,
  Button,
  ButtonLink,
  Card,
  EmptyState,
  Field,
  LoadFailure,
  Notice,
  PageHeader,
  SectionTitle,
  SelectField,
  SmallButton,
  Spinner,
  type MenuAction,
} from '../../../components/ui';
import { canManageBookings, hasRooms, useWorkspace } from '../../../components/workspace';
import {
  api,
  type AvailableRoom,
  type StayQuote,
  type Booking,
  type BookingSource,
  type MessageKind,
} from '@/lib/api';
import {
  arrivalProblem,
  BOOKING_SOURCES,
  channelReferenceProblem,
  departureProblem,
  formatStayDate,
  friendly,
  guestNameProblem,
  isChannelSource,
  kindOf,
  MAX_CHANNEL_REFERENCE,
  MAX_GUEST_NAME,
  newRequestKey,
  nextDay,
  nightsBetween,
  sourceLabel,
  type ApiFailure,
} from '@/lib/messages';

/**
 * The bookings of this villa: what is coming, and how a new one is taken.
 *
 * The flow is four steps in one panel, in the order the desk works in. Pick
 * the arrival and departure. See the rooms free for the whole of that stay.
 * Choose one, name the guest, confirm. Nothing is asked for before it can be
 * answered: there is no room to choose until the dates are known, and no
 * guest name to type until there is a room to put them in.
 *
 * Three answers are kept strictly apart throughout, because they ask
 * different things of whoever is reading:
 *
 *   - a request that failed, which says so and offers another go;
 *   - a successful answer of no rooms, which is not a failure and leaves the
 *     dates on the screen so they can be changed;
 *   - a room that was free a moment ago and has just gone, which keeps the
 *     guest name and the dates and shows what is left.
 *
 * Nothing on this screen is authorization. Owner and Reception may both take
 * a booking, and the API enforces that - and the ownership of every room -
 * on each request, whatever address is typed.
 */

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; today: string; bookings: Booking[] }
  | { kind: 'failed'; message: string; retryable: boolean };

/**
 * What is known about the rooms free for the dates in the form.
 *
 * `ready` with an empty list is a real answer and is shown as one. `failed`
 * is the request not arriving, which is a different sentence and a different
 * action.
 */
type Availability =
  | { kind: 'idle' }
  | { kind: 'searching' }
  | {
      kind: 'ready';
      arrival: string;
      departure: string;
      rooms: (AvailableRoom & { price: StayQuote | null })[];
    }
  | { kind: 'failed'; message: string };

/** What the confirmation is doing. */
type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  /** The connection dropped mid-save; the same submission can be re-sent. */
  | { kind: 'unconfirmed'; message: string };

function BookingsScreen() {
  const { businessId, business, role } = useWorkspace();
  const mayBook = canManageBookings(role);
  const villa = hasRooms(business.type);
  const params = useSearchParams();

  /**
   * The front desk sends somebody here with the panel already open, so "New
   * booking" on the overview is one action from there rather than two.
   *
   * It cannot simply open on mount: the dates it fills in come from the API's
   * own today, which is not known until the first read comes back. So it
   * waits for that, and opens once — a later refresh, or a booking saved and
   * the panel closed, must not reopen it behind the person's back.
   */
  const openOnLoad = params.get('new') === '1';
  const openedOnLoad = useRef(false);

  /**
   * The calendar sends an empty night here: the dates and the room it was
   * pressed on. Only used to fill the form - the API still checks the room
   * is free, and a date that is not one is simply ignored.
   */
  const prefillArrival = params.get('arrival');
  const prefillDeparture = params.get('departure');
  const prefillRoom = params.get('room');

  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [retrying, setRetrying] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [arrival, setArrival] = useState('');
  const [departure, setDeparture] = useState('');
  const [guestName, setGuestName] = useState('');
  const [roomId, setRoomId] = useState('');
  /**
   * Where this booking came from. Direct by default, because that is what a
   * stay taken at the desk or over the telephone is, and most of them are.
   */
  const [source, setSource] = useState<BookingSource>('DIRECT');
  const [channelReference, setChannelReference] = useState('');
  /** The guest's WhatsApp number, as typed. Optional. */
  const [guestPhone, setGuestPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | undefined>(undefined);

  const [arrivalError, setArrivalError] = useState<string | undefined>(undefined);
  const [departureError, setDepartureError] = useState<string | undefined>(undefined);
  const [guestError, setGuestError] = useState<string | undefined>(undefined);
  const [referenceError, setReferenceError] = useState<string | undefined>(undefined);

  const [availability, setAvailability] = useState<Availability>({
    kind: 'idle',
  });
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [refused, setRefused] = useState<{
    title: string;
    text: string;
  } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  /** The booking just made, when it has a number to send its confirmation to. */
  const [justBooked, setJustBooked] = useState<Booking | null>(null);

  /**
   * A stay the Owner has just recorded after it ended, while it still needs
   * its check-in and its check-out. Ended stays are not on the upcoming list,
   * so the steps are offered here, beside the message that confirms it.
   */
  const [pastStay, setPastStay] = useState<Booking | null>(null);
  const [pastStep, setPastStep] = useState<'check-in' | 'check-out' | null>(null);
  const closePastStep = useCallback(() => setPastStep(null), []);

  /** The guest whose WhatsApp sheet is open, if any. */
  const [messaging, setMessaging] = useState<{ booking: Booking; kind?: MessageKind } | null>(null);
  const closeMessaging = useCallback(() => setMessaging(null), []);
  const openMessaging = useCallback(
    (booking: Booking, kind?: MessageKind) => setMessaging({ booking, kind }),
    [],
  );

  /** The guest whose bill is open, if any. */
  const [billing, setBilling] = useState<Booking | null>(null);
  const closeBilling = useCallback(() => setBilling(null), []);

  /** A stay changed elsewhere on the screen, folded into the list. */
  const applyBooking = useCallback((next: Booking) => {
    setState((current) =>
      current.kind === 'ready'
        ? {
            ...current,
            bookings: current.bookings.map((entry) => (entry.id === next.id ? next : entry)),
          }
        : current,
    );
    setJustBooked((current) => (current?.id === next.id ? next : current));
    setPastStay((current) => (current?.id === next.id ? next : current));
  }, []);

  const arrivalInput = useRef<HTMLInputElement>(null);

  /** The latest room search, for the load effect to call without depending on it. */
  const searchRef = useRef<((options: Parameters<typeof findRooms>[0]) => Promise<void>) | null>(
    null,
  );
  useEffect(() => {
    searchRef.current = findRooms;
  });
  const guestInput = useRef<HTMLInputElement>(null);
  const roomsHeading = useRef<HTMLLegendElement>(null);

  /**
   * This submission's own id.
   *
   * Minted when the dates and the room are confirmed, and deliberately kept
   * across a retry: the API answers a repeat of the same key with the booking
   * the first attempt made, so a lost response cannot become two bookings.
   * It is cleared once the submission has an answer - saved, refused, or
   * abandoned - because the next confirmation is a different submission.
   */
  const requestKey = useRef<string | null>(null);

  const load = useCallback(async (): Promise<LoadState> => {
    const result = await api.bookings(businessId);

    if (result.ok) {
      return {
        kind: 'ready',
        today: result.data.today,
        bookings: result.data.bookings,
      };
    }

    const failure = result as ApiFailure;

    return {
      kind: 'failed',
      message: friendly(failure, 'bookings'),
      retryable: kindOf(failure) !== 'denied',
    };
  }, [businessId]);

  useEffect(() => {
    if (!villa) return;

    // The state is set after the await, and skipped once this screen is gone,
    // so a slow response cannot write over a page that has moved on.
    let cancelled = false;

    void (async () => {
      const next = await load();
      if (cancelled) return;

      setState(next);

      // Opened here rather than on mount, because the dates it fills in come
      // from the API's own today and that is not known until this read comes
      // back. Once only: a later refresh, or a booking saved and the panel
      // closed, must not reopen it behind the person's back.
      if (openOnLoad && mayBook && !openedOnLoad.current && next.kind === 'ready') {
        openedOnLoad.current = true;

        const dates = prefilledStay(prefillArrival, prefillDeparture, next.today);
        if (!dates) {
          setArrival(next.today);
          setDeparture(nextDay(next.today));
          setFormOpen(true);
          return;
        }

        setArrival(dates.arrival);
        setDeparture(dates.departure);
        setFormOpen(true);

        // The rooms are looked up at once, so the room pressed on the
        // calendar is already chosen when the panel opens.
        const room = await roomNamed(businessId, prefillRoom);
        if (cancelled) return;
        await searchRef.current?.({ dates, preferRoom: room ?? undefined });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [load, villa, openOnLoad, mayBook, businessId, prefillArrival, prefillDeparture, prefillRoom]);

  useEffect(() => {
    if (formOpen) arrivalInput.current?.focus();
  }, [formOpen]);

  /** Today on the property's own calendar, as the API measures it. */
  const today = state.kind === 'ready' ? state.today : '';

  function retry() {
    setRetrying(true);
    void load()
      .then(setState)
      .finally(() => setRetrying(false));
  }

  /** Puts the panel back to a blank new booking. */
  function resetForm() {
    setArrival('');
    setDeparture('');
    setGuestName('');
    setRoomId('');
    setSource('DIRECT');
    setChannelReference('');
    setGuestPhone('');
    setPhoneError(undefined);
    setArrivalError(undefined);
    setDepartureError(undefined);
    setGuestError(undefined);
    setReferenceError(undefined);
    setAvailability({ kind: 'idle' });
    setSave({ kind: 'idle' });
    setRefused(null);
    requestKey.current = null;
  }

  /**
   * Opens the panel with the dates filled in for tonight.
   *
   * The dates come from the API's idea of today, not the browser's: a laptop
   * whose clock or time zone is wrong must not start the villa's booking a
   * day out.
   */
  function openForm() {
    resetForm();
    if (today) {
      setArrival(today);
      setDeparture(nextDay(today));
    }
    setSaved(null);
    setFormOpen(true);
  }

  /**
   * A date changed, so the room list no longer describes what is on screen.
   *
   * The rooms and the chosen room go; the guest name stays, because it is
   * still the same guest and retyping it is the sort of thing that makes
   * people keep a paper diary instead.
   */
  function datesChanged() {
    setAvailability({ kind: 'idle' });
    setRoomId('');
    setRefused(null);
    setSave({ kind: 'idle' });
    requestKey.current = null;
  }

  /**
   * Asks which rooms are free for the whole stay.
   *
   * The dates are validated here first, so an impossible stay is answered
   * without a request; the API applies the same rule and is the authority.
   */
  async function findRooms(
    options: {
      silent?: boolean;
      /** Dates to search instead of the ones in the form, set in the same turn. */
      dates?: { arrival: string; departure: string };
      /** A room to choose for the person, if it is still free. */
      preferRoom?: { id: string; name: string };
    } = {},
  ) {
    const from = options.dates?.arrival ?? arrival;
    const to = options.dates?.departure ?? departure;
    const arrivalFault = arrivalProblem(from);
    // A stay already over is a past stay, which only the Owner records. The
    // API refuses it too; saying so here spares a search that leads nowhere.
    const departureFault =
      departureProblem(from, to) ??
      (role !== 'OWNER' && today && to <= today
        ? 'This stay has already ended. Only the Owner can record a past stay.'
        : undefined);

    setArrivalError(arrivalFault);
    setDepartureError(departureFault);

    if (arrivalFault || departureFault) {
      setAvailability({ kind: 'idle' });
      return;
    }

    setAvailability({ kind: 'searching' });

    const result = await api.availability(businessId, from, to);

    if (!result.ok) {
      setAvailability({
        kind: 'failed',
        message: friendly(result as ApiFailure, 'availability'),
      });
      return;
    }

    setAvailability({
      kind: 'ready',
      arrival: result.data.arrival,
      departure: result.data.departure,
      rooms: result.data.rooms,
    });

    // A room that is no longer offered cannot stay selected.
    setRoomId((current) => (result.data.rooms.some((room) => room.id === current) ? current : ''));

    // Picked on the calendar: chosen for them while it is still free, and the
    // name is the next thing to type. Gone since the calendar was read: they
    // are told, and the rooms that are left are what they see.
    const preferred = options.preferRoom;
    if (preferred) {
      if (result.data.rooms.some((room) => room.id === preferred.id)) {
        setRoomId(preferred.id);
        requestAnimationFrame(() => guestInput.current?.focus());
        return;
      }
      setRefused({
        title: `${preferred.name} is no longer free`,
        text: 'It was booked or blocked for some of those nights since the calendar was read. Pick another room below, or change the dates.',
      });
    }

    // Moves the keyboard to the rooms that just appeared - but not when this
    // ran by itself after a clash, where the person is reading a message
    // rather than waiting to be moved on.
    if (!options.silent) {
      requestAnimationFrame(() => roomsHeading.current?.focus());
    }
  }

  /**
   * Confirms the booking.
   *
   * The guest name and the dates are never cleared by a failure. A room that
   * has just gone, a rule the API rejected and a dropped connection all leave
   * what was typed exactly where it was, so the next thing to do is one
   * change rather than the whole form again.
   */
  async function confirm() {
    if (availability.kind !== 'ready') return;

    const guestFault = guestNameProblem(guestName);
    setGuestError(guestFault);

    if (guestFault) {
      guestInput.current?.focus();
      return;
    }

    const referenceFault = isChannelSource(source)
      ? channelReferenceProblem(channelReference)
      : undefined;
    setReferenceError(referenceFault);

    if (referenceFault) return;

    // Optional, but a number that cannot be one is stopped here: a booking
    // saved with the wrong number would message a stranger.
    const phone = guestPhone.trim() ? normalizePhone(guestPhone) : null;
    if (guestPhone.trim() && !phone) {
      setPhoneError(PHONE_HINT);
      document.getElementById('guestPhone')?.focus();
      return;
    }
    setPhoneError(undefined);

    if (!roomId) {
      setRefused({
        title: 'Choose a room',
        text: 'Pick one of the rooms below for this stay.',
      });
      return;
    }

    // Kept across a retry, minted for a new submission. This is what makes
    // re-sending safe after a response that never arrived.
    requestKey.current ??= newRequestKey();

    setRefused(null);
    setSave({ kind: 'saving' });

    const result = await api.createBooking(businessId, {
      roomId,
      guestName: guestName.trim(),
      arrival: availability.arrival,
      departure: availability.departure,
      source,
      // A direct booking has no channel to confirm it, and the API refuses a
      // reference on one — so nothing is sent for it even if a reference was
      // typed before the source was changed back.
      channelReference: isChannelSource(source) ? channelReference.trim() || null : null,
      guestPhone: phone,
      requestKey: requestKey.current,
    });

    if (result.ok) {
      const { booking, duplicate } = result.data;

      setSave({ kind: 'idle' });
      requestKey.current = null;
      setFormOpen(false);
      resetForm();
      const via = isChannelSource(booking.source)
        ? ` Recorded as a ${sourceLabel(booking.source)} booking.`
        : '';
      // A direct stay's bill starts with its room charge from the prices.
      const quoted = availability.rooms.find((room) => room.id === booking.roomId)?.price;
      const charge =
        !duplicate && !isChannelSource(booking.source) && quoted && quoted.total !== null
          ? ` Room charge ${priceText(quoted.total, quoted.currency)} is on the bill.`
          : '';

      const past = Boolean(today) && booking.departure <= today && booking.checkedInAt === null;
      setPastStay(past ? booking : null);
      setPastStep(null);
      setJustBooked(booking.guestPhone && !past ? booking : null);
      setSaved(
        duplicate
          ? `${booking.guestName} was already booked into ${booking.roomName} from ` +
              `${formatStayDate(booking.arrival)}. It is on the list below.${via}`
          : `${booking.guestName} is booked into ${booking.roomName} from ` +
              `${formatStayDate(booking.arrival)} to ${formatStayDate(booking.departure)}.${via}${charge}` +
              (past
                ? ' This stay has already ended: check the guest in, then settle the bill and check them out, to finish recording it.'
                : ''),
      );

      const next = await load();
      // A read that fails after a write that worked must not wipe the screen
      // out from under the person: the booking was still saved.
      if (next.kind === 'ready') setState(next);
      return;
    }

    const failure = result as ApiFailure;

    // Somebody else took the room while this was being filled in. The dates
    // and the guest are still good, so only the room list is refreshed - and
    // this submission is over, so its key goes.
    if (failure.status === 409) {
      setSave({ kind: 'idle' });
      requestKey.current = null;
      setRefused({
        title: 'That room is no longer free',
        text:
          `${friendly(failure, 'new-booking')} The rooms below have been refreshed — ` +
          'choose another, or change the dates.',
      });
      await findRooms({ silent: true });
      return;
    }

    // The number, refused by the API's own rule: shown beside the field,
    // with everything else as typed.
    const phoneFault = failure.status === 400 ? errorsFrom(failure.detail)?.guestPhone : undefined;
    if (phoneFault) {
      setSave({ kind: 'idle' });
      requestKey.current = null;
      setPhoneError(phoneFault);
      document.getElementById('guestPhone')?.focus();
      return;
    }

    // A rule the API rejected that we did not catch first, or a room that is
    // no longer there at all.
    if (failure.status === 400 || failure.status === 404) {
      setSave({ kind: 'idle' });
      requestKey.current = null;
      setRefused({
        title: 'That booking was not saved',
        text: `${friendly(failure, 'new-booking')} The rooms below have been refreshed.`,
      });
      await findRooms({ silent: true });
      return;
    }

    if (failure.status !== 0) {
      setSave({ kind: 'idle' });
      requestKey.current = null;
      setRefused({
        title: 'That booking was not saved',
        text: friendly(failure, 'new-booking'),
      });
      return;
    }

    // The connection dropped. The booking may well have been written, so the
    // key is kept: pressing "Try again" sends the same submission, and the
    // API answers with the original booking rather than making a second.
    setSave({
      kind: 'unconfirmed',
      message:
        'The connection dropped and we could not confirm the booking. ' +
        'Try again — if it was saved, you will get that same booking back, not a second one.',
    });
  }

  // A restaurant workspace keeps to its own features. Not a failure and not
  // an empty list of bookings, so it is said plainly and once.
  if (!villa) {
    return (
      <>
        <PageHeader title="Bookings" />
        <Notice tone="calm" title="This workspace does not have bookings">
          Room bookings belong to a villa. This workspace is a restaurant.
        </Notice>
        <div>
          <ButtonLink href={`/app/${businessId}`} variant="secondary">
            Back to the overview
          </ButtonLink>
        </div>
      </>
    );
  }

  if (state.kind === 'loading') {
    return <Spinner label="Loading your bookings…" />;
  }

  // Nothing is known about the bookings, so there is no count beside the
  // title and no form: a figure here would be one we invented, and a form
  // would offer a save against a calendar we could not read.
  if (state.kind === 'failed') {
    return (
      <>
        <PageHeader title="Bookings" />
        <LoadFailure
          title="Couldn’t load bookings"
          onRetry={state.retryable ? retry : undefined}
          retrying={retrying}
          retryLabel="Retry"
        >
          {state.message}
        </LoadFailure>
      </>
    );
  }

  const { bookings } = state;
  const saving = save.kind === 'saving';
  const searching = availability.kind === 'searching';

  return (
    <>
      <PageHeader
        title="Bookings"
        meta={bookings.length === 0 ? undefined : countLabel(bookings.length)}
        hint="Arrivals still to come, and guests in the villa now."
        action={
          mayBook && !formOpen ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <ButtonLink href={`/app/${businessId}/bookings/cancelled`} variant="secondary">
                Cancelled stays
              </ButtonLink>
              <Button onClick={openForm}>New booking</Button>
            </div>
          ) : mayBook ? (
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                resetForm();
              }}
            >
              Cancel
            </Button>
          ) : undefined
        }
      />

      {formOpen && mayBook && (
        <Card className="max-w-3xl">
          <SectionTitle hint="A stay runs from the arrival night to the morning of the departure, so a guest leaving on the 3rd frees the room that day.">
            New booking
          </SectionTitle>

          {/* Step one: the dates. They stay on the screen through every
              answer below, because changing them is the usual way out of a
              villa with nothing free. */}
          <form
            className="mt-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (searching || saving) return;
              void findRooms();
            }}
            noValidate
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <Field
                  ref={arrivalInput}
                  type="date"
                  label="Arrival"
                  name="arrival"
                  value={arrival}
                  error={arrivalError}
                  onChange={(event) => {
                    const value = event.target.value;
                    setArrival(value);
                    setArrivalError(undefined);
                    // A departure that is no longer after the arrival is
                    // moved rather than left to be rejected.
                    if (value && departure && departure <= value) {
                      setDeparture(nextDay(value));
                      setDepartureError(undefined);
                    }
                    datesChanged();
                  }}
                />
              </div>
              <div className="min-w-0 flex-1">
                <Field
                  type="date"
                  label="Departure"
                  name="departure"
                  // The same rule the API enforces: at least one night.
                  min={arrival ? nextDay(arrival) : undefined}
                  value={departure}
                  error={departureError}
                  hint={
                    arrival && departure && departure > arrival
                      ? nightsLabel(nightsBetween(arrival, departure))
                      : 'The morning the guest leaves.'
                  }
                  onChange={(event) => {
                    setDeparture(event.target.value);
                    setDepartureError(undefined);
                    datesChanged();
                  }}
                />
              </div>
              <div className="shrink-0 sm:mt-7">
                <Button type="submit" pending={searching} pendingLabel="Checking…">
                  {availability.kind === 'idle' ? 'Find rooms' : 'Check again'}
                </Button>
              </div>
            </div>
          </form>

          {/* The request itself failed: nothing is known about the rooms, so
              nothing is offered. Distinct from a villa that is simply full. */}
          {availability.kind === 'failed' && (
            <div className="mt-5">
              <LoadFailure
                title="Couldn’t check availability"
                onRetry={() => void findRooms()}
                retryLabel="Try again"
              >
                {availability.message} The dates you entered are still above.
              </LoadFailure>
            </div>
          )}

          {/* A successful answer of nothing free. The dates are still in the
              fields above, ready to be changed. */}
          {availability.kind === 'ready' && availability.rooms.length === 0 && (
            <div className="mt-5">
              <Notice tone="attention" title="No rooms are free for those dates">
                Every room is taken for at least one night between{' '}
                {formatStayDate(availability.arrival)} and {formatStayDate(availability.departure)}.
                Change the dates above and check again.
              </Notice>
            </div>
          )}

          {availability.kind === 'ready' && availability.rooms.length > 0 && (
            <div className="mt-6 flex flex-col gap-5">
              {/* Step two: the room. A radio group, because exactly one room
                  is being chosen and the choice must be visible at a glance
                  rather than hidden behind a closed list. */}
              <fieldset>
                <legend
                  ref={roomsHeading}
                  tabIndex={-1}
                  className="text-sm font-medium text-ink focus-ring"
                >
                  Free for the whole stay
                  <span className="ml-2 font-normal text-ink-soft">
                    {formatStayDate(availability.arrival, { year: false })} –{' '}
                    {formatStayDate(availability.departure, { year: false })}
                  </span>
                </legend>

                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {availability.rooms.map((room) => {
                    // Room prices price a direct stay; a channel prices its own.
                    const price =
                      room.price && !isChannelSource(source) ? quoteSummary(room.price) : null;
                    return (
                    <label
                      key={room.id}
                      className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-lagoon/40 ${
                        roomId === room.id
                          ? 'border-lagoon bg-lagoon/8'
                          : 'border-sand-deep bg-porcelain hover:bg-sand-soft'
                      }`}
                    >
                      <input
                        type="radio"
                        name="room"
                        value={room.id}
                        checked={roomId === room.id}
                        onChange={() => {
                          setRoomId(room.id);
                          setRefused(null);
                          // A different room is a different submission.
                          requestKey.current = null;
                          setSave({ kind: 'idle' });
                        }}
                        className="size-4 shrink-0 accent-lagoon"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[0.9375rem] font-medium text-ink break-anywhere">
                          {room.name}
                        </span>
                        {price && (
                          <span data-room-price="" className="mt-0.5 block text-xs leading-snug text-ink-soft">
                            <span
                              className={`font-semibold tabular-nums ${
                                room.price?.total === null ? '' : 'text-ink'
                              }`}
                            >
                              {price.total}
                            </span>
                            {' · '}
                            {price.detail}
                          </span>
                        )}
                      </span>
                    </label>
                    );
                  })}
                </div>
              </fieldset>

              {/* Step three: the guest and where they came from. */}
              <div className="flex flex-col gap-4 border-t border-sand-deep pt-5 sm:flex-row sm:items-start">
                <div className="min-w-0 flex-1">
                  <Field
                    ref={guestInput}
                    label="Guest name"
                    name="guestName"
                    autoComplete="off"
                    autoCapitalize="words"
                    maxLength={MAX_GUEST_NAME}
                    placeholder="Nimali Perera"
                    hint="The name the stay is under."
                    value={guestName}
                    error={guestError}
                    onChange={(event) => {
                      setGuestName(event.target.value);
                      if (guestError) setGuestError(undefined);
                      if (save.kind === 'unconfirmed') setSave({ kind: 'idle' });
                    }}
                  />
                </div>

                {/* Where the booking came from. Recorded by hand: choosing a
                    channel here does not reach that channel, and nothing is
                    imported from it. */}
                <div className="min-w-0 sm:w-48">
                  <SelectField
                    label="Booking source"
                    name="source"
                    options={BOOKING_SOURCES.map((entry) => ({ ...entry }))}
                    value={source}
                    hint={isChannelSource(source) ? 'Recorded by hand.' : 'Taken at the desk.'}
                    onChange={(event) => {
                      const next = event.target.value as BookingSource;
                      setSource(next);
                      // A direct booking has no channel reference, so what
                      // was typed goes rather than being held invisibly.
                      if (!isChannelSource(next)) {
                        setChannelReference('');
                        setReferenceError(undefined);
                      }
                      if (save.kind === 'unconfirmed') setSave({ kind: 'idle' });
                    }}
                  />
                </div>
              </div>

              {/* Only for a channel, and never required: the number is often
                  not to hand when the booking is being written down. */}
              {isChannelSource(source) && (
                <div className="min-w-0 sm:max-w-sm">
                  <Field
                    label="Channel confirmation number"
                    name="channelReference"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={MAX_CHANNEL_REFERENCE}
                    placeholder="HMABC12345"
                    hint={`Optional. The booking number ${sourceLabel(
                      source,
                    )} gave, if you have it.`}
                    value={channelReference}
                    error={referenceError}
                    onChange={(event) => {
                      setChannelReference(event.target.value);
                      if (referenceError) setReferenceError(undefined);
                      if (save.kind === 'unconfirmed') setSave({ kind: 'idle' });
                    }}
                  />
                </div>
              )}

              {/* Optional. Read the way the desk types it, and shown back in
                  international form before anything is saved. */}
              <div className="min-w-0 sm:max-w-sm">
                <Field
                  id="guestPhone"
                  label="Guest’s WhatsApp (optional)"
                  name="guestPhone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  maxLength={30}
                  placeholder="077 123 4567"
                  hint={phoneHint(guestPhone)}
                  value={guestPhone}
                  error={phoneError}
                  onChange={(event) => {
                    setGuestPhone(event.target.value);
                    if (phoneError) setPhoneError(undefined);
                    if (save.kind === 'unconfirmed') setSave({ kind: 'idle' });
                  }}
                />
              </div>

              <div className="flex border-t border-sand-deep pt-5">
                <Button
                  onClick={() => void confirm()}
                  pending={saving}
                  pendingLabel="Saving…"
                  disabled={searching}
                >
                  {save.kind === 'unconfirmed' ? 'Try again' : 'Confirm booking'}
                </Button>
              </div>
            </div>
          )}

          {/* The room went while this was being filled in, or the API refused
              it. Announced, and kept inside the panel beside the choice it is
              about. */}
          <div aria-live="polite" className="empty:hidden">
            {refused && (
              <div className="mt-5">
                <Notice tone="error" title={refused.title}>
                  {refused.text}
                </Notice>
              </div>
            )}
          </div>

          {save.kind === 'unconfirmed' && (
            <div className="mt-5">
              <Notice tone="attention" title="We could not confirm that booking">
                {save.message}
              </Notice>
            </div>
          )}
        </Card>
      )}

      {/* Announced, because on a phone the saved booking may be well below
          the fold. */}
      <div aria-live="polite" className="empty:hidden">
        {saved && (
          <Notice
            tone="calm"
            action={
              pastStay && pastStay.status === 'CONFIRMED' && pastStay.checkedOutAt === null ? (
                pastStay.checkedInAt === null ? (
                  <SmallButton onClick={() => setPastStep('check-in')}>Check in guest</SmallButton>
                ) : (
                  <SmallButton onClick={() => setPastStep('check-out')}>
                    Settle the bill and check out
                  </SmallButton>
                )
              ) : justBooked && justBooked.status === 'CONFIRMED' ? (
                <SmallButton onClick={() => setMessaging({ booking: justBooked })}>
                  <WhatsAppIcon className="size-4 text-[#1f8f4e]" />
                  Send confirmation on WhatsApp
                </SmallButton>
              ) : undefined
            }
          >
            {saved}
          </Notice>
        )}
      </div>

      {bookings.length > 0 && <StayStrip bookings={bookings} today={state.today} />}

      {bookings.length === 0 ? (
        <EmptyState
          title="No bookings yet"
          action={
            mayBook && !formOpen ? <Button onClick={openForm}>New booking</Button> : undefined
          }
        >
          {mayBook
            ? 'Arrivals you enter will appear here, soonest first.'
            : 'Bookings taken for this villa will appear here, soonest first.'}
        </EmptyState>
      ) : (
        <BookingList
          bookings={bookings}
          today={state.today}
          businessId={businessId}
          mayCancel={mayBook}
          onCancelled={async (message) => {
            setSaved(message);
            const next = await load();
            // The cancellation stands even if this read fails; the list is
            // only left as it was.
            if (next.kind === 'ready') setState(next);
          }}
          onCheckedIn={applyBooking}
          onChanged={async (message) => {
            setSaved(message);
            // The new dates may put the stay in another group: read again.
            const next = await load();
            if (next.kind === 'ready') setState(next);
          }}
          onMessage={openMessaging}
          onBill={setBilling}
        />
      )}

      {pastStay && pastStep === 'check-in' && (
        <CheckInSheet
          businessId={businessId}
          booking={pastStay}
          onClose={closePastStep}
          onSaved={applyBooking}
        />
      )}

      {pastStay && pastStep === 'check-out' && (
        <CheckOutSheet
          businessId={businessId}
          booking={pastStay}
          onClose={closePastStep}
          onChanged={(next) => {
            applyBooking(next);
            if (next.checkedOutAt !== null) {
              setSaved(`${next.guestName}'s stay in ${next.roomName} is recorded and checked out.`);
            }
          }}
          onOpenBill={(next) => {
            setPastStep(null);
            setBilling(next);
          }}
          onSendWhatsApp={(next, kind) => {
            setPastStep(null);
            setMessaging({ booking: next, kind });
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
          onUpdated={applyBooking}
        />
      )}
    </>
  );
}

/**
 * The query string is read inside, so the screen is behind a boundary.
 *
 * Only `?new=1` is read, and it only decides whether the panel starts open:
 * nothing about a booking comes from the address bar.
 */
export default function BookingsPage() {
  return (
    <Suspense fallback={<Spinner label="Loading your bookings…" />}>
      <BookingsScreen />
    </Suspense>
  );
}

/**
 * The upcoming stays, in the groups the desk thinks in.
 *
 * Who is here now, who walks in today, who is coming this week, and the rest.
 * Each stay is one card: a calendar tile for the arrival on the left - the
 * date is what the eye looks for first - then the guest, the room and the
 * stay, then where it came from.
 *
 * The dates are rendered in UTC on purpose. They are calendar dates, not
 * instants: handing them to the browser's own zone would print the day before
 * for anybody west of Greenwich.
 */
function BookingList({
  bookings,
  today,
  businessId,
  mayCancel,
  onCancelled,
  onCheckedIn,
  onChanged,
  onMessage,
  onBill,
}: {
  bookings: Booking[];
  today: string;
  businessId: string;
  mayCancel: boolean;
  onCancelled: (message: string) => Promise<void>;
  onCheckedIn: (booking: Booking) => void;
  onChanged: (message: string) => Promise<void>;
  onMessage: (booking: Booking, kind?: MessageKind) => void;
  onBill: (booking: Booking) => void;
}) {
  /** The stay whose check-in sheet is open, if any. */
  const [checkingIn, setCheckingIn] = useState<Booking | null>(null);
  const closeCheckIn = useCallback(() => setCheckingIn(null), []);

  /** The stay whose check-out sheet is open, if any. */
  const [checkingOut, setCheckingOut] = useState<Booking | null>(null);
  const closeCheckOut = useCallback(() => setCheckingOut(null), []);

  /** The stay whose dates or room are being changed, if any. */
  const [editing, setEditing] = useState<Booking | null>(null);
  const closeEditing = useCallback(() => setEditing(null), []);

  /** The stay whose cancellation is being confirmed, if any. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    bookingId: string;
    text: string;
  } | null>(null);

  /**
   * Cancels one stay.
   *
   * Nothing is taken off the list until the API says so: the card stays, with
   * its confirmation open, until the answer comes back. A repeat is safe -
   * the API answers a stay already cancelled with that same stay - so a
   * dropped connection only needs the button pressed again.
   */
  async function cancel(booking: Booking) {
    setBusy(true);
    setFailure(null);

    const result = await api.cancelBooking(businessId, booking.id);
    setBusy(false);

    if (result.ok) {
      setConfirming(null);
      await onCancelled(
        `${booking.guestName}'s stay in ${booking.roomName} from ` +
          `${formatStayDate(booking.arrival)} is cancelled. The room is free for those nights.`,
      );
      return;
    }

    setFailure({
      bookingId: booking.id,
      text: friendly(result as ApiFailure, 'cancel-booking'),
    });
  }

  const groups = groupStays(bookings, today);

  return (
    <div className="flex flex-col gap-8">
      {groups.map((group) => (
        <section
          key={group.key}
          aria-labelledby={`group-${group.key}`}
          className="flex flex-col gap-3"
        >
          <h2
            id={`group-${group.key}`}
            className="flex items-center gap-2.5 text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase"
          >
            <span aria-hidden="true" className={`size-1.5 rounded-full ${group.dot}`} />
            {group.title}
            <span className="font-normal tracking-normal normal-case text-ink-soft/80">
              {group.stays.length}
            </span>
            <span aria-hidden="true" className="h-px flex-1 bg-sand-deep" />
          </h2>

          <ul className="grid grid-cols-1 gap-3 2xl:grid-cols-2">
            {group.stays.map((booking) => {
              const checkedIn = booking.checkedInAt !== null;
              const checkedOut = booking.checkedOutAt !== null;
              // A first check-in is open from the arrival day until the
              // departure morning, on the villa's calendar.
              const mayCheckIn =
                !checkedIn && booking.arrival <= today && booking.departure > today;

              // A stay read from a channel is cancelled on that channel, and
              // a guest who has checked in is not cancelled at all; offering
              // either here would only be refused.
              const actions: MenuAction[] = [
                { label: 'WhatsApp guest', onSelect: () => onMessage(booking) },
                { label: 'Bill', onSelect: () => onBill(booking) },
                ...(checkedIn
                  ? [
                      {
                        label: checkedOut ? 'Check-out details' : 'Check out guest',
                        onSelect: () => setCheckingOut(booking),
                      },
                      {
                        label: 'Guest details',
                        onSelect: () => setCheckingIn(booking),
                      },
                    ]
                  : mayCheckIn
                    ? [
                        {
                          label: 'Check in guest',
                          onSelect: () => setCheckingIn(booking),
                        },
                      ]
                    : []),
                ...(mayCancel && stayChanges(booking, today) !== null
                  ? [
                      {
                        label: 'Change dates or room',
                        onSelect: () => setEditing(booking),
                      },
                    ]
                  : []),
                ...(mayCancel && !booking.imported && !checkedIn
                  ? [
                      {
                        label: 'Cancel booking',
                        tone: 'danger',
                        onSelect: () => {
                          setFailure(null);
                          setConfirming(booking.id);
                        },
                      } satisfies MenuAction,
                    ]
                  : []),
              ];
              const isConfirming = confirming === booking.id;

              return (
                <li
                  key={booking.id}
                  className="group flex min-w-0 flex-col gap-3 rounded-2xl border border-sand-deep/70 bg-porcelain p-4 transition-[border-color,box-shadow] duration-200 hover:border-lagoon/30 hover:shadow-[0_10px_30px_-12px_rgba(21,41,44,0.18)] sm:p-5"
                >
                  <div className="flex min-w-0 items-center gap-4">
                    <DateTile date={booking.arrival} highlight={group.key === 'arriving'} />

                    <div className="min-w-0 flex-1">
                      <p className="font-display text-lg leading-snug text-ink break-anywhere">
                        {booking.guestName}
                      </p>
                      <p className="mt-0.5 text-sm text-ink-soft break-anywhere">
                        <span className="font-medium text-ink">{booking.roomName}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="sr-only">, </span>
                        {formatStayDate(booking.arrival, {
                          year: false,
                        })}{' '}
                        → {formatStayDate(booking.departure, { year: false })}
                        <span aria-hidden="true"> · </span>
                        <span className="sr-only">, </span>
                        {nightsLabel(booking.nights)}
                      </p>
                      {/* Phone: the source sits under the stay. */}
                      <div className="mt-2 sm:hidden">
                        <SourceBadge booking={booking} />
                      </div>
                    </div>

                    <div className="hidden shrink-0 sm:block">
                      <SourceBadge booking={booking} />
                    </div>

                    {checkedOut && (
                      <button
                        type="button"
                        onClick={() => setCheckingOut(booking)}
                        className="hidden shrink-0 items-center gap-1.5 rounded-full bg-ink/8 px-2.5 py-1 text-xs font-semibold text-ink-soft transition-colors hover:bg-ink/12 focus-ring md:inline-flex"
                      >
                        Checked out
                        <span className="sr-only">, open {booking.guestName}&rsquo;s check-out</span>
                      </button>
                    )}

                    {checkedIn && !checkedOut && (
                      <button
                        type="button"
                        onClick={() => setCheckingIn(booking)}
                        className="hidden shrink-0 items-center gap-1.5 rounded-full bg-lagoon/10 px-2.5 py-1 text-xs font-semibold text-lagoon transition-colors hover:bg-lagoon/15 focus-ring md:inline-flex"
                      >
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
                        Checked in
                        <span className="sr-only">, view {booking.guestName}&rsquo;s details</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onMessage(booking)}
                      aria-label={`WhatsApp ${booking.guestName}${booking.messagesSent.length ? ', messaged before' : ''}`}
                      title={booking.messagesSent.length ? 'Messaged before' : 'WhatsApp'}
                      className="relative hidden size-10 shrink-0 items-center justify-center rounded-lg border border-[#1f8f4e]/30 bg-porcelain text-[#1f8f4e] transition-colors hover:bg-[#1f8f4e]/8 focus-ring md:inline-flex"
                    >
                      <WhatsAppIcon className="size-[1.125rem]" />
                      {booking.messagesSent.length > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1 -right-1 inline-flex size-4 items-center justify-center rounded-full bg-[#1f8f4e] text-[0.5625rem] font-bold text-white ring-2 ring-porcelain"
                        >
                          ✓
                        </span>
                      )}
                    </button>

                    {mayCheckIn && (
                      <button
                        type="button"
                        onClick={() => setCheckingIn(booking)}
                        aria-label={`Check in ${booking.guestName}`}
                        className="hidden min-h-10 shrink-0 items-center rounded-lg bg-lagoon px-3.5 text-sm font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring md:inline-flex"
                      >
                        Check in
                      </button>
                    )}

                    <div className="shrink-0 self-start sm:self-center">
                      {!isConfirming && (
                        <ActionMenu
                          label={`${booking.guestName}, ${booking.roomName}`}
                          actions={actions}
                          disabled={busy}
                        />
                      )}
                    </div>
                  </div>

                  {/* The confirmation names the guest, the room and the dates,
                      because "Cancel booking" is the same words on every card. */}
                  {isConfirming && (
                    <div className="flex flex-col gap-3 rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 text-sm leading-relaxed text-ink break-anywhere">
                        <p>
                          Cancel <strong className="font-semibold">{booking.guestName}</strong>
                          &rsquo;s stay in {booking.roomName}? The room becomes free for those
                          nights.
                        </p>
                        {failure?.bookingId === booking.id && (
                          <p role="alert" className="mt-1.5 font-medium text-rust">
                            {failure.text}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <SmallButton
                          tone="danger"
                          pending={busy}
                          onClick={() => void cancel(booking)}
                        >
                          Cancel booking
                        </SmallButton>
                        <SmallButton
                          disabled={busy}
                          onClick={() => {
                            setConfirming(null);
                            setFailure(null);
                          }}
                        >
                          Keep
                        </SmallButton>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {checkingIn && (
        <CheckInSheet
          businessId={businessId}
          booking={checkingIn}
          onClose={closeCheckIn}
          onSaved={onCheckedIn}
        />
      )}

      {editing && (
        <EditStaySheet
          businessId={businessId}
          booking={editing}
          today={today}
          onClose={closeEditing}
          onSaved={(next, billNeedsReview, billRepriced) => {
            setEditing(null);
            void onChanged(
              `${next.guestName}'s stay is now in ${next.roomName}, ` +
                `${formatStayDate(next.arrival)} to ${formatStayDate(next.departure)}.` +
                repricedText(billRepriced) +
                (billNeedsReview
                  ? ' The nights changed, so check the room charge on the bill.'
                  : ''),
            );
          }}
        />
      )}

      {checkingOut && (
        <CheckOutSheet
          businessId={businessId}
          booking={checkingOut}
          onClose={closeCheckOut}
          onChanged={onCheckedIn}
          onOpenBill={(next) => {
            setCheckingOut(null);
            onBill(next);
          }}
          onSendWhatsApp={(next, kind) => {
            setCheckingOut(null);
            onMessage(next, kind);
          }}
        />
      )}
    </div>
  );
}

type StayGroup = {
  key: 'in-house' | 'arriving' | 'week' | 'later';
  title: string;
  dot: string;
  stays: Booking[];
};

/**
 * The stays, split by where their arrival falls against the property's own
 * today. The list arrives soonest first, so each group keeps that order.
 * Empty groups are left out rather than shown as headings over nothing.
 */
function groupStays(bookings: Booking[], today: string): StayGroup[] {
  const groups: StayGroup[] = [
    { key: 'in-house', title: 'In house', dot: 'bg-lagoon', stays: [] },
    { key: 'arriving', title: 'Arriving today', dot: 'bg-apricot', stays: [] },
    { key: 'week', title: 'Next 7 days', dot: 'bg-ink-soft/50', stays: [] },
    { key: 'later', title: 'Later', dot: 'bg-sand-deep', stays: [] },
  ];

  for (const booking of bookings) {
    const days = today ? nightsBetween(today, booking.arrival) : 99;
    const index = days < 0 ? 0 : days === 0 ? 1 : days <= 7 ? 2 : 3;
    groups[index].stays.push(booking);
  }

  return groups.filter((group) => group.stays.length > 0);
}

/** The bookings at a glance: who is here, who comes today, how many to come. */
function StayStrip({ bookings, today }: { bookings: Booking[]; today: string }) {
  const inHouse = bookings.filter((booking) => booking.arrival < today).length;
  const arriving = bookings.filter((booking) => booking.arrival === today).length;
  const coming = bookings.length - inHouse - arriving;

  const items = [
    { label: 'In house', value: inHouse, dot: 'bg-lagoon' },
    { label: 'Arriving today', value: arriving, dot: 'bg-apricot' },
    { label: 'Still to come', value: coming, dot: 'bg-sand-deep' },
  ];

  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-3">
      {items.map((item) => (
        <div key={item.label} className="flex items-baseline gap-2.5">
          <dt className="order-2 flex items-center gap-1.5 text-sm text-ink-soft">
            <span aria-hidden="true" className={`size-1.5 rounded-full ${item.dot}`} />
            {item.label}
          </dt>
          <dd className="font-display order-1 text-2xl text-ink tabular-nums">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The arrival as a small calendar leaf: month above, day below. Read in UTC
 * for the same reason as every stay date - it is a date, not an instant.
 */
function DateTile({ date, highlight }: { date: string; highlight: boolean }) {
  const at = new Date(`${date}T00:00:00.000Z`);
  const month = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'short',
  }).format(at);
  const day = at.getUTCDate();
  const weekday = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
  }).format(at);

  return (
    <div
      aria-hidden="true"
      className={`flex w-14 shrink-0 flex-col items-center overflow-hidden rounded-xl border text-center transition-colors ${
        highlight
          ? 'border-apricot/60 bg-apricot/15'
          : 'border-sand-deep/80 bg-sand-soft/60 group-hover:border-lagoon/25'
      }`}
    >
      <span
        className={`w-full py-0.5 text-[0.625rem] font-semibold tracking-[0.12em] uppercase ${
          highlight ? 'bg-apricot/40 text-ink' : 'bg-lagoon text-porcelain'
        }`}
      >
        {month}
      </span>
      <span className="font-display pt-1 text-2xl leading-none text-ink tabular-nums">{day}</span>
      <span className="pb-1.5 pt-0.5 text-[0.625rem] text-ink-soft">{weekday}</span>
    </div>
  );
}

/**
 * Where the stay came from, and the channel's number under it. "Synced"
 * marks a stay read from the channel's calendar rather than typed here.
 */
function SourceBadge({ booking }: { booking: Booking }) {
  const direct = booking.source === 'DIRECT';

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
          direct ? 'bg-lagoon/10 text-lagoon' : 'bg-sand-soft text-ink'
        }`}
      >
        <span className="sr-only">Booked through </span>
        {sourceLabel(booking.source)}
        {booking.imported && (
          <span className="inline-flex items-center gap-1 text-ink-soft">
            <svg
              viewBox="0 0 16 16"
              aria-hidden="true"
              className="size-3"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13 6.5A5 5 0 0 0 4 4.4L2.5 6M3 9.5a5 5 0 0 0 9 2.1L13.5 10M2.5 2.5V6H6M13.5 13.5V10H10" />
            </svg>
            synced
          </span>
        )}
      </span>
      {booking.channelReference && (
        <span className="text-xs text-ink-soft break-anywhere">
          <span className="sr-only">Confirmation number </span>
          {booking.channelReference}
        </span>
      )}
    </div>
  );
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? 'booking' : 'bookings'}`;
}

function nightsLabel(nights: number): string {
  return `${nights} ${nights === 1 ? 'night' : 'nights'}`;
}

/** What the number field says under itself while it is typed. */
function phoneHint(value: string): string {
  if (!value.trim()) return 'For the booking confirmation and welcome messages.';
  const phone = normalizePhone(value);
  return phone
    ? `Will message ${formatPhone(phone)}.`
    : 'Keep typing - that is not a full number yet.';
}

/**
 * The stay the calendar asked for, if it is one the form could take: both
 * dates real, at least one night, and not starting before today.
 */
function prefilledStay(
  arrival: string | null,
  departure: string | null,
  today: string,
): { arrival: string; departure: string } | null {
  if (!arrival || !departure) return null;
  if (arrivalProblem(arrival) || departureProblem(arrival, departure)) return null;
  if (arrival < today) return null;

  return { arrival, departure };
}

/**
 * The room the calendar was pressed on, with its name for a message, or null
 * when there was none or it is not this villa's. Read from the API, because
 * the address bar names a room by id only.
 */
async function roomNamed(
  businessId: string,
  roomId: string | null,
): Promise<{ id: string; name: string } | null> {
  if (!roomId) return null;

  const result = await api.workspaceRooms(businessId);
  if (!result.ok) return null;

  return result.data.rooms.find((room) => room.id === roomId) ?? null;
}
