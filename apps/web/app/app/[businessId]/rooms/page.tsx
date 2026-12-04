"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  Field,
  InlineLink,
  LoadFailure,
  Notice,
  PageHeader,
  SectionTitle,
  Spinner,
} from "../../../components/ui";
import {
  canManageRooms,
  hasRooms,
  useWorkspace,
} from "../../../components/workspace";
import { api, type Booking, type Room } from "@/lib/api";
import {
  formatStayDate,
  friendly,
  kindOf,
  MAX_ROOM_NAME,
  roomNameProblem,
  type ApiFailure,
} from "@/lib/messages";
import { ChannelsSheet } from "./room-channels";

/**
 * The rooms of this villa.
 *
 * One job per role. An Owner enters the property's rooms and sees them
 * listed; Reception reads the same list and is offered nothing that would be
 * refused. The API enforces both on every request — this page only decides
 * what is worth showing, and an address typed by hand gets the same answer
 * from the server either way.
 *
 * Three states are kept strictly apart, because they call for three different
 * things from the person reading: a list that is still loading, a list that
 * could not be read, and a villa that genuinely has no rooms yet. A failure
 * never collapses into an empty list, and so never becomes a count of zero.
 *
 * A workspace whose property row was never written is not a fourth state and
 * not a dead end: it looks exactly like a villa with no rooms, because the
 * property is created with the first room, in one transaction, when the owner
 * saves. Nothing on this screen writes anything on load or on refresh.
 */

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; rooms: Room[] }
  | { kind: "failed"; message: string; retryable: boolean };

/** What the add-room form is doing, and what it should offer next. */
type AddState =
  | { kind: "idle" }
  | { kind: "saving" }
  /** The connection dropped mid-save; the list is being re-read to find out. */
  | { kind: "reconciling" }
  | { kind: "unconfirmed"; message: string };

export default function RoomsPage() {
  const { businessId, business, role } = useWorkspace();
  const mayAdd = canManageRooms(role);

  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [retrying, setRetrying] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [add, setAdd] = useState<AddState>({ kind: "idle" });
  const [message, setMessage] = useState<{
    tone: "ok" | "bad";
    text: string;
  } | null>(null);

  const nameInput = useRef<HTMLInputElement>(null);

  /** The room whose channel calendars are open in the sheet, if any. */
  const [channelsOpen, setChannelsOpen] = useState<Room | null>(null);
  const closeChannels = useCallback(() => setChannelsOpen(null), []);

  /**
   * Who is in each room tonight, read from the upcoming bookings.
   *
   * A second, separate read on purpose: the rooms are the page, and the
   * occupancy is a layer over it. If this read fails the rooms are still
   * listed, just without their status - never with a status we guessed.
   */
  const [occupancy, setOccupancy] = useState<Occupancy>({ kind: "unknown" });

  const loadOccupancy = useCallback(async () => {
    const result = await api.bookings(businessId);
    if (!result.ok) return { kind: "unknown" } as const;
    return { kind: "ready", today: result.data.today, bookings: result.data.bookings } as const;
  }, [businessId]);

  const saving = add.kind === "saving" || add.kind === "reconciling";
  const villa = hasRooms(business.type);

  /**
   * Reads this workspace's rooms.
   *
   * One request, and it is a read: the property is resolved by the API from
   * this business, so no property id is taken from the URL and nothing is
   * created by looking.
   */
  const load = useCallback(async (): Promise<LoadState> => {
    const result = await api.workspaceRooms(businessId);

    if (result.ok) return { kind: "ready", rooms: result.data.rooms };

    const failure = result as ApiFailure;

    return {
      kind: "failed",
      message: friendly(failure, "rooms"),
      retryable: kindOf(failure) !== "denied",
    };
  }, [businessId]);

  useEffect(() => {
    if (!villa) return;

    // The state is set after the await, and skipped once this screen is gone,
    // so a slow response cannot write over a page that has moved on.
    let cancelled = false;

    void (async () => {
      const [next, stays] = await Promise.all([load(), loadOccupancy()]);
      if (cancelled) return;
      setState(next);
      setOccupancy(stays);
    })();

    return () => {
      cancelled = true;
    };
  }, [load, loadOccupancy, villa]);

  // Opening the form puts the caret in the field, so the next thing the owner
  // does is type a room name rather than hunt for the input.
  useEffect(() => {
    if (formOpen) nameInput.current?.focus();
  }, [formOpen]);

  function retry() {
    setRetrying(true);
    void load()
      .then(setState)
      .finally(() => setRetrying(false));
  }

  /**
   * Adds one room.
   *
   * The typed value is never cleared on a failure: a duplicate name, a
   * rejected rule or a dropped connection all leave it in the field, with the
   * message beside the field it belongs to, so the person edits what they
   * wrote instead of typing it again from memory.
   *
   * A duplicate is the API's answer, not ours — only the database can know
   * what is already taken — so a 409 is shown against the field rather than
   * as a banner at the top of the screen.
   *
   * The dangerous case is a request that leaves the browser and never comes
   * back: the room may well have been written. Rather than invite a second
   * submission straight away, the list is re-read and the name looked for.
   * Sending it again is safe in any case — the property is keyed on the
   * business and the name is held to one per property — so this never leaves
   * two properties or two rooms behind.
   */
  async function submit(raw: string) {
    const problem = roomNameProblem(raw);

    if (problem) {
      setNameError(problem);
      nameInput.current?.focus();
      return;
    }

    const typed = raw.trim();

    setNameError(undefined);
    setMessage(null);
    setAdd({ kind: "saving" });

    const result = await api.addRoom(businessId, typed);

    if (result.ok) {
      setAdd({ kind: "idle" });
      setName("");
      setFormOpen(false);
      setMessage({
        tone: "ok",
        text: `${result.data.room.name} has been added.`,
      });

      const next = await load();
      // A read that fails after a write that worked must not wipe the screen
      // out from under the person: the room was still added.
      if (next.kind === "ready") setState(next);
      return;
    }

    const failure = result as ApiFailure;

    // Already taken at this property. The field is where this belongs, and
    // what was typed stays there to be edited.
    if (failure.status === 409) {
      setAdd({ kind: "idle" });
      setNameError("That name is already used at this property. Try another.");
      nameInput.current?.focus();
      return;
    }

    // A rule the API rejected that we did not catch first.
    if (failure.status === 400) {
      setAdd({ kind: "idle" });
      setNameError(`Use a name of 1 to ${MAX_ROOM_NAME} characters.`);
      nameInput.current?.focus();
      return;
    }

    if (failure.status !== 0) {
      setAdd({ kind: "idle" });
      setMessage({ tone: "bad", text: friendly(failure, "add-room") });
      return;
    }

    // The connection dropped. Find out what actually happened before
    // offering to save again.
    setAdd({ kind: "reconciling" });

    const next = await load();

    if (next.kind !== "ready") {
      setAdd({
        kind: "unconfirmed",
        message:
          "The connection dropped and we could not check whether the room was added. " +
          "Check the list before adding it again.",
      });
      return;
    }

    setState(next);

    const saved = next.rooms.some(
      (room) => room.name.toLowerCase() === typed.toLowerCase(),
    );

    if (saved) {
      setAdd({ kind: "idle" });
      setName("");
      setFormOpen(false);
      setMessage({
        tone: "ok",
        text: `${typed} was added before the connection dropped. It is on the list below.`,
      });
      return;
    }

    setAdd({
      kind: "unconfirmed",
      message:
        "The connection dropped and the room was not added. You can try again.",
    });
  }

  const workspaceHref = `/app/${businessId}`;

  // The one field, shared by the first-room card and the later form.
  //
  // Built as an element rather than a nested component on purpose: a function
  // component declared in here is a new type on every render, so React would
  // tear the form down and rebuild it after each keystroke and the caret
  // would leave the field mid-word.
  const roomForm = (
    <form
      className="flex flex-col gap-4 sm:flex-row sm:items-start"
      onSubmit={(event) => {
        event.preventDefault();
        // Guarded as well as disabled: Enter in the field would otherwise
        // submit a second time while the first is in flight, and two rooms
        // are not what a double press means.
        if (saving) return;
        void submit(name);
      }}
      noValidate
    >
      <div className="min-w-0 flex-1">
        <Field
          ref={nameInput}
          label="Room name or number"
          name="name"
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          maxLength={MAX_ROOM_NAME}
          placeholder="Room 01"
          hint="Whatever your staff call it — “Room 01” or “Ocean Suite”. Each one is used once per property."
          value={name}
          error={nameError}
          onChange={(event) => {
            setName(event.target.value);
            // The message described the old value; it is not about this one
            // until it has been sent.
            if (nameError) setNameError(undefined);
            if (add.kind === "unconfirmed") setAdd({ kind: "idle" });
          }}
        />
      </div>
      <div className="flex shrink-0 gap-2 sm:mt-7">
        <Button
          type="submit"
          pending={saving}
          pendingLabel={add.kind === "reconciling" ? "Checking…" : "Adding…"}
        >
          {add.kind === "unconfirmed" ? "Try again" : "Add room"}
        </Button>
        {formOpen && (
          <Button
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => {
              setFormOpen(false);
              setName("");
              setNameError(undefined);
              setAdd({ kind: "idle" });
            }}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );

  const unconfirmed =
    add.kind === "unconfirmed" ? (
      <div className="mt-4">
        <Notice tone="attention" title="We could not confirm that room">
          {add.message}
        </Notice>
      </div>
    ) : null;

  // A restaurant workspace keeps to its own features. Not a failure and not
  // an empty list of rooms, so it is said plainly and once.
  if (!villa) {
    return (
      <>
        <PageHeader title="Rooms" />
        <Notice tone="calm" title="This workspace does not have rooms">
          Rooms belong to a villa. This workspace is a restaurant.
        </Notice>
        <div>
          <ButtonLink href={workspaceHref} variant="secondary">
            Back to the overview
          </ButtonLink>
        </div>
      </>
    );
  }

  if (state.kind === "loading") {
    return <Spinner label="Loading your rooms…" />;
  }

  // Nothing is known about the rooms, so there is no count beside the title
  // and no form: a figure here would be one we invented, and a form would
  // offer a save against a list we could not read.
  if (state.kind === "failed") {
    return (
      <>
        <PageHeader title="Rooms" />
        <LoadFailure
          title="Couldn’t load rooms"
          onRetry={state.retryable ? retry : undefined}
          retrying={retrying}
          retryLabel="Retry"
        >
          {state.message}
        </LoadFailure>
      </>
    );
  }

  const { rooms } = state;
  const empty = rooms.length === 0;

  return (
    <>
      <PageHeader
        title="Rooms"
        meta={empty ? undefined : countLabel(rooms.length)}
        action={
          // An empty villa carries its one action inside the first-room card
          // below, beside the sentence that explains it.
          mayAdd && !empty ? (
            <Button
              onClick={() => {
                setFormOpen((open) => !open);
                setNameError(undefined);
                setAdd({ kind: "idle" });
              }}
              aria-expanded={formOpen}
              disabled={saving}
            >
              Add room
            </Button>
          ) : undefined
        }
      />

      {/* The first room of a villa that has none: the field is on the screen
          rather than behind a button, because entering it is the only thing
          there is to do here. */}
      {empty && mayAdd && (
        <Card>
          <SectionTitle hint="Rooms are what bookings and breakfast orders hang off, so this is the first thing to set up. Add them one at a time — you can add the rest whenever you like.">
            Add your first room
          </SectionTitle>
          <div className="mt-5">{roomForm}</div>
          {unconfirmed}
        </Card>
      )}

      {/* Reception, on a villa with no rooms yet: nothing to read and nothing
          offered that would be refused. */}
      {empty && !mayAdd && (
        <EmptyState title="No rooms yet">
          Once your owner adds the rooms, they will appear on this list.
        </EmptyState>
      )}

      {!empty && formOpen && mayAdd && (
        <Card>
          {roomForm}
          {unconfirmed}
        </Card>
      )}

      {/* Announced, because on a phone the room that was added may be well
          below the fold. */}
      <div aria-live="polite" className="empty:hidden">
        {message && (
          <Notice tone={message.tone === "ok" ? "calm" : "error"}>
            {message.text}
          </Notice>
        )}
      </div>

      {!empty && occupancy.kind === "ready" && (
        <TonightStrip rooms={rooms} occupancy={occupancy} />
      )}

      {!empty && (
        <ul
          aria-label="Rooms"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
        >
          {rooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              status={occupancy.kind === "ready" ? statusOf(room.id, occupancy) : null}
              onChannels={mayAdd ? () => setChannelsOpen(room) : undefined}
            />
          ))}

          {/* The next room, where the next room would go. */}
          {mayAdd && !formOpen && (
            <li>
              <button
                type="button"
                onClick={() => {
                  setFormOpen(true);
                  setNameError(undefined);
                  setAdd({ kind: "idle" });
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="flex h-full min-h-[11.5rem] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-sand-deep text-ink-soft transition-colors hover:border-lagoon/50 hover:bg-porcelain/60 hover:text-lagoon focus-ring"
              >
                <span
                  aria-hidden="true"
                  className="grid size-10 place-items-center rounded-full border border-current/30 text-xl leading-none"
                >
                  +
                </span>
                <span className="text-sm font-medium">Add a room</span>
              </button>
            </li>
          )}
        </ul>
      )}

      {channelsOpen && (
        <ChannelsSheet
          businessId={businessId}
          roomId={channelsOpen.id}
          roomName={channelsOpen.name}
          onClose={closeChannels}
        />
      )}

      {!mayAdd && !empty && (
        <p className="text-sm leading-relaxed text-ink-soft">
          Rooms are added by the owner.{" "}
          <InlineLink href={workspaceHref}>Back to the overview</InlineLink>
        </p>
      )}
    </>
  );
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "room" : "rooms"}`;
}

type Occupancy =
  | { kind: "unknown" }
  | { kind: "ready"; today: string; bookings: Booking[] };

/**
 * One room tonight.
 *
 * Measured against the property's own today, which the API sends with the
 * bookings, so a laptop with a wrong clock cannot show a guest in the wrong
 * room. A stay arriving today is not "in house" yet; a stay checking out
 * today has already stopped being upcoming, so the room reads as free.
 */
type RoomStatus =
  | { kind: "in-house"; booking: Booking }
  | { kind: "arriving"; booking: Booking }
  | { kind: "free"; next: Booking | null };

function statusOf(
  roomId: string,
  occupancy: Extract<Occupancy, { kind: "ready" }>,
): RoomStatus {
  const { today } = occupancy;
  // The list comes soonest first, so the first match is the one that counts.
  const stays = occupancy.bookings.filter((booking) => booking.roomId === roomId);

  const current = stays.find(
    (booking) => booking.arrival <= today && booking.departure > today,
  );
  if (current) {
    return current.arrival === today
      ? { kind: "arriving", booking: current }
      : { kind: "in-house", booking: current };
  }

  return { kind: "free", next: stays.find((booking) => booking.arrival > today) ?? null };
}

/** Tonight across the villa, in three numbers. */
function TonightStrip({
  rooms,
  occupancy,
}: {
  rooms: Room[];
  occupancy: Extract<Occupancy, { kind: "ready" }>;
}) {
  const statuses = rooms.map((room) => statusOf(room.id, occupancy));
  const count = (kind: RoomStatus["kind"]) =>
    statuses.filter((status) => status.kind === kind).length;

  const items = [
    { label: "In house", value: count("in-house"), dot: "bg-lagoon" },
    { label: "Arriving today", value: count("arriving"), dot: "bg-apricot" },
    { label: "Free tonight", value: count("free"), dot: "bg-sand-deep" },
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
 * The short mark at the head of a card: the room's number when its name has
 * one ("Room 03" is 03), otherwise the initials of its first two words.
 */
function monogram(name: string): string {
  const numbers = name.match(/\d+/g);
  if (numbers) return numbers[numbers.length - 1].slice(-3);

  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((word) => [...word][0] ?? "")
    .join("")
    .toUpperCase();
}

const PILL = {
  "in-house": { label: "In house", className: "bg-lagoon/10 text-lagoon", dot: "bg-lagoon" },
  arriving: { label: "Arriving today", className: "bg-apricot/25 text-ink", dot: "bg-apricot" },
  free: { label: "Free tonight", className: "bg-sand-soft text-ink-soft", dot: "bg-ink-soft/50" },
} as const;

function RoomCard({
  room,
  status,
  onChannels,
}: {
  room: Room;
  /** Null when the bookings could not be read: no status is shown at all. */
  status: RoomStatus | null;
  /** Owner only. */
  onChannels?: () => void;
}) {
  const pill = status ? PILL[status.kind] : null;

  return (
    <li className="group flex min-w-0 flex-col rounded-2xl border border-sand-deep/70 bg-porcelain p-5 transition-[border-color,box-shadow] duration-200 hover:border-lagoon/30 hover:shadow-[0_10px_30px_-12px_rgba(21,41,44,0.18)]">
      <div className="flex items-start justify-between gap-3">
        <span
          aria-hidden="true"
          className="font-display grid h-12 min-w-12 place-items-center rounded-xl bg-lagoon/[0.07] px-2.5 text-xl text-lagoon transition-colors group-hover:bg-lagoon group-hover:text-porcelain"
        >
          {monogram(room.name)}
        </span>

        {pill && (
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${pill.className}`}
          >
            <span aria-hidden="true" className={`size-1.5 rounded-full ${pill.dot}`} />
            {pill.label}
          </span>
        )}
      </div>

      <h2 className="font-display mt-4 text-xl leading-tight text-ink break-anywhere">
        {room.name}
      </h2>

      {/* What the status means, in the words the desk would use. */}
      <p className="mt-1 min-h-5 text-sm text-ink-soft break-anywhere">
        {status?.kind === "in-house" &&
          `${status.booking.guestName} · until ${formatStayDate(status.booking.departure, { year: false })}`}
        {status?.kind === "arriving" &&
          `${status.booking.guestName} · ${status.booking.nights} ${status.booking.nights === 1 ? "night" : "nights"}`}
        {status?.kind === "free" &&
          (status.next
            ? `Next: ${status.next.guestName}, ${formatStayDate(status.next.arrival, { year: false })}`
            : "No stays booked")}
      </p>

      {onChannels && (
        <div className="mt-auto pt-5">
          <button
            type="button"
            onClick={onChannels}
            className="-mx-2 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-lagoon transition-colors hover:bg-lagoon/[0.06] focus-ring"
          >
            <svg
              viewBox="0 0 20 20"
              aria-hidden="true"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3.5 7.5h10M10.5 4.5l3 3-3 3M16.5 12.5h-10M9.5 15.5l-3-3 3-3" />
            </svg>
            Channel calendars
            <span className="sr-only"> for {room.name}</span>
          </button>
        </div>
      )}
    </li>
  );
}
