"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Sheet } from "../../components/sheet";
import { Button, Field, Notice } from "../../components/ui";
import { api, type BillRepriced, type Booking, type Room } from "@/lib/api";
import { addDays, daysBetween, isIsoDate, stayChanges } from "@/lib/calendar";
import {
  formatStayDate,
  friendly,
  type ApiFailure,
} from "@/lib/messages";

/**
 * Changing a stay from a form: its dates, its room, the name it is under.
 *
 * The rooms are listed with what they are on the new dates - free, or taken -
 * read again as the dates change, leaving this stay out so its own room is
 * not shown as taken by itself. The list is advice; the API decides, and a
 * refusal is shown at the top in its own words while everything typed stays.
 */

/** The answer for one pair of dates: the rooms free then, or a failure. */
type FreeAnswer = { dates: string; rooms: Set<string> | "failed" };

const nightsText = (nights: number) =>
  `${nights} ${nights === 1 ? "night" : "nights"}`;

/** "departure: must be …" from the API, as that field's own sentence. */
function fieldFromApi(
  message: string | undefined,
): Partial<Record<"arrival" | "departure" | "guestName" | "room", string>> | null {
  const match = /^(roomId|arrival|departure|guestName): (.+)$/.exec(message ?? "");
  if (!match) return null;
  const field = match[1] === "roomId" ? "room" : (match[1] as "arrival");
  const text = match[2];
  return { [field]: `${text[0].toUpperCase()}${text.slice(1)}.` };
}

export function EditStaySheet({
  businessId,
  booking,
  today,
  onClose,
  onSaved,
}: {
  businessId: string;
  booking: Booking;
  today: string;
  onClose: () => void;
  /** Saved: the stay as it now is, and whether its bill wants a look. */
  onSaved: (
    booking: Booking,
    billNeedsReview: boolean,
    billRepriced: BillRepriced | null,
  ) => void;
}) {
  const titleId = useId();
  const formId = useId();
  const rules = stayChanges(booking, today);
  const arrivalFixed = !rules?.dates;

  const [guestName, setGuestName] = useState(booking.guestName);
  const [arrival, setArrival] = useState(booking.arrival);
  const [departure, setDeparture] = useState(booking.departure);
  const [roomId, setRoomId] = useState(booking.roomId);
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [answer, setAnswer] = useState<FreeAnswer | null>(null);
  const [problems, setProblems] = useState<
    Partial<Record<"arrival" | "departure" | "guestName" | "room", string>>
  >({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Every room of the villa, once.
  useEffect(() => {
    let live = true;
    void api.workspaceRooms(businessId).then((result) => {
      if (live && result.ok) setRooms(result.data.rooms);
    });
    return () => {
      live = false;
    };
  }, [businessId]);

  // Which rooms are free on the dates in the form, newest answer only.
  const datesValid =
    isIsoDate(arrival) && isIsoDate(departure) && departure > arrival;
  const sequence = useRef(0);
  const [recheck, setRecheck] = useState(0);
  const dates = `${arrival}/${departure}`;
  useEffect(() => {
    if (!datesValid) return;
    const id = ++sequence.current;
    const timer = window.setTimeout(() => {
      void api
        .availability(businessId, arrival, departure, booking.id)
        .then((result) => {
          if (id !== sequence.current) return;
          setAnswer({
            dates: `${arrival}/${departure}`,
            rooms: result.ok
              ? new Set(result.data.rooms.map((room) => room.id))
              : "failed",
          });
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [businessId, booking.id, arrival, departure, datesValid, recheck]);
  // An answer for other dates is no answer: the list says it is checking
  // rather than show what was free on the dates before.
  const free: Set<string> | "checking" | "failed" =
    answer && answer.dates === dates ? answer.rooms : "checking";

  const nights = datesValid ? daysBetween(arrival, departure) : null;
  const changed =
    guestName.trim() !== booking.guestName ||
    arrival !== booking.arrival ||
    departure !== booking.departure ||
    roomId !== booking.roomId;
  const chosenTaken = free instanceof Set && !free.has(roomId);

  function touched() {
    setRefusal(null);
  }

  function check() {
    const found: typeof problems = {};
    if (!guestName.trim()) found.guestName = "Enter the name the stay is under.";
    else if (guestName.trim().length > 80) found.guestName = "Use at most 80 characters.";
    if (!isIsoDate(arrival)) found.arrival = "Choose the arrival date.";
    else if (!arrivalFixed && arrival !== booking.arrival && arrival < today)
      found.arrival = "That day has passed. Choose today or later.";
    if (!isIsoDate(departure)) found.departure = "Choose the departure date.";
    else if (isIsoDate(arrival) && departure <= arrival)
      found.departure = "Leave at least one night after arriving.";
    else if (departure !== booking.departure && departure < today)
      found.departure = "That day has passed.";
    if (chosenTaken)
      found.room = "This room is taken on those dates. Choose a free one, or change the dates.";
    return found;
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !changed) return;
    const found = check();
    setProblems(found);
    setRefusal(null);
    if (Object.keys(found).length > 0) {
      const first = Object.keys(found)[0];
      document.getElementById(`${formId}-${first}`)?.focus();
      return;
    }

    setSaving(true);
    const body: Parameters<typeof api.changeBooking>[2] = {};
    if (roomId !== booking.roomId) body.roomId = roomId;
    if (arrival !== booking.arrival) body.arrival = arrival;
    if (departure !== booking.departure) body.departure = departure;
    if (guestName.trim() !== booking.guestName) body.guestName = guestName.trim();
    const result = await api.changeBooking(businessId, booking.id, body);
    setSaving(false);

    if (result.ok) {
      onSaved(
        result.data.booking,
        result.data.billNeedsReview,
        result.data.billRepriced,
      );
      return;
    }
    const failure = result as ApiFailure;
    const onField = failure.status === 400 ? fieldFromApi(failure.error) : null;
    if (onField) {
      setProblems(onField);
      return;
    }
    setRefusal(friendly(failure, "change-booking"));
    // A clash means what was read is out of date: read the rooms again.
    if (failure.status === 409) setRecheck((count) => count + 1);
  }

  return (
    <Sheet
      eyebrow="Change stay"
      title={booking.guestName}
      titleId={titleId}
      onClose={onClose}
      width="max-w-lg"
      header={
        <p className="mt-2 text-sm text-ink-soft">
          Now {booking.roomName} · {formatStayDate(booking.arrival, { year: false })} →{" "}
          {formatStayDate(booking.departure, { year: false })} ·{" "}
          {nightsText(booking.nights)}
        </p>
      }
    >
      <form
        noValidate
        onSubmit={(event) => void save(event)}
        className="flex flex-1 flex-col overflow-hidden"
      >
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {refusal && (
            <Notice tone="error" title="The stay was not changed">
              {refusal}
            </Notice>
          )}

          <Field
            id={`${formId}-guestName`}
            label="Guest name"
            value={guestName}
            maxLength={100}
            error={problems.guestName}
            onChange={(event) => {
              setGuestName(event.target.value);
              touched();
            }}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={`${formId}-arrival`}
              label="Arrival"
              type="date"
              value={arrival}
              min={arrivalFixed ? undefined : today}
              disabled={arrivalFixed}
              error={problems.arrival}
              hint={arrivalFixed ? "Checked in: the arrival stays." : undefined}
              onChange={(event) => {
                const next = event.target.value;
                setArrival(next);
                // Keep the length when the arrival moves past the departure.
                if (isIsoDate(next) && isIsoDate(departure) && departure <= next) {
                  setDeparture(addDays(next, nights ?? 1));
                }
                touched();
              }}
            />
            <Field
              id={`${formId}-departure`}
              label="Departure"
              type="date"
              value={departure}
              min={isIsoDate(arrival) ? addDays(arrival, 1) : today}
              error={problems.departure}
              hint={nights !== null && !problems.departure ? nightsText(nights) : undefined}
              onChange={(event) => {
                setDeparture(event.target.value);
                touched();
              }}
            />
          </div>

          <fieldset id={`${formId}-room`} tabIndex={-1} className="outline-none">
            <legend className="text-sm font-medium text-ink">Room</legend>
            <p aria-live="polite" className="mt-1 min-h-5 text-xs text-ink-soft">
              {!datesValid
                ? "Choose the dates to see which rooms are free."
                : free === "checking"
                  ? "Checking which rooms are free on those dates…"
                  : free === "failed"
                    ? "We could not check which rooms are free. You can still save; the stay is checked then."
                    : "Free rooms on those dates can be chosen."}
            </p>
            {problems.room && (
              <p role="alert" className="mt-1 text-sm font-medium text-rust">
                {problems.room}
              </p>
            )}
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {(rooms ?? [{ id: booking.roomId, name: booking.roomName } as Room]).map(
                (room) => {
                  const taken = free instanceof Set && !free.has(room.id);
                  const checked = room.id === roomId;
                  return (
                    <label
                      key={room.id}
                      className={`flex min-h-12 items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lagoon ${
                        checked
                          ? taken
                            ? "border-rust bg-rust/5"
                            : "border-lagoon bg-lagoon/8"
                          : taken
                            ? "cursor-not-allowed border-sand-deep/60 bg-sand-soft/40 text-ink-soft"
                            : "cursor-pointer border-sand-deep bg-porcelain hover:bg-sand-soft"
                      }`}
                    >
                      <input
                        type="radio"
                        name={`${formId}-room-choice`}
                        value={room.id}
                        checked={checked}
                        disabled={taken && !checked}
                        onChange={() => {
                          setRoomId(room.id);
                          setProblems((current) => ({ ...current, room: undefined }));
                          touched();
                        }}
                        className="size-4 accent-lagoon"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium break-anywhere">{room.name}</span>
                        <span className="block text-xs text-ink-soft">
                          {room.id === booking.roomId ? "Current room" : ""}
                          {room.id === booking.roomId && free instanceof Set ? " · " : ""}
                          {free instanceof Set ? (taken ? "Taken on these dates" : "Free") : ""}
                        </span>
                      </span>
                    </label>
                  );
                },
              )}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Keep as it is
          </Button>
          <Button type="submit" pending={saving} pendingLabel="Saving…" disabled={!changed}>
            Save changes
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
