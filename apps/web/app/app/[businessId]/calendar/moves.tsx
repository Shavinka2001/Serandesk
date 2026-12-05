"use client";

import { useEffect, useRef } from "react";
import type { Booking } from "@/lib/api";
import { daysBetween, type StayPlan } from "@/lib/calendar";
import { stayRange } from "./blocks";

/**
 * Moving a stay by dragging its bar: where it would go, waiting for a yes.
 *
 * A drag never saves on its own - a slip of the mouse must not move a guest -
 * so the drop shows the stay's shadow in its new place and this bar asks.
 * Enter confirms (the button has focus), Escape or Cancel puts it back.
 */

const nightsText = (nights: number) =>
  `${nights} ${nights === 1 ? "night" : "nights"}`;

export function MoveBar({
  booking,
  plan,
  roomName,
  clash,
  saving,
  failure,
  onConfirm,
  onCancel,
}: {
  booking: Booking;
  plan: StayPlan;
  roomName: string;
  /** Who is in the way on screen, if anyone: the move is not offered then. */
  clash: string | null;
  saving: boolean;
  failure: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    (clash ? cancel : confirm).current?.focus();
  }, [clash, plan.roomId, plan.arrival, plan.departure]);

  const nights = daysBetween(plan.arrival, plan.departure);
  const roomMoved = plan.roomId !== booking.roomId;
  const datesMoved =
    plan.arrival !== booking.arrival || plan.departure !== booking.departure;
  // An end dragged makes the stay longer or shorter; anything else moves it.
  const verb =
    !roomMoved && nights !== booking.nights
      ? nights > booking.nights
        ? "Extend"
        : "Shorten"
      : "Move";

  return (
    <div
      role="region"
      aria-label="Change the stay"
      className="fixed inset-x-3 bottom-3 z-30 mx-auto max-w-3xl pb-[env(safe-area-inset-bottom)] lg:left-[calc(var(--sidebar-width,14rem)+1.5rem)] lg:right-6"
    >
      <div
        className={`flex flex-col gap-3 rounded-2xl border bg-porcelain px-4 py-3 shadow-[0_18px_40px_-12px_rgba(21,41,44,0.45)] sm:flex-row sm:items-center sm:gap-4 ${
          clash || failure ? "border-rust/40" : "border-lagoon/30"
        }`}
      >
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="truncate text-sm font-semibold text-ink">
            {verb} {booking.guestName}&rsquo;s stay?
          </p>
          <p className="text-sm text-ink-soft">
            {roomMoved && (
              <>
                <span className="line-through decoration-ink-soft/60">
                  {booking.roomName}
                </span>{" "}
                → <span className="font-medium text-ink">{roomName}</span>
                {" · "}
              </>
            )}
            {datesMoved ? (
              <>
                <span className="font-medium text-ink">
                  {stayRange(plan.arrival, plan.departure)}
                </span>
                {" · "}
                {nightsText(nights)}
                {nights !== booking.nights && (
                  <span className="text-ink-soft"> (was {booking.nights})</span>
                )}
              </>
            ) : (
              <>
                {stayRange(plan.arrival, plan.departure)} · {nightsText(nights)}
              </>
            )}
          </p>
          {clash && (
            <p role="alert" className="mt-1 text-sm font-medium text-rust">
              {roomName} has {clash} on some of those nights. Drop it somewhere
              free.
            </p>
          )}
          {failure && !clash && (
            <p role="alert" className="mt-1 text-sm font-medium text-rust">
              {failure}
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            ref={cancel}
            type="button"
            onClick={onCancel}
            disabled={saving}
            title="Cancel (Esc)"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-sand-deep bg-porcelain px-4 text-sm font-semibold text-ink transition-colors hover:bg-sand-soft focus-ring disabled:opacity-55"
          >
            Cancel
          </button>
          <button
            ref={confirm}
            type="button"
            onClick={onConfirm}
            disabled={saving || clash !== null}
            className="inline-flex min-h-11 items-center justify-center rounded-xl bg-lagoon px-4 text-sm font-semibold whitespace-nowrap text-porcelain transition-colors hover:bg-lagoon-dark focus-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? "Saving…" : `${verb} stay`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Where a dragged stay would land, drawn in the row it would land in. */
export function StayShadow({
  left,
  width,
  clash,
  label,
}: {
  left: number;
  width: number;
  clash: boolean;
  label: string;
}) {
  return (
    <div
      aria-hidden="true"
      data-stay-shadow=""
      data-clash={clash ? "" : undefined}
      style={{
        left: `calc(${left * 100}% + 2px)`,
        width: `calc(${width * 100}% - 4px)`,
      }}
      className={`pointer-events-none absolute top-2.5 bottom-2.5 z-[15] flex min-w-0 items-center overflow-hidden rounded-lg border-2 border-dashed bg-porcelain px-2 text-xs font-semibold shadow-md sm:top-3 sm:bottom-3 sm:text-sm ${
        clash ? "border-rust text-rust" : "border-lagoon text-lagoon-deep"
      }`}
    >
      {/* Solid underneath, tinted on top: nothing behind shows through. */}
      <span
        className={`absolute inset-0 ${clash ? "bg-rust/10" : "bg-lagoon/12"}`}
      />
      <span className="relative truncate">{label}</span>
    </div>
  );
}
