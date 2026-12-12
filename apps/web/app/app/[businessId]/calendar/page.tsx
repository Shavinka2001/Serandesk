"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { BillSheet } from "../bill-sheet";
import { CheckInSheet } from "../check-in-sheet";
import { CheckOutSheet } from "../check-out-sheet";
import { WhatsAppSheet } from "../whatsapp-sheet";
import { EditStaySheet } from "../edit-stay-sheet";
import { Sheet, WhatsAppIcon } from "../../../components/sheet";
import {
  BlockDetailSheet,
  BlockSheet,
  SelectionBar,
  stayRange,
  Toast,
  WrenchIcon,
  type ToastMessage,
} from "./blocks";
import { MoveBar, StayShadow } from "./moves";
import { repricedText } from "@/lib/prices";
import {
  ButtonLink,
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  SmallButton,
} from "../../../components/ui";
import {
  canManageBookings,
  canManageRooms,
  hasRooms,
  useWorkspace,
} from "../../../components/workspace";
import {
  api,
  type AvailableRoom,
  type BillRepriced,
  type Booking,
  type MessageKind,
  type RoomBlock,
} from "@/lib/api";
import {
  addDays,
  BLOCK_REASON_LABEL,
  blockAsStay,
  blockedFigures,
  blockTitle,
  daysBetween,
  daysOf,
  freeNights,
  headingFor,
  isIsoDate,
  longestFrom,
  newBookingHref,
  occupancy,
  percent,
  placeBar,
  planClash,
  planDrag,
  rangeLabel,
  samePlan,
  STATE_LABEL,
  startFor,
  stayChanges,
  stayState,
  stretchSelection,
  todayInZone,
  VIEW_LENGTHS,
  type DragMode,
  type StayPlan,
  type StayState,
  type ViewLength,
} from "@/lib/calendar";
import {
  formatStayDate,
  friendly,
  kindOf,
  sourceLabel,
  type ApiFailure,
} from "@/lib/messages";

/**
 * The room timeline: every room down the side, the days across, and each
 * stay as a bar from its arrival afternoon to its departure morning.
 *
 * It answers the questions the front desk asks of a paper diary - which room
 * is free on Friday, who is in Room 2 tonight, how full is next week - at a
 * glance, and every answer is one press from the work behind it: a free
 * night opens a new booking for that room and night, and a stay opens its
 * check-in, bill, check-out and WhatsApp.
 *
 * Three states are kept apart, as everywhere in SeranDesk: a calendar that is
 * empty because nothing is booked, one that could not be read, and one that
 * was read but could not be refreshed - which keeps what it last showed and
 * says how old it is, because a blank screen at the desk is worse than a
 * slightly stale one.
 */

type CalendarData = {
  today: string;
  from: string;
  days: number;
  rooms: AvailableRoom[];
  bookings: Booking[];
  blocks: RoomBlock[];
};

/** Free nights chosen in one room: from column `first`, `nights` long. */
type Chosen = {
  roomId: string;
  first: number;
  nights: number;
  /** Chosen from the keyboard, so the bar that opens takes focus. */
  viaKeyboard: boolean;
};

type ViewState =
  | { kind: "loading" }
  | {
      kind: "ready";
      data: CalendarData;
      /** A newer read is on its way; what is shown stays until it lands. */
      refreshing: boolean;
      /** The last refresh failed; what is shown is from `readAt`. */
      refreshFailed: string | null;
      readAt: Date;
    }
  | { kind: "failed"; message: string; retryable: boolean };

/** The sheet open over the calendar, and the stay it is about. */
type OpenSheet =
  | {
      sheet: "stay" | "check-in" | "check-out" | "bill" | "edit";
      booking: Booking;
    }
  | { sheet: "whatsapp"; booking: Booking; kind?: MessageKind };

/** Where the view length is remembered between visits, per browser. */
const LENGTH_KEY = "serandesk.calendar.days";

function initialLength(): ViewLength {
  if (typeof window === "undefined") return 14;
  const saved = Number(window.localStorage.getItem(LENGTH_KEY));
  if ((VIEW_LENGTHS as readonly number[]).includes(saved))
    return saved as ViewLength;
  // A phone shows a week: a fortnight of columns would be too narrow to read.
  return window.matchMedia("(min-width: 768px)").matches ? 14 : 7;
}

const LENGTH_LABEL: Record<ViewLength, string> = {
  7: "Week",
  14: "2 weeks",
  30: "Month",
};

function asViewLength(days: number): ViewLength {
  return (VIEW_LENGTHS as readonly number[]).includes(days)
    ? (days as ViewLength)
    : 14;
}

/** What to send to take a stay from `from` to `to`: only what differs. */
function changesBetween(
  from: StayPlan & { guestName?: string },
  to: StayPlan & { guestName?: string },
) {
  const body: Parameters<typeof api.changeBooking>[2] = {};
  if (to.roomId !== from.roomId) body.roomId = to.roomId;
  if (to.arrival !== from.arrival) body.arrival = to.arrival;
  if (to.departure !== from.departure) body.departure = to.departure;
  if (to.guestName !== undefined && to.guestName !== from.guestName)
    body.guestName = to.guestName;
  return body;
}

export default function CalendarPage() {
  const { businessId, business, role } = useWorkspace();
  const villa = hasRooms(business.type);
  const mayBook = canManageBookings(role);

  const [length, setLength] = useState<ViewLength>(initialLength);
  // A first guess at today on the villa's calendar, so the very first read
  // asks for the right days. The API's own today replaces it on arrival.
  const [from, setFrom] = useState(() =>
    startFor(todayInZone(business.timezone)),
  );
  const [view, setView] = useState<ViewState>({ kind: "loading" });
  const [retrying, setRetrying] = useState(false);

  /** The stay whose summary is open, and the sheet opened from it. */
  const [open, setOpen] = useState<OpenSheet | null>(null);
  const close = useCallback(() => setOpen(null), []);

  /** Free nights chosen on the grid, waiting to be booked or blocked. */
  const [chosen, setChosen] = useState<Chosen | null>(null);
  /** The block form, with what it opens filled in. */
  const [blockForm, setBlockForm] = useState<{
    roomId: string;
    start: string;
    end: string;
  } | null>(null);
  const closeBlockForm = useCallback(() => setBlockForm(null), []);
  /** The block whose sheet is open. */
  const [openBlock, setOpenBlock] = useState<RoomBlock | null>(null);
  const closeBlock = useCallback(() => setOpenBlock(null), []);

  /** A stay dragged to a new place, waiting for a yes. */
  const [proposal, setProposal] = useState<{
    booking: Booking;
    plan: StayPlan;
  } | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveFailure, setMoveFailure] = useState<string | null>(null);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const clearToast = useCallback(() => setToast(null), []);
  const say = useCallback(
    (text: string, action?: ToastMessage["action"]) =>
      setToast({ id: Date.now(), text, action }),
    [],
  );

  // What is on screen now, for a failed read to fall back to.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  /**
   * Each read is numbered, and only the newest is shown: pressing "next"
   * three times quickly must end on the third fortnight, not on whichever
   * answer happened to come back last.
   */
  const sequence = useRef(0);

  const read = useCallback(
    async (start: string, days: number) => {
      const id = ++sequence.current;
      const result = await api.calendar(businessId, { from: start, days });
      if (id !== sequence.current) return;

      if (result.ok) {
        setView({
          kind: "ready",
          data: {
            today: result.data.today,
            from: result.data.from,
            days: result.data.days,
            rooms: result.data.rooms,
            bookings: result.data.bookings,
            blocks: result.data.blocks,
          },
          refreshing: false,
          refreshFailed: null,
          readAt: new Date(),
        });
        return;
      }

      const failure = result as ApiFailure;
      const message = friendly(failure, "calendar");

      // Something already on screen stays there, marked as not current - and
      // the range named above it goes back to the days actually drawn, so
      // the heading never describes a fortnight the grid is not showing.
      const shown = viewRef.current;
      if (shown.kind === "ready") {
        setFrom(shown.data.from);
        setLength(asViewLength(shown.data.days));
      }
      setView((current) =>
        current.kind === "ready"
          ? { ...current, refreshing: false, refreshFailed: message }
          : {
              kind: "failed",
              message,
              retryable: kindOf(failure) !== "denied",
            },
      );
    },
    [businessId],
  );

  // The latest window, for the listeners below, which must not re-subscribe
  // on every move.
  const windowRef = useRef({ from, length });
  useEffect(() => {
    windowRef.current = { from, length };
  }, [from, length]);

  useEffect(() => {
    if (!villa) return;
    void read(windowRef.current.from, windowRef.current.length);
    return () => {
      // Answers still on their way belong to a screen that has gone.
      sequence.current += 1;
    };
  }, [read, villa]);

  // Coming back to the tab - after a guest walked in, or the next morning -
  // reads again, so the desk is not working from what it saw an hour ago.
  useEffect(() => {
    if (!villa) return;
    function onVisible() {
      if (document.visibilityState !== "visible") return;
      setView((current) =>
        current.kind === "ready" ? { ...current, refreshing: true } : current,
      );
      void read(windowRef.current.from, windowRef.current.length);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [read, villa]);

  /** Moves the view, keeping what is on screen until the new days arrive. */
  function show(nextFrom: string, nextLength: ViewLength) {
    // Chosen nights belong to the days that were on screen.
    setChosen(null);
    setFrom(nextFrom);
    setLength(nextLength);
    setView((current) =>
      current.kind === "ready"
        ? { ...current, refreshing: true, refreshFailed: null }
        : { kind: "loading" },
    );
    void read(nextFrom, nextLength);
  }

  function changeLength(next: ViewLength) {
    try {
      window.localStorage.setItem(LENGTH_KEY, String(next));
    } catch {
      // Private browsing: the choice lasts for this visit only.
    }
    show(from, next);
  }

  function retry() {
    setRetrying(true);
    setView((current) =>
      current.kind === "ready" ? { ...current, refreshing: true } : current,
    );
    void read(from, length).finally(() => setRetrying(false));
  }

  /** A stay changed in one of the sheets: shown at once, then read again. */
  const applyBooking = useCallback(
    (next: Booking) => {
      setView((current) =>
        current.kind === "ready"
          ? {
              ...current,
              data: {
                ...current.data,
                bookings: current.data.bookings.map((entry) =>
                  entry.id === next.id ? next : entry,
                ),
              },
            }
          : current,
      );
      setOpen((current) =>
        current && current.booking.id === next.id
          ? { ...current, booking: next }
          : current,
      );
      void read(windowRef.current.from, windowRef.current.length);
    },
    [read],
  );

  /** Reads the days on screen again, keeping them shown meanwhile. */
  const reread = useCallback(() => {
    setView((current) =>
      current.kind === "ready" ? { ...current, refreshing: true } : current,
    );
    void read(windowRef.current.from, windowRef.current.length);
  }, [read]);

  /** A block was made: drawn at once, with a way to take it back. */
  const blockSaved = useCallback(
    (block: RoomBlock) => {
      setBlockForm(null);
      setChosen(null);
      setView((current) =>
        current.kind === "ready"
          ? {
              ...current,
              data: {
                ...current.data,
                blocks: [
                  ...current.data.blocks.filter(
                    (entry) => entry.id !== block.id,
                  ),
                  block,
                ],
              },
            }
          : current,
      );
      say(
        `${block.roomName} blocked for ${block.nights} ${block.nights === 1 ? "night" : "nights"}.`,
        {
          label: "Undo",
          run: () => {
            void api.removeRoomBlock(businessId, block.id).then((result) => {
              say(
                result.ok
                  ? `${block.roomName} is back on sale.`
                  : friendly(result as ApiFailure, "unblock-room"),
              );
              reread();
            });
          },
        },
      );
      reread();
    },
    [businessId, reread, say],
  );

  const blockRemoved = useCallback(
    (message: string) => {
      setOpenBlock(null);
      say(message);
      reread();
    },
    [reread, say],
  );

  /** A stay changed: said, with a way to put it back as it was. */
  const stayChanged = useCallback(
    (
      before: Booking,
      after: Booking,
      billNeedsReview: boolean,
      billRepriced: BillRepriced | null = null,
    ) => {
      const where =
        after.roomId !== before.roomId ? `${after.roomName}, ` : "";
      say(
        `${after.guestName}: ${where}${stayRange(after.arrival, after.departure)}.` +
          repricedText(billRepriced) +
          (billNeedsReview
            ? " The nights changed, so check the room charge on the bill."
            : ""),
        {
          label: "Undo",
          run: () => {
            void api
              .changeBooking(businessId, after.id, changesBetween(after, before))
              .then((result) => {
                if (result.ok) {
                  applyBooking(result.data.booking);
                  say(`${before.guestName}’s stay is back as it was.`);
                  return;
                }
                say(friendly(result as ApiFailure, "change-booking"));
                reread();
              });
          },
        },
      );
    },
    [applyBooking, businessId, reread, say],
  );

  const propose = useCallback((booking: Booking, plan: StayPlan) => {
    setChosen(null);
    setMoveFailure(null);
    setProposal({ booking, plan });
  }, []);

  const cancelMove = useCallback(() => {
    setProposal(null);
    setMoveFailure(null);
  }, []);

  async function confirmMove() {
    if (!proposal || moving) return;
    const { booking, plan } = proposal;
    setMoving(true);
    setMoveFailure(null);
    const result = await api.changeBooking(
      businessId,
      booking.id,
      changesBetween(booking, plan),
    );
    setMoving(false);
    if (result.ok) {
      setProposal(null);
      applyBooking(result.data.booking);
      stayChanged(
        booking,
        result.data.booking,
        result.data.billNeedsReview,
        result.data.billRepriced,
      );
      return;
    }
    // Someone else got there first, most likely: show what is there now.
    setMoveFailure(friendly(result as ApiFailure, "change-booking"));
    reread();
  }

  // Escape lets go of chosen nights or a dragged stay, unless a sheet is
  // open: Escape is the sheet's then.
  const sheetOpen = open !== null || blockForm !== null || openBlock !== null;
  useEffect(() => {
    if ((!chosen && !proposal) || sheetOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setChosen(null);
      if (!moving) {
        setProposal(null);
        setMoveFailure(null);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [chosen, proposal, moving, sheetOpen]);

  const today =
    view.kind === "ready" ? view.data.today : todayInZone(business.timezone);

  if (!villa) {
    return (
      <>
        <PageHeader title="Calendar" />
        <Notice
          tone="calm"
          title="This workspace does not have a room calendar"
        >
          The room calendar belongs to a villa. This workspace is a restaurant.
        </Notice>
        <div>
          <ButtonLink href={`/app/${businessId}`} variant="secondary">
            Back to the overview
          </ButtonLink>
        </div>
      </>
    );
  }

  const rangeText = rangeLabel(from, length);

  return (
    <>
      <PageHeader
        title="Calendar"
        meta={rangeText}
        hint={
          mayBook
            ? "Every room, day by day. Press a stay to work on it, or drag it to move it. Press or drag across free nights to book or block them."
            : "Every room, day by day. Press a stay to see it."
        }
        action={
          mayBook ? (
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={view.kind !== "ready" || view.data.rooms.length === 0}
                onClick={() => {
                  if (view.kind !== "ready") return;
                  setBlockForm({
                    roomId: view.data.rooms[0]?.id ?? "",
                    start: view.data.today,
                    end: addDays(view.data.today, 1),
                  });
                }}
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-sand-deep bg-porcelain px-5 py-3 text-base font-medium text-ink transition-colors hover:bg-sand-soft focus-ring disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto"
              >
                <WrenchIcon className="size-4" />
                Block nights
              </button>
              <ButtonLink href={`/app/${businessId}/bookings?new=1`}>
                New booking
              </ButtonLink>
            </div>
          ) : undefined
        }
      />

      <Toolbar
        from={from}
        length={length}
        today={today}
        busy={view.kind === "ready" && view.refreshing}
        onMove={(next) => show(next, length)}
        onLength={changeLength}
      />

      {view.kind === "loading" && <CalendarSkeleton length={length} />}

      {view.kind === "failed" && (
        <LoadFailure
          title="The calendar did not load"
          onRetry={view.retryable ? retry : undefined}
          retrying={retrying}
        >
          {view.message}
        </LoadFailure>
      )}

      {view.kind === "ready" && (
        <>
          {view.refreshFailed && (
            <Notice
              tone="attention"
              title="Showing the calendar as it was"
              action={
                <SmallButton onClick={retry} pending={retrying}>
                  Try again
                </SmallButton>
              }
            >
              {view.refreshFailed} What you see was read at{" "}
              {view.readAt.toLocaleTimeString("en-GB", {
                hour: "2-digit",
                minute: "2-digit",
              })}
              .
            </Notice>
          )}

          {view.data.rooms.length === 0 ? (
            <EmptyState
              title="No rooms yet"
              action={
                canManageRooms(role) ? (
                  <ButtonLink href={`/app/${businessId}/rooms`}>
                    Add your rooms
                  </ButtonLink>
                ) : undefined
              }
            >
              {canManageRooms(role)
                ? "Add the villa’s rooms and each one gets a row here."
                : "The owner has not added the villa’s rooms yet. Each one gets a row here."}
            </EmptyState>
          ) : (
            <>
              <Summary data={view.data} />
              <Timeline
                data={view.data}
                mayBook={mayBook}
                refreshing={view.refreshing}
                chosen={chosen}
                onChoose={(next) => {
                  cancelMove();
                  setChosen(next);
                }}
                onOpen={(booking) => {
                  cancelMove();
                  setOpen({ sheet: "stay", booking });
                }}
                onOpenBlock={setOpenBlock}
                proposal={proposal}
                onPropose={propose}
              />
              <Legend mayBook={mayBook} />
              {/* Room for the bar at the bottom, so it never covers the last row. */}
              {(chosen || proposal) && (
                <div aria-hidden="true" className="h-36 sm:h-24" />
              )}
            </>
          )}
        </>
      )}

      {view.kind === "ready" && chosen && !sheetOpen && (
        <ChosenBar
          data={view.data}
          businessId={businessId}
          chosen={chosen}
          onChange={setChosen}
          onBlock={(roomId, start, end) => setBlockForm({ roomId, start, end })}
          onClear={() => setChosen(null)}
        />
      )}

      {view.kind === "ready" && proposal && !sheetOpen && (
        <MoveBar
          booking={proposal.booking}
          plan={proposal.plan}
          roomName={
            view.data.rooms.find((room) => room.id === proposal.plan.roomId)
              ?.name ?? proposal.booking.roomName
          }
          clash={planClash(
            proposal.plan,
            proposal.booking.id,
            view.data.bookings,
            view.data.blocks,
          )}
          saving={moving}
          failure={moveFailure}
          onConfirm={() => void confirmMove()}
          onCancel={cancelMove}
        />
      )}

      {blockForm && view.kind === "ready" && (
        <BlockSheet
          businessId={businessId}
          rooms={view.data.rooms}
          today={today}
          initial={blockForm}
          onClose={closeBlockForm}
          onSaved={blockSaved}
        />
      )}

      {openBlock && (
        <BlockDetailSheet
          businessId={businessId}
          block={openBlock}
          today={today}
          mayChange={mayBook}
          onClose={closeBlock}
          onRemoved={blockRemoved}
        />
      )}

      <Toast
        toast={toast}
        onDone={clearToast}
        raised={
          view.kind === "ready" &&
          (chosen !== null || proposal !== null) &&
          !sheetOpen
        }
      />

      {open?.sheet === "stay" && (
        <StaySheet
          businessId={businessId}
          booking={open.booking}
          today={today}
          mayCancel={mayBook}
          mayChange={mayBook}
          onClose={close}
          onAction={(sheet) =>
            setOpen({ sheet, booking: open.booking } as OpenSheet)
          }
          onCancelled={() => {
            setOpen(null);
            void read(windowRef.current.from, windowRef.current.length);
          }}
        />
      )}

      {open?.sheet === "edit" && (
        <EditStaySheet
          businessId={businessId}
          booking={open.booking}
          today={today}
          onClose={() => setOpen({ sheet: "stay", booking: open.booking })}
          onSaved={(after, billNeedsReview, billRepriced) => {
            const before = open.booking;
            applyBooking(after);
            setOpen({ sheet: "stay", booking: after });
            stayChanged(before, after, billNeedsReview, billRepriced);
          }}
        />
      )}

      {open?.sheet === "check-in" && (
        <CheckInSheet
          businessId={businessId}
          booking={open.booking}
          onClose={close}
          onSaved={applyBooking}
        />
      )}

      {open?.sheet === "check-out" && (
        <CheckOutSheet
          businessId={businessId}
          booking={open.booking}
          onClose={close}
          onChanged={applyBooking}
          onOpenBill={(booking) => setOpen({ sheet: "bill", booking })}
          onSendWhatsApp={(booking, kind) =>
            setOpen({ sheet: "whatsapp", booking, kind })
          }
        />
      )}

      {open?.sheet === "bill" && (
        <BillSheet
          businessId={businessId}
          booking={open.booking}
          onClose={close}
          onSendWhatsApp={(booking) =>
            setOpen({ sheet: "whatsapp", booking, kind: "BILL" })
          }
        />
      )}

      {open?.sheet === "whatsapp" && (
        <WhatsAppSheet
          businessId={businessId}
          booking={open.booking}
          initialKind={open.kind}
          today={today}
          onClose={close}
          onUpdated={applyBooking}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

function Toolbar({
  from,
  length,
  today,
  busy,
  onMove,
  onLength,
}: {
  from: string;
  length: ViewLength;
  today: string;
  busy: boolean;
  onMove: (from: string) => void;
  onLength: (length: ViewLength) => void;
}) {
  const jumpId = useId();
  const home = startFor(today);
  const atToday = from === home;

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex items-center gap-2">
        <IconButton
          label={`Previous ${LENGTH_LABEL[length].toLowerCase()}`}
          onClick={() => onMove(addDays(from, -length))}
        >
          <path d="M12.5 4.5 7 10l5.5 5.5" />
        </IconButton>
        <button
          type="button"
          onClick={() => onMove(home)}
          disabled={atToday}
          className="inline-flex min-h-11 items-center rounded-lg border border-sand-deep bg-porcelain px-4 text-sm font-semibold text-ink transition-colors hover:bg-sand-soft focus-ring disabled:cursor-default disabled:opacity-50"
        >
          Today
        </button>
        <IconButton
          label={`Next ${LENGTH_LABEL[length].toLowerCase()}`}
          onClick={() => onMove(addDays(from, length))}
        >
          <path d="M7.5 4.5 13 10l-5.5 5.5" />
        </IconButton>

        {/* A calendar icon with the native date picker laid over it: the
            phone's own picker on a phone, the browser's on a laptop. */}
        <div className="relative inline-flex size-11 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-ink transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lagoon hover:bg-sand-soft">
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            className="size-[1.125rem]"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3.2" y="4.6" width="13.6" height="12.2" rx="2" />
            <path d="M3.2 8.4h13.6M7 3.2v2.6M13 3.2v2.6" />
          </svg>
          <label htmlFor={jumpId} className="sr-only">
            Go to a date
          </label>
          <input
            id={jumpId}
            type="date"
            value=""
            title="Go to a date"
            onClick={(event) => {
              try {
                event.currentTarget.showPicker();
              } catch {
                // Older browsers open it themselves, or take typing.
              }
            }}
            onChange={(event) => {
              const chosen = event.target.value;
              if (isIsoDate(chosen)) onMove(startFor(chosen));
            }}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </div>

        <span
          aria-live="polite"
          className="ml-1 inline-flex min-w-5 items-center"
        >
          {busy && (
            <>
              <span
                aria-hidden="true"
                className="size-4 animate-spin rounded-full border-2 border-lagoon/25 border-t-lagoon"
              />
              <span className="sr-only">Loading these days…</span>
            </>
          )}
        </span>
      </div>

      <div
        role="radiogroup"
        aria-label="Days shown"
        className="inline-flex self-start rounded-xl border border-sand-deep bg-porcelain p-1 lg:self-auto"
      >
        {VIEW_LENGTHS.map((option) => {
          const selected = option === length;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => !selected && onLength(option)}
              className={`min-h-9 rounded-lg px-3.5 text-sm font-medium transition-colors focus-ring ${
                selected
                  ? "bg-lagoon text-porcelain"
                  : "text-ink-soft hover:bg-sand-soft hover:text-ink"
              }`}
            >
              {LENGTH_LABEL[option]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="inline-flex size-11 items-center justify-center rounded-lg border border-sand-deep bg-porcelain text-ink transition-colors hover:bg-sand-soft focus-ring"
    >
      <svg
        viewBox="0 0 20 20"
        aria-hidden="true"
        className="size-[1.125rem]"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

function Summary({ data }: { data: CalendarData }) {
  const figures = occupancy(
    data.bookings,
    data.rooms.length,
    data.from,
    data.days,
    data.today,
  );
  const rooms = data.rooms.length;
  const blocked = blockedFigures(data.blocks, data.from, data.days, data.today);
  const sellable = Math.max(figures.totalNights - blocked.blockedNights, 0);

  const tiles: { label: string; value: string; hint?: string }[] = [];
  if (figures.tonight !== null) {
    const offSale = blocked.blockedTonight ?? 0;
    const free = Math.max(rooms - figures.tonight - offSale, 0);
    tiles.push({
      label: "Tonight",
      value: `${figures.tonight} of ${rooms}`,
      hint:
        (free === 0 && offSale === 0 ? "Full house" : `${free} free`) +
        (offSale > 0 ? ` · ${offSale} blocked` : ""),
    });
    tiles.push({
      label: "Arriving today",
      value: String(figures.arrivalsToday),
    });
    tiles.push({
      label: "Leaving today",
      value: String(figures.departuresToday),
    });
  }
  tiles.push({
    label: "Booked in view",
    value: `${percent(figures.bookedNights, sellable)}%`,
    hint:
      `${figures.bookedNights} of ${sellable} room-nights` +
      (blocked.blockedNights > 0 ? ` · ${blocked.blockedNights} blocked` : ""),
  });

  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className="rounded-2xl border border-sand-deep/70 bg-porcelain px-4 py-3"
        >
          <dt className="text-[0.6875rem] font-semibold tracking-[0.12em] text-ink-soft uppercase">
            {tile.label}
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-xl font-semibold text-ink tabular-nums">
              {tile.value}
            </span>
            {tile.hint && (
              <span className="text-xs text-ink-soft">{tile.hint}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

/** The bar colours, by state and, for a stay still to come, by channel. */
function barClass(state: StayState, direct: boolean): string {
  switch (state) {
    case "in-house":
      return "bg-lagoon text-porcelain border-lagoon-dark";
    case "departed":
      return "bg-sand-deep/70 text-ink-soft border-sand-deep";
    case "no-show":
      return "bg-rust/10 text-rust border-rust/60 border-dashed";
    default:
      return direct
        ? "bg-lagoon/12 text-lagoon-deep border-lagoon/45"
        : "bg-apricot/35 text-ink border-apricot";
  }
}

function Timeline({
  data,
  mayBook,
  refreshing,
  chosen,
  onChoose,
  onOpen,
  onOpenBlock,
  proposal,
  onPropose,
}: {
  data: CalendarData;
  mayBook: boolean;
  refreshing: boolean;
  chosen: Chosen | null;
  onChoose: (chosen: Chosen) => void;
  onOpen: (booking: Booking) => void;
  onOpenBlock: (block: RoomBlock) => void;
  /** A stay dropped somewhere new, waiting for a yes: its shadow is drawn. */
  proposal: { booking: Booking; plan: StayPlan } | null;
  onPropose: (booking: Booking, plan: StayPlan) => void;
}) {
  const days = useMemo(
    () => daysOf(data.from, data.days),
    [data.from, data.days],
  );
  const headings = useMemo(
    () => days.map((date, index) => headingFor(date, index === 0)),
    [days],
  );
  const todayIndex = daysBetween(data.from, data.today);
  const free = useMemo(() => takenFree(data), [data]);

  /**
   * A drag across free nights, while the mouse button is down. Touch does not
   * drag - on a phone a swipe scrolls the days - so a tap chooses one night
   * and the bar's stepper makes it longer.
   */
  const [draft, setDraft] = useState<{
    roomId: string;
    first: number;
    last: number;
  } | null>(null);
  /** The click that ends a drag is the drag's, not a new one-night choice. */
  const dragEnded = useRef(false);

  // The bar for chosen nights sits over the bottom of the screen: on a phone
  // the row just tapped would be under it, so it is brought up above it.
  const chosenKey = chosen ? `${chosen.roomId}:${chosen.first}` : null;
  useEffect(() => {
    if (!chosenKey) return;
    const [roomId, first] = chosenKey.split(":");
    document
      .querySelector(`[data-room="${roomId}"][data-night="${first}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosenKey]);

  function startDrag(
    event: React.PointerEvent<HTMLButtonElement>,
    roomId: string,
    anchor: number,
  ) {
    if (event.pointerType === "touch" || event.button !== 0) return;
    // No text selection while dragging across the grid.
    event.preventDefault();
    const freeHere = free.get(roomId) ?? new Set<number>();
    let current = { roomId, first: anchor, last: anchor };
    setDraft(current);

    function onMove(move: PointerEvent) {
      const cell = document
        .elementFromPoint(move.clientX, move.clientY)
        ?.closest<HTMLElement>("[data-night]");
      if (!cell || cell.dataset.room !== roomId) return;
      const pointer = Number(cell.dataset.night);
      const span = stretchSelection(freeHere, anchor, pointer);
      if (span.first !== current.first || span.last !== current.last) {
        current = { roomId, ...span };
        setDraft(current);
      }
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      dragEnded.current = true;
      setDraft(null);
      onChoose({
        roomId,
        first: current.first,
        nights: current.last - current.first + 1,
        viaKeyboard: false,
      });
    }
    function onCancel() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      setDraft(null);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  /**
   * A stay being dragged: its body moves it (to another day, another room),
   * its ends change its arrival or departure. Mouse and pen only, like the
   * free nights; the stay's own sheet does the same from a phone or keyboard.
   * Nothing is saved on the drop - the page asks first.
   */
  const [moveDraft, setMoveDraft] = useState<{
    booking: Booking;
    plan: StayPlan;
  } | null>(null);
  /** The click that ends a stay's drag must not open its sheet. */
  const stayDragged = useRef(false);

  function startStayDrag(
    event: React.PointerEvent<HTMLButtonElement>,
    booking: Booking,
    mode: DragMode,
  ) {
    if (event.pointerType === "touch" || event.button !== 0) return;
    const row = event.currentTarget.closest<HTMLElement>("[data-row-room]");
    if (!row) return;
    const dayWidth = row.getBoundingClientRect().width / data.days;
    const startX = event.clientX;
    const startY = event.clientY;
    const original: StayPlan = {
      roomId: booking.roomId,
      arrival: booking.arrival,
      departure: booking.departure,
    };
    let plan = original;
    let dragging = false;
    let moveDraftShown = false;
    const previousCursor = document.body.style.cursor;

    function onMove(move: PointerEvent) {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      // A press that wobbles a pixel or two is still a press.
      if (!dragging && Math.hypot(dx, dy) < 6) return;
      if (!dragging) {
        dragging = true;
        document.body.style.cursor = mode === "move" ? "grabbing" : "ew-resize";
      }
      let roomId = booking.roomId;
      if (mode === "move") {
        const over = document
          .elementFromPoint(move.clientX, move.clientY)
          ?.closest<HTMLElement>("[data-row-room]");
        if (over?.dataset.rowRoom) roomId = over.dataset.rowRoom;
      }
      const next = planDrag(
        booking,
        mode,
        Math.round(dx / dayWidth),
        roomId,
        data.today,
      );
      if (!samePlan(next, plan) || !moveDraftShown) {
        plan = next;
        moveDraftShown = true;
        setMoveDraft({ booking, plan });
      }
    }
    function finish(save: boolean) {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      document.body.style.cursor = previousCursor;
      setMoveDraft(null);
      if (!dragging) return;
      // The click that follows this pointerup, if any, is the drag's.
      stayDragged.current = true;
      window.setTimeout(() => {
        stayDragged.current = false;
      }, 0);
      if (save && !samePlan(original, plan)) onPropose(booking, plan);
    }
    function onUp() {
      finish(true);
    }
    function onCancel() {
      finish(false);
    }
    function onKey(key: KeyboardEvent) {
      if (key.key === "Escape") finish(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
  }

  /** The shadow to draw: the stay in hand, else the one waiting for a yes. */
  const shadow = moveDraft ?? proposal;
  const shadowClash = shadow
    ? planClash(shadow.plan, shadow.booking.id, data.bookings, data.blocks)
    : null;

  // A week fits a phone without scrolling; a fortnight or a month scrolls
  // sideways rather than squeezing its columns past reading.
  const minCell = data.days > 14 ? 2.75 : data.days > 7 ? 3.5 : 2.25;
  const gridStyle = {
    "--room-col": "clamp(5.5rem, 22vw, 13rem)",
    gridTemplateColumns: `var(--room-col) repeat(${data.days}, minmax(${minCell}rem, 1fr))`,
    minWidth: `calc(var(--room-col) + ${data.days * minCell}rem)`,
  } as CSSProperties;

  // A fade on the right while there are more days to scroll to, so a month
  // on a laptop does not look like it simply stops.
  const scroller = useRef<HTMLDivElement>(null);
  const [moreRight, setMoreRight] = useState(false);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () =>
      setMoreRight(
        element.scrollLeft + element.clientWidth < element.scrollWidth - 2,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [data.days]);

  const columnClass = (index: number) => {
    if (index === todayIndex) return "bg-lagoon/[0.07]";
    if (headings[index].weekend) return "bg-sand-soft/70";
    return "";
  };

  return (
    <div className="relative">
      <div
        ref={scroller}
        className={`relative overflow-x-auto rounded-2xl border border-sand-deep/80 bg-porcelain shadow-[0_10px_30px_-18px_rgba(21,41,44,0.25)] transition-opacity ${
          refreshing ? "opacity-70" : ""
        }`}
        aria-busy={refreshing || undefined}
      >
        <div className="grid select-none" style={gridStyle}>
          {/* Header row */}
          <div className="sticky left-0 z-20 flex items-end border-b border-sand-deep bg-porcelain px-3 pb-2.5 text-[0.6875rem] sm:px-4 font-semibold tracking-[0.12em] text-ink-soft uppercase">
            Room
          </div>
          {headings.map((heading, index) => {
            const isToday = index === todayIndex;
            const past = index < todayIndex;
            return (
              <div
                key={heading.date}
                className={`flex flex-col items-center justify-end border-b border-l border-sand-deep/60 px-0.5 pt-2.5 pb-2 ${columnClass(index)}`}
              >
                <span className="h-4 text-[0.625rem] font-semibold tracking-[0.1em] text-lagoon uppercase">
                  {heading.month ?? ""}
                </span>
                <span
                  className={`text-[0.6875rem] font-medium sm:text-xs ${past ? "text-ink-soft/60" : "text-ink-soft"}`}
                >
                  {heading.weekday}
                </span>
                <span
                  className={`mt-1 inline-flex size-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums sm:size-8 sm:text-base ${
                    isToday
                      ? "bg-lagoon text-porcelain"
                      : past
                        ? "text-ink-soft/60"
                        : "text-ink"
                  }`}
                >
                  {heading.day}
                  {isToday && <span className="sr-only"> (today)</span>}
                </span>
              </div>
            );
          })}

          {/* One row per room */}
          {data.rooms.map((room, rowIndex) => {
            const stays = data.bookings.filter(
              (booking) => booking.roomId === room.id,
            );
            const blocksHere = data.blocks.filter(
              (block) => block.roomId === room.id,
            );
            const freeHere = free.get(room.id) ?? new Set<number>();
            const last = rowIndex === data.rooms.length - 1;
            const span =
              draft?.roomId === room.id
                ? { first: draft.first, nights: draft.last - draft.first + 1 }
                : chosen?.roomId === room.id
                  ? { first: chosen.first, nights: chosen.nights }
                  : null;

            return (
              <div
                key={room.id}
                role="group"
                aria-label={room.name}
                className="contents"
              >
                <div
                  className={`sticky left-0 z-20 flex items-center bg-porcelain px-2.5 shadow-[1px_0_0_var(--color-sand-deep)] sm:px-4 ${
                    last ? "" : "border-b border-sand-deep/60"
                  }`}
                >
                  <span
                    className="line-clamp-2 text-xs leading-snug font-medium text-ink break-anywhere sm:text-[0.9375rem]"
                    title={room.name}
                  >
                    {room.name}
                  </span>
                </div>

                <div
                  data-row-room={room.id}
                  className={`relative h-16 sm:h-20 lg:h-[5.5rem] ${last ? "" : "border-b border-sand-deep/60"}`}
                  style={{ gridColumn: `span ${data.days}` }}
                >
                  {/* The days behind the stays: free nights are bookable. */}
                  <div
                    className="absolute inset-0 grid"
                    style={{
                      gridTemplateColumns: `repeat(${data.days}, minmax(0, 1fr))`,
                    }}
                  >
                    {days.map((date, index) => {
                      const bookable = mayBook && freeHere.has(index);
                      const cellClass = `border-l border-sand-deep/50 ${columnClass(index)} ${
                        index < todayIndex
                          ? "bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(21,41,44,0.03)_6px_7px)]"
                          : ""
                      }`;
                      if (!bookable)
                        return <div key={date} className={cellClass} />;
                      return (
                        <button
                          key={date}
                          type="button"
                          data-night={index}
                          data-room={room.id}
                          aria-label={`${room.name}, night of ${formatStayDate(date)}: free. Choose to book or block`}
                          onPointerDown={(event) =>
                            startDrag(event, room.id, index)
                          }
                          onClick={(event) => {
                            if (dragEnded.current) {
                              dragEnded.current = false;
                              return;
                            }
                            onChoose({
                              roomId: room.id,
                              first: index,
                              nights: 1,
                              // A click with no pointer behind it is Enter or Space.
                              viaKeyboard: event.detail === 0,
                            });
                          }}
                          className={`group flex scroll-mx-24 scroll-mt-24 scroll-mb-52 cursor-cell items-center justify-center sm:scroll-mb-32 transition-colors hover:bg-lagoon/10 focus-ring focus-visible:bg-lagoon/10 ${cellClass}`}
                        >
                          <span
                            aria-hidden="true"
                            className="text-lg leading-none font-light text-lagoon opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-25"
                          >
                            +
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* The nights being chosen, over the free days. */}
                  {span && (
                    <ChosenSpan
                      first={span.first}
                      nights={span.nights}
                      length={data.days}
                    />
                  )}

                  {/* Nights off sale. */}
                  {blocksHere.map((block) => (
                    <BlockBar
                      key={block.id}
                      block={block}
                      from={data.from}
                      length={data.days}
                      onOpen={onOpenBlock}
                    />
                  ))}

                  {/* The stays, over the days. */}
                  {stays.map((booking) => (
                    <StayBar
                      key={booking.id}
                      booking={booking}
                      from={data.from}
                      length={data.days}
                      today={data.today}
                      lifted={shadow?.booking.id === booking.id}
                      onOpen={(stay) => {
                        if (!stayDragged.current) onOpen(stay);
                      }}
                      onDragStart={mayBook ? startStayDrag : undefined}
                    />
                  ))}

                  {/* Where the stay in hand would land. */}
                  {shadow?.plan.roomId === room.id &&
                    (() => {
                      const place = placeBar(shadow.plan, data.from, data.days);
                      if (!place) return null;
                      const nights = daysBetween(
                        shadow.plan.arrival,
                        shadow.plan.departure,
                      );
                      return (
                        <StayShadow
                          left={place.left}
                          width={place.width}
                          clash={shadowClash !== null}
                          label={
                            shadowClash
                              ? `Clashes with ${shadowClash}`
                              : `${stayRange(shadow.plan.arrival, shadow.plan.departure)} · ${nights} ${nights === 1 ? "night" : "nights"}`
                          }
                        />
                      );
                    })()}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {moreRight && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-px right-px w-10 rounded-r-2xl bg-gradient-to-l from-porcelain to-transparent"
        />
      )}
    </div>
  );
}

/** Each room's free nights in view: not past, not a stay's, not blocked. */
function takenFree(data: CalendarData) {
  return freeNights(
    data.rooms.map((room) => room.id),
    [...data.bookings, ...data.blocks.map(blockAsStay)],
    data.from,
    data.days,
    data.today,
  );
}

/** The chosen nights, drawn as whole days behind the bars. */
function ChosenSpan({
  first,
  nights,
  length,
}: {
  first: number;
  nights: number;
  length: number;
}) {
  const shown = Math.min(nights, length - first);
  return (
    <div
      aria-hidden="true"
      style={{
        left: `${(first / length) * 100}%`,
        width: `${(shown / length) * 100}%`,
      }}
      className={`pointer-events-none absolute inset-y-1 z-[5] flex items-end justify-center rounded-lg bg-lagoon/15 pb-0.5 ring-2 ring-lagoon ring-inset ${
        nights > shown ? "rounded-r-none" : ""
      }`}
    >
      <span className="rounded-full bg-lagoon px-1.5 text-[0.625rem] leading-4 font-semibold whitespace-nowrap text-porcelain">
        {nights} {nights === 1 ? "night" : "nights"}
        {nights > shown ? " ›" : ""}
      </span>
    </div>
  );
}

/** A block: striped and grey, so it never reads as a guest. */
function BlockBar({
  block,
  from,
  length,
  onOpen,
}: {
  block: RoomBlock;
  from: string;
  length: number;
  onOpen: (block: RoomBlock) => void;
}) {
  const placement = placeBar(blockAsStay(block), from, length);
  if (!placement) return null;

  const label =
    `${block.roomName} blocked, ${BLOCK_REASON_LABEL[block.reason]}` +
    (block.note ? `: ${block.note}` : "") +
    `, ${formatStayDate(block.start, { year: false })} to ${formatStayDate(block.end, { year: false })}, ` +
    `${block.nights} ${block.nights === 1 ? "night" : "nights"}`;

  return (
    <button
      type="button"
      onClick={() => onOpen(block)}
      aria-label={label}
      title={label}
      style={{
        left: `calc(${placement.left * 100}% + 2px)`,
        width: `calc(${placement.width * 100}% - 4px)`,
      }}
      className={`absolute top-2.5 bottom-2.5 z-10 flex min-w-0 items-center gap-1.5 overflow-hidden border border-ink/25 sm:top-3 sm:bottom-3 sm:px-2.5 sm:text-sm bg-[repeating-linear-gradient(135deg,rgba(21,41,44,0.07)_0_6px,rgba(21,41,44,0.13)_6px_12px)] px-2 text-left text-xs font-semibold text-ink-soft shadow-sm transition-[transform,box-shadow] hover:z-20 hover:-translate-y-px hover:shadow-md focus-ring ${
        placement.clippedStart ? "rounded-l-none border-l-0" : "rounded-l-lg"
      } ${placement.clippedEnd ? "rounded-r-none border-r-0" : "rounded-r-lg"}`}
    >
      {placement.clippedStart && <span aria-hidden="true">‹</span>}
      <WrenchIcon />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate">{blockTitle(block)}</span>
        <span className="hidden truncate text-xs font-normal opacity-80 sm:block">
          {block.nights} {block.nights === 1 ? "night" : "nights"}
          {block.note && ` · ${BLOCK_REASON_LABEL[block.reason]}`}
        </span>
      </span>
      {placement.clippedEnd && (
        <span aria-hidden="true" className="ml-auto pl-0.5">
          ›
        </span>
      )}
    </button>
  );
}

/** The bar for the chosen nights, worked out from what is on screen. */
function ChosenBar({
  data,
  businessId,
  chosen,
  onChange,
  onBlock,
  onClear,
}: {
  data: CalendarData;
  businessId: string;
  chosen: Chosen;
  onChange: (chosen: Chosen) => void;
  onBlock: (roomId: string, start: string, end: string) => void;
  onClear: () => void;
}) {
  const room = data.rooms.find((entry) => entry.id === chosen.roomId);
  const freeHere = takenFree(data).get(chosen.roomId);
  // The nights were taken while they sat chosen (a refresh brought a new
  // stay): let them go rather than offer what would be refused.
  if (!room || !freeHere?.has(chosen.first)) return null;

  const maxNights = longestFrom(freeHere, chosen.first, data.days);
  const nights = Math.min(chosen.nights, maxNights);
  const arrival = addDays(data.from, chosen.first);
  const departure = addDays(arrival, nights);

  return (
    <SelectionBar
      roomName={room.name}
      arrival={arrival}
      nights={nights}
      maxNights={maxNights}
      bookHref={newBookingHref(businessId, room.id, arrival, departure)}
      focusOnShow={chosen.viaKeyboard}
      onNights={(next) =>
        onChange({ ...chosen, nights: next, viaKeyboard: false })
      }
      onBlock={() => onBlock(room.id, arrival, departure)}
      onClear={onClear}
    />
  );
}

function StayBar({
  booking,
  from,
  length,
  today,
  lifted,
  onOpen,
  onDragStart,
}: {
  booking: Booking;
  from: string;
  length: number;
  today: string;
  /** Being dragged, or waiting for a yes to move: drawn faintly. */
  lifted: boolean;
  onOpen: (booking: Booking) => void;
  /** Given when the stay may be changed by the person looking. */
  onDragStart?: (
    event: React.PointerEvent<HTMLButtonElement>,
    booking: Booking,
    mode: DragMode,
  ) => void;
}) {
  const placement = placeBar(booking, from, length);
  if (!placement) return null;

  const rules = onDragStart ? stayChanges(booking, today) : null;
  const movable = rules !== null && (rules.dates || rules.room);
  const startHandle = rules?.start === true && !placement.clippedStart;
  const endHandle = rules?.end === true && !placement.clippedEnd;

  const state = stayState(booking, today);
  const direct = booking.source === "DIRECT";
  const label =
    `${booking.guestName}, ${booking.roomName}, ` +
    `${formatStayDate(booking.arrival, { year: false })} to ${formatStayDate(booking.departure, { year: false })}, ` +
    `${booking.nights} ${booking.nights === 1 ? "night" : "nights"}, ` +
    `${sourceLabel(booking.source)}, ${STATE_LABEL[state]}`;

  return (
    <button
      type="button"
      data-stay={booking.id}
      onClick={() => onOpen(booking)}
      onPointerDown={(event) => {
        if (!onDragStart || !rules) return;
        const edge = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-edge]",
        )?.dataset.edge as DragMode | undefined;
        if (edge) onDragStart(event, booking, edge);
        else if (movable) onDragStart(event, booking, "move");
      }}
      aria-label={label}
      title={
        movable
          ? `${label}. Drag to move${startHandle || endHandle ? ", or drag an end to change the dates" : ""}.`
          : label
      }
      style={{
        left: `calc(${placement.left * 100}% + 2px)`,
        width: `calc(${placement.width * 100}% - 4px)`,
      }}
      className={`group/stay absolute top-2.5 bottom-2.5 z-10 flex min-w-0 items-center gap-1.5 overflow-hidden border px-2 text-left text-xs font-semibold shadow-sm sm:top-3 sm:bottom-3 sm:px-2.5 sm:text-sm transition-[transform,box-shadow,opacity] hover:z-20 hover:-translate-y-px hover:shadow-md focus-ring ${barClass(
        state,
        direct,
      )} ${placement.clippedStart ? "rounded-l-none border-l-0" : "rounded-l-lg"} ${
        placement.clippedEnd ? "rounded-r-none border-r-0" : "rounded-r-lg"
      } ${movable ? "cursor-grab active:cursor-grabbing" : ""} ${lifted ? "pointer-events-none opacity-40" : ""}`}
    >
      {startHandle && <DragEdge side="start" />}
      {endHandle && <DragEdge side="end" />}
      {placement.clippedStart && <span aria-hidden="true">‹</span>}
      {state === "in-house" && (
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="size-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M3.5 8.5l3 3 6-6.5" />
        </svg>
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate">{booking.guestName}</span>
        <span className="hidden truncate text-xs font-normal opacity-75 sm:block">
          {booking.nights} {booking.nights === 1 ? "night" : "nights"}
          {!direct && ` · ${sourceLabel(booking.source)}`}
        </span>
      </span>
      {placement.clippedEnd && (
        <span aria-hidden="true" className="ml-auto pl-0.5">
          ›
        </span>
      )}
    </button>
  );
}

/** A grip on a stay's end: drag it to change that date. Mouse only. */
function DragEdge({ side }: { side: "start" | "end" }) {
  return (
    <span
      aria-hidden="true"
      data-edge={side}
      className={`absolute inset-y-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center pointer-coarse:hidden ${
        side === "start" ? "left-0" : "right-0"
      }`}
    >
      <span className="h-1/2 w-[3px] rounded-full bg-current opacity-0 transition-opacity group-hover/stay:opacity-40" />
    </span>
  );
}

function CalendarSkeleton({ length }: { length: number }) {
  return (
    <div
      role="status"
      aria-label="Loading the calendar…"
      className="overflow-hidden rounded-2xl border border-sand-deep/80 bg-porcelain"
    >
      <div className="h-[4.25rem] border-b border-sand-deep bg-sand-soft/40 sm:h-[4.75rem]" />
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          className="flex h-16 items-center gap-3 border-b border-sand-deep/60 px-3 last:border-b-0 sm:h-20 lg:h-[5.5rem]"
        >
          <div className="h-3.5 w-20 animate-pulse rounded bg-sand-deep/70" />
          <div
            className="h-9 animate-pulse rounded-lg bg-sand-soft"
            style={{
              marginLeft: `${(row * 13 + 5) % 30}%`,
              width: `${Math.min(18 + row * 9, 45) * (14 / Math.max(length, 7))}%`,
            }}
          />
        </div>
      ))}
    </div>
  );
}

function Legend({ mayBook }: { mayBook: boolean }) {
  const entries: { label: string; className: string }[] = [
    { label: "Direct", className: barClass("upcoming", true) },
    {
      label: "Airbnb, Booking.com & others",
      className: barClass("upcoming", false),
    },
    { label: STATE_LABEL["in-house"], className: barClass("in-house", true) },
    { label: STATE_LABEL["no-show"], className: barClass("no-show", true) },
    { label: STATE_LABEL.departed, className: barClass("departed", true) },
    {
      label: "Blocked",
      className:
        "border-ink/25 bg-[repeating-linear-gradient(135deg,rgba(21,41,44,0.07)_0_3px,rgba(21,41,44,0.16)_3px_6px)]",
    },
  ];

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-ink-soft">
      {entries.map((entry) => (
        <span key={entry.label} className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`h-3 w-6 rounded border ${entry.className}`}
          />
          {entry.label}
        </span>
      ))}
      {mayBook && (
        <span className="inline-flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-3 w-6 items-center justify-center rounded border border-dashed border-lagoon/40 text-[0.625rem] leading-none text-lagoon"
          >
            +
          </span>
          Free night: press or drag to book or block
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One stay
// ---------------------------------------------------------------------------

type StayAction = "check-in" | "check-out" | "bill" | "whatsapp" | "edit";

function StaySheet({
  businessId,
  booking,
  today,
  mayCancel,
  mayChange,
  onClose,
  onAction,
  onCancelled,
}: {
  businessId: string;
  booking: Booking;
  today: string;
  mayCancel: boolean;
  mayChange: boolean;
  onClose: () => void;
  onAction: (action: StayAction) => void;
  onCancelled: () => void;
}) {
  const titleId = useId();
  const state = stayState(booking, today);
  const checkedIn = booking.checkedInAt !== null;
  const checkedOut = booking.checkedOutAt !== null;
  // The same windows the bookings list uses, so nothing here is offered only
  // to be refused.
  //
  // A stay that is over is the Owner's alone: checking it in records a past
  // stay after the fact, and cancelling it removes one entered by mistake or
  // a guest who never came.
  const { role } = useWorkspace();
  const owner = role === "OWNER";
  const ended = booking.departure <= today;
  const mayCheckIn =
    !checkedIn && booking.arrival <= today && (!ended || owner);
  const cancellable =
    mayCancel && !booking.imported && !checkedIn && (!ended || owner);
  const changeable = mayChange && stayChanges(booking, today) !== null;

  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function cancel() {
    setCancelling(true);
    setFailure(null);
    const result = await api.cancelBooking(businessId, booking.id);
    setCancelling(false);
    if (result.ok) {
      onCancelled();
      return;
    }
    setFailure(friendly(result as ApiFailure, "cancel-booking"));
  }

  const stateTone: Record<StayState, string> = {
    "in-house": "bg-lagoon/10 text-lagoon",
    departed: "bg-ink/8 text-ink-soft",
    "no-show": "bg-rust/10 text-rust",
    upcoming: "bg-sand-soft text-ink",
  };

  return (
    <Sheet
      eyebrow="Stay"
      title={booking.guestName}
      titleId={titleId}
      onClose={onClose}
      width="max-w-md"
      header={
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${stateTone[state]}`}
          >
            {STATE_LABEL[state]}
          </span>
          <span className="rounded-full bg-sand-soft px-2.5 py-1 text-xs font-medium text-ink">
            {sourceLabel(booking.source)}
            {booking.imported && " · synced"}
          </span>
        </div>
      }
    >
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 text-sm">
          <dt className="text-ink-soft">Room</dt>
          <dd className="font-medium text-ink break-anywhere">
            {booking.roomName}
          </dd>
          <dt className="text-ink-soft">Arrives</dt>
          <dd className="text-ink">{formatStayDate(booking.arrival)}</dd>
          <dt className="text-ink-soft">Leaves</dt>
          <dd className="text-ink">{formatStayDate(booking.departure)}</dd>
          <dt className="text-ink-soft">Stay</dt>
          <dd className="text-ink">
            {booking.nights} {booking.nights === 1 ? "night" : "nights"}
          </dd>
          {booking.channelReference && (
            <>
              <dt className="text-ink-soft">Confirmation</dt>
              <dd className="text-ink break-anywhere">
                {booking.channelReference}
              </dd>
            </>
          )}
          {booking.guestPhone && (
            <>
              <dt className="text-ink-soft">WhatsApp</dt>
              <dd className="text-ink">{booking.guestPhone}</dd>
            </>
          )}
        </dl>

        {state === "no-show" && (
          <div className="mt-5">
            <Notice tone="attention" title="Not checked in yet">
              This guest was due on{" "}
              {formatStayDate(booking.arrival, { year: false })}.{" "}
              {!ended
                ? "Check them in when they arrive."
                : mayCheckIn
                  ? "Their stay is over without a check-in. If they did stay, record it: check them in, then settle the bill and check them out. If they never came, cancel the booking."
                  : "Their stay is over without a check-in."}
            </Notice>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2.5">
          {mayCheckIn && (
            <ActionRow primary onClick={() => onAction("check-in")}>
              Check in guest
            </ActionRow>
          )}
          {checkedIn && !checkedOut && (
            <ActionRow
              primary={booking.departure <= today}
              onClick={() => onAction("check-out")}
            >
              Check out guest
            </ActionRow>
          )}
          {checkedOut && (
            <ActionRow onClick={() => onAction("check-out")}>
              Check-out details
            </ActionRow>
          )}
          {checkedIn && (
            <ActionRow onClick={() => onAction("check-in")}>
              Guest details
            </ActionRow>
          )}
          {changeable && (
            <ActionRow onClick={() => onAction("edit")}>
              <CalendarEditIcon />
              Change dates or room
            </ActionRow>
          )}
          <ActionRow onClick={() => onAction("bill")}>Bill</ActionRow>
          <ActionRow onClick={() => onAction("whatsapp")}>
            <WhatsAppIcon className="size-4 text-[#1f8f4e]" />
            WhatsApp guest
          </ActionRow>
        </div>

        {cancellable && (
          <div className="mt-8 border-t border-sand-deep pt-5">
            {!confirming ? (
              <button
                type="button"
                onClick={() => {
                  setFailure(null);
                  setConfirming(true);
                }}
                className="text-sm font-medium text-rust underline-offset-4 hover:underline focus-ring rounded"
              >
                Cancel this booking
              </button>
            ) : (
              <div className="rounded-xl border border-rust/25 bg-rust/5 px-4 py-3.5">
                <p className="text-sm leading-relaxed text-ink">
                  Cancel{" "}
                  <strong className="font-semibold">{booking.guestName}</strong>
                  &rsquo;s stay in {booking.roomName}? The room becomes free for
                  those nights.
                </p>
                {failure && (
                  <p
                    role="alert"
                    className="mt-1.5 text-sm font-medium text-rust"
                  >
                    {failure}
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <SmallButton
                    tone="danger"
                    pending={cancelling}
                    onClick={() => void cancel()}
                  >
                    Cancel booking
                  </SmallButton>
                  <SmallButton
                    disabled={cancelling}
                    onClick={() => setConfirming(false)}
                  >
                    Keep
                  </SmallButton>
                </div>
              </div>
            )}
          </div>
        )}

        {booking.imported && !checkedIn && (
          <p className="mt-8 border-t border-sand-deep pt-5 text-xs leading-relaxed text-ink-soft">
            This stay came from {sourceLabel(booking.source)}&rsquo;s calendar.
            Cancel it there, and the next sync takes it off.
          </p>
        )}
      </div>
    </Sheet>
  );
}

function CalendarEditIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="size-4 text-lagoon"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4.5" width="14" height="12" rx="2" />
      <path d="M3 8.5h14M7 3v3M13 3v3M8 12.5h4M10.5 10.5l2 2-2 2" />
    </svg>
  );
}

function ActionRow({
  children,
  onClick,
  primary = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex min-h-12 w-full items-center justify-between gap-2 rounded-xl px-4 text-sm font-semibold transition-colors focus-ring ${
        primary
          ? "bg-lagoon text-porcelain hover:bg-lagoon-dark"
          : "border border-sand-deep bg-porcelain text-ink hover:bg-sand-soft"
      }`}
    >
      <span className="inline-flex items-center gap-2">{children}</span>
      <svg
        viewBox="0 0 20 20"
        aria-hidden="true"
        className="size-4 opacity-60"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7.5 4.5 13 10l-5.5 5.5" />
      </svg>
    </button>
  );
}
