"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Sheet } from "../../../components/sheet";
import {
  Button,
  Field,
  Notice,
  SelectField,
  SmallButton,
} from "../../../components/ui";
import {
  api,
  type AvailableRoom,
  type RoomBlock,
  type RoomBlockReason,
} from "@/lib/api";
import {
  addDays,
  BLOCK_NOTE_MAX,
  BLOCK_REASON_LABEL,
  blockFormProblems,
  blockTitle,
  daysBetween,
  isIsoDate,
  type BlockFormProblems,
} from "@/lib/calendar";
import { formatStayDate, friendly, type ApiFailure } from "@/lib/messages";

/**
 * Taking a room off sale, and putting it back, from the calendar.
 *
 * Three pieces: the bar that appears when free nights are chosen, the form
 * that blocks them, and the sheet a block opens to.
 */

const nightsText = (nights: number) =>
  `${nights} ${nights === 1 ? "night" : "nights"}`;

/** "Sat 12 Dec → Tue 15 Dec": the first night and the day free again. */
export function stayRange(start: string, end: string): string {
  return `${formatStayDate(start, { year: false })} → ${formatStayDate(end, { year: false })}`;
}

// ---------------------------------------------------------------------------
// The chosen nights
// ---------------------------------------------------------------------------

/**
 * What to do with the free nights just chosen: book them or block them.
 *
 * Pinned to the bottom of the screen, where a thumb reaches on a phone and
 * where it covers nothing being read on a laptop. The stepper is the way to
 * change the length without a mouse, and on a phone, where dragging scrolls.
 */
export function SelectionBar({
  roomName,
  arrival,
  nights,
  maxNights,
  bookHref,
  focusOnShow,
  onNights,
  onBlock,
  onClear,
}: {
  roomName: string;
  arrival: string;
  nights: number;
  maxNights: number;
  bookHref: string;
  /** Chosen from the keyboard: the bar takes focus so the next key acts on it. */
  focusOnShow: boolean;
  onNights: (nights: number) => void;
  onBlock: () => void;
  onClear: () => void;
}) {
  const departure = addDays(arrival, nights);
  const primary = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (focusOnShow) primary.current?.focus();
  }, [focusOnShow, arrival, roomName]);

  return (
    <div
      role="region"
      aria-label="Chosen nights"
      className="fixed inset-x-3 bottom-3 z-30 mx-auto max-w-3xl pb-[env(safe-area-inset-bottom)] lg:left-[calc(var(--sidebar-width,14rem)+1.5rem)] lg:right-6"
    >
      <div className="flex flex-col gap-3 rounded-2xl border border-lagoon/30 bg-porcelain px-4 py-3 shadow-[0_18px_40px_-12px_rgba(21,41,44,0.45)] sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-sm font-semibold text-ink"
            title={roomName}
          >
            {roomName}
          </p>
          <p className="text-sm text-ink-soft" aria-live="polite">
            {stayRange(arrival, departure)}
            <span className="sr-only">, {nightsText(nights)}</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Nights"
            className="inline-flex items-center rounded-xl border border-sand-deep"
          >
            <StepButton
              label="One night fewer"
              disabled={nights <= 1}
              onClick={() => onNights(nights - 1)}
            >
              <path d="M5 10h10" />
            </StepButton>
            <span className="min-w-[4.75rem] text-center text-sm font-semibold text-ink tabular-nums">
              {nightsText(nights)}
            </span>
            <StepButton
              label="One night more"
              disabled={nights >= maxNights}
              onClick={() => onNights(nights + 1)}
            >
              <path d="M5 10h10M10 5v10" />
            </StepButton>
          </div>

          <button
            type="button"
            onClick={onClear}
            aria-label="Clear the chosen nights"
            title="Clear (Esc)"
            className="ml-auto inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-sand-soft hover:text-ink focus-ring sm:order-last sm:ml-0"
          >
            <svg
              viewBox="0 0 20 20"
              aria-hidden="true"
              className="size-[1.125rem]"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.7}
              strokeLinecap="round"
            >
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            type="button"
            onClick={onBlock}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-sand-deep bg-porcelain px-4 text-sm font-semibold text-ink transition-colors hover:bg-sand-soft focus-ring"
          >
            <WrenchIcon className="size-4" />
            Block
          </button>
          <Link
            ref={primary}
            href={bookHref}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-lagoon px-4 text-sm font-semibold whitespace-nowrap text-porcelain no-underline transition-colors hover:bg-lagoon-dark focus-ring"
          >
            Book {nightsText(nights)}
          </Link>
        </div>
      </div>
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex size-10 items-center justify-center rounded-lg text-ink transition-colors hover:bg-sand-soft focus-ring disabled:cursor-not-allowed disabled:opacity-35"
    >
      <svg
        viewBox="0 0 20 20"
        aria-hidden="true"
        className="size-4"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
      >
        {children}
      </svg>
    </button>
  );
}

export function WrenchIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12.6 3.4a4 4 0 0 0-4.9 5.2l-4.4 4.4a1.6 1.6 0 0 0 2.3 2.3l4.4-4.4a4 4 0 0 0 5.2-4.9l-2.4 2.4-2.2-.6-.6-2.2z" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Blocking nights
// ---------------------------------------------------------------------------

const REASONS: { value: RoomBlockReason; label: string; hint: string }[] = [
  {
    value: "MAINTENANCE",
    label: BLOCK_REASON_LABEL.MAINTENANCE,
    hint: "Repairs, painting, a deep clean",
  },
  {
    value: "OWNER_USE",
    label: BLOCK_REASON_LABEL.OWNER_USE,
    hint: "The owner, family or friends staying",
  },
  { value: "OTHER", label: "Something else", hint: "Say what in the note" },
];

/** "start: a night …" from the API, as the field's own sentence. */
function fieldFromApi(message: string | undefined): BlockFormProblems | null {
  const match = /^(roomId|start|end|note): (.+)$/.exec(message ?? "");
  if (!match) return null;
  const field =
    match[1] === "roomId" ? "room" : (match[1] as keyof BlockFormProblems);
  const text = match[2];
  return { [field]: `${text[0].toUpperCase()}${text.slice(1)}.` };
}

export function BlockSheet({
  businessId,
  rooms,
  today,
  initial,
  onClose,
  onSaved,
}: {
  businessId: string;
  rooms: AvailableRoom[];
  today: string;
  initial: { roomId: string; start: string; end: string };
  onClose: () => void;
  onSaved: (block: RoomBlock) => void;
}) {
  const titleId = useId();
  const formId = useId();
  const [roomId, setRoomId] = useState(initial.roomId);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [reason, setReason] = useState<RoomBlockReason>("MAINTENANCE");
  const [note, setNote] = useState("");
  const [problems, setProblems] = useState<BlockFormProblems>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const noteInput = useRef<HTMLInputElement>(null);

  // One key per submission: the same values sent again (a retry after a lost
  // answer) reuse it, so the API answers with the block it already made.
  const sent = useRef<{ values: string; key: string } | null>(null);

  const nights =
    isIsoDate(start) && isIsoDate(end) && end > start
      ? daysBetween(start, end)
      : null;
  const roomName = rooms.find((room) => room.id === roomId)?.name ?? "";

  function changed() {
    setRefusal(null);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;

    const found = blockFormProblems(
      { roomId, start, end, reason, note },
      today,
    );
    setProblems(found);
    setRefusal(null);
    if (Object.keys(found).length > 0) {
      const first = Object.keys(found)[0];
      document.getElementById(`${formId}-${first}`)?.focus();
      return;
    }

    const values = JSON.stringify([roomId, start, end, reason, note.trim()]);
    if (!sent.current || sent.current.values !== values) {
      sent.current = { values, key: crypto.randomUUID() };
    }

    setSaving(true);
    const result = await api.createRoomBlock(businessId, {
      roomId,
      start,
      end,
      reason,
      note: note.trim() || null,
      requestKey: sent.current.key,
    });
    setSaving(false);

    if (result.ok) {
      onSaved(result.data.block);
      return;
    }

    const failure = result as ApiFailure;
    const onField = failure.status === 400 ? fieldFromApi(failure.error) : null;
    if (onField) {
      setProblems(onField);
      return;
    }
    setRefusal(friendly(failure, "block-room"));
  }

  return (
    <Sheet
      eyebrow="Block nights"
      title={roomName ? `Take ${roomName} off sale` : "Take a room off sale"}
      titleId={titleId}
      onClose={onClose}
      width="max-w-lg"
      header={
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Blocked nights cannot be booked here, and Airbnb and Booking.com see
          them as not available at their next sync.
        </p>
      }
    >
      <form
        noValidate
        onSubmit={(event) => void submit(event)}
        className="flex flex-1 flex-col overflow-hidden"
      >
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {refusal && (
            <Notice tone="error" title="Those nights were not blocked">
              {refusal}
            </Notice>
          )}

          <SelectField
            id={`${formId}-room`}
            label="Room"
            value={roomId}
            error={problems.room}
            onChange={(event) => {
              setRoomId(event.target.value);
              changed();
            }}
            options={[
              ...(roomId ? [] : [{ value: "", label: "Choose a room" }]),
              ...rooms.map((room) => ({ value: room.id, label: room.name })),
            ]}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              id={`${formId}-start`}
              label="First night"
              type="date"
              min={today}
              value={start}
              error={problems.start}
              onChange={(event) => {
                const next = event.target.value;
                setStart(next);
                // Keep the length when the start moves past the end.
                if (isIsoDate(next) && isIsoDate(end) && end <= next) {
                  setEnd(addDays(next, nights ?? 1));
                }
                changed();
              }}
            />
            <Field
              id={`${formId}-end`}
              label="Free again on"
              type="date"
              min={isIsoDate(start) ? addDays(start, 1) : today}
              value={end}
              error={problems.end}
              hint={
                nights !== null && !problems.end
                  ? `${nightsText(nights)} off sale`
                  : undefined
              }
              onChange={(event) => {
                setEnd(event.target.value);
                changed();
              }}
            />
          </div>

          <fieldset>
            <legend className="text-sm font-medium text-ink">Why</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {REASONS.map((option) => {
                const checked = reason === option.value;
                return (
                  <label
                    key={option.value}
                    className={`relative flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3.5 py-3 transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-lagoon ${
                      checked
                        ? "border-lagoon bg-lagoon/8"
                        : "border-sand-deep bg-porcelain hover:bg-sand-soft"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${formId}-reason`}
                      value={option.value}
                      checked={checked}
                      onChange={() => {
                        setReason(option.value);
                        changed();
                        if (option.value === "OTHER")
                          requestAnimationFrame(() =>
                            noteInput.current?.focus(),
                          );
                      }}
                      className="sr-only"
                    />
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                      <span
                        aria-hidden="true"
                        className={`inline-flex size-4 items-center justify-center rounded-full border ${
                          checked ? "border-lagoon" : "border-sand-deep"
                        }`}
                      >
                        {checked && (
                          <span className="size-2 rounded-full bg-lagoon" />
                        )}
                      </span>
                      {option.label}
                    </span>
                    <span className="text-xs leading-snug text-ink-soft">
                      {option.hint}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <Field
            ref={noteInput}
            id={`${formId}-note`}
            label={reason === "OTHER" ? "Note" : "Note (optional)"}
            placeholder={
              reason === "MAINTENANCE"
                ? "e.g. Shower being retiled"
                : reason === "OWNER_USE"
                  ? "e.g. The Fernando family"
                  : "What the room is blocked for"
            }
            value={note}
            maxLength={BLOCK_NOTE_MAX + 20}
            error={problems.note}
            hint={
              note.trim().length > BLOCK_NOTE_MAX - 20
                ? `${note.trim().length} of ${BLOCK_NOTE_MAX} characters`
                : "Shown on the calendar. Guests never see it."
            }
            onChange={(event) => {
              setNote(event.target.value);
              changed();
            }}
          />
        </div>

        <div className="flex flex-col-reverse gap-2 border-t border-sand-deep bg-porcelain px-6 py-4 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={saving}
          >
            Keep it on sale
          </Button>
          <Button type="submit" pending={saving} pendingLabel="Blocking…">
            {nights !== null && nights <= 366
              ? `Block ${nightsText(nights)}`
              : "Block nights"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// One block
// ---------------------------------------------------------------------------

export function BlockDetailSheet({
  businessId,
  block,
  today,
  mayChange,
  onClose,
  onRemoved,
}: {
  businessId: string;
  block: RoomBlock;
  today: string;
  mayChange: boolean;
  onClose: () => void;
  /** Put back on sale (or already gone): what happened, for the toast. */
  onRemoved: (message: string) => void;
}) {
  const titleId = useId();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const over = block.end <= today;
  const underWay = !over && block.start < today;
  const status = over ? "Over" : underWay ? "Under way" : "Coming";

  async function remove() {
    setRemoving(true);
    setFailure(null);
    const result = await api.removeRoomBlock(businessId, block.id);
    setRemoving(false);

    if (result.ok) {
      onRemoved(
        result.data.outcome === "ended"
          ? `${block.roomName} is back on sale from tonight.`
          : `${block.roomName} is back on sale for ${stayRange(block.start, block.end)}.`,
      );
      return;
    }
    const answer = result as ApiFailure;
    // Somebody else freed it a moment ago: the calendar is what is out of date.
    if (answer.status === 404) {
      onRemoved(
        `That block had already been removed. The calendar is up to date now.`,
      );
      return;
    }
    setFailure(friendly(answer, "unblock-room"));
  }

  return (
    <Sheet
      eyebrow="Room block"
      title={blockTitle(block)}
      titleId={titleId}
      onClose={onClose}
      width="max-w-md"
      header={
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-ink/8 px-2.5 py-1 text-xs font-semibold text-ink">
            <WrenchIcon />
            {BLOCK_REASON_LABEL[block.reason]}
          </span>
          <span
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              underWay ? "bg-apricot/40 text-ink" : "bg-sand-soft text-ink-soft"
            }`}
          >
            {status}
          </span>
        </div>
      }
    >
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 text-sm">
          <dt className="text-ink-soft">Room</dt>
          <dd className="font-medium text-ink break-anywhere">
            {block.roomName}
          </dd>
          <dt className="text-ink-soft">First night</dt>
          <dd className="text-ink">{formatStayDate(block.start)}</dd>
          <dt className="text-ink-soft">Free again</dt>
          <dd className="text-ink">{formatStayDate(block.end)}</dd>
          <dt className="text-ink-soft">Off sale</dt>
          <dd className="text-ink">{nightsText(block.nights)}</dd>
          {block.note && block.reason !== "OTHER" && (
            <>
              <dt className="text-ink-soft">Note</dt>
              <dd className="text-ink break-anywhere">{block.note}</dd>
            </>
          )}
          <dt className="text-ink-soft">Blocked by</dt>
          <dd className="text-ink">
            {block.createdByName ?? "A former team member"}
            <span className="text-ink-soft">
              {" "}
              ·{" "}
              {new Date(block.createdAt).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
              })}
            </span>
          </dd>
        </dl>

        {over && (
          <p className="mt-6 text-sm leading-relaxed text-ink-soft">
            This block is over. It stays on the calendar as a record.
          </p>
        )}

        {!over && mayChange && (
          <div className="mt-8 border-t border-sand-deep pt-5">
            {!confirming ? (
              <SmallButton
                onClick={() => {
                  setFailure(null);
                  setConfirming(true);
                }}
              >
                {underWay ? "End the block today" : "Put back on sale"}
              </SmallButton>
            ) : (
              <div className="rounded-xl border border-sand-deep bg-porcelain px-4 py-3.5">
                <p className="text-sm leading-relaxed text-ink">
                  {underWay ? (
                    <>
                      <strong className="font-semibold">
                        {block.roomName}
                      </strong>{" "}
                      can be booked again from tonight. The nights already past
                      stay on record.
                    </>
                  ) : (
                    <>
                      <strong className="font-semibold">
                        {block.roomName}
                      </strong>{" "}
                      can be booked again for{" "}
                      {stayRange(block.start, block.end)}.
                    </>
                  )}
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
                  <SmallButton pending={removing} onClick={() => void remove()}>
                    {underWay ? "End it today" : "Put back on sale"}
                  </SmallButton>
                  <SmallButton
                    disabled={removing}
                    onClick={() => setConfirming(false)}
                  >
                    Keep the block
                  </SmallButton>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// A short word about what just happened
// ---------------------------------------------------------------------------

export type ToastMessage = {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
};

/** Bottom of the screen, gone after a few seconds, announced politely. */
export function Toast({
  toast,
  onDone,
  raised = false,
}: {
  toast: ToastMessage | null;
  onDone: () => void;
  /** Above the chosen-nights bar, which holds the bottom of the screen. */
  raised?: boolean;
}) {
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(onDone, toast.action ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toast, onDone]);

  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed inset-x-3 z-50 flex justify-center pb-[env(safe-area-inset-bottom)] ${
        raised ? "bottom-52 sm:bottom-28" : "bottom-3"
      }`}
    >
      {toast && (
        <div
          key={toast.id}
          className="pointer-events-auto flex max-w-lg items-center gap-4 rounded-xl bg-ink px-4 py-3 text-sm text-porcelain shadow-lg"
        >
          <span className="min-w-0 break-anywhere">{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              onClick={() => {
                toast.action?.run();
                onDone();
              }}
              className="shrink-0 rounded-md px-2 py-1 font-semibold text-apricot underline-offset-4 hover:underline focus-ring"
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
