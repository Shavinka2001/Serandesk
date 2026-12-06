"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, LoadFailure, PageHeader, SmallButton, Spinner } from "../../../../components/ui";
import { hasRooms, useWorkspace, worksTheDesk } from "../../../../components/workspace";
import { api, type CancelledList, type CancelledStay } from "@/lib/api";
import { cancelledText, dayOf, paidText, shortDay, stayRange } from "@/lib/activity";
import { friendly, kindOf, sourceLabel, type ApiFailure } from "@/lib/messages";

/**
 * Cancelled stays: every booking that was cancelled, latest first.
 *
 * A cancelled stay leaves every working list - the calendar, Bookings, the
 * front desk - so this is where the desk looks when a guest rings about the
 * booking they cancelled, and where money taken before a cancellation is
 * not forgotten. Search by name or a channel's confirmation number.
 */

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string; retryable: boolean }
  | { kind: "ready"; list: CancelledList; bookings: CancelledStay[] };

const SEARCH_DELAY_MS = 300;

export default function CancelledStaysPage() {
  return (
    <Suspense fallback={<Spinner label="Loading cancelled stays…" />}>
      <CancelledStays />
    </Suspense>
  );
}

function CancelledStays() {
  const { businessId, business, role } = useWorkspace();
  const allowed = hasRooms(business.type) && worksTheDesk(role);
  const params = useSearchParams();
  const router = useRouter();
  const q = (params.get("q") ?? "").trim();

  const [typed, setTyped] = useState(q);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [searching, setSearching] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState<{ busy: boolean; problem: string | null }>({ busy: false, problem: null });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchId = useId();

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    void api.cancelledStays(businessId, { q }).then((result) => {
      if (!live) return;
      setSearching(false);
      if (result.ok) {
        setLoad({ kind: "ready", list: result.data, bookings: result.data.bookings });
      } else {
        const failure = result as ApiFailure;
        setLoad({ kind: "failed", message: friendly(failure, "cancelled"), retryable: kindOf(failure) !== "denied" });
      }
    });
    return () => {
      live = false;
    };
  }, [businessId, q, attempt, allowed]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const search = (value: string) => {
    setTyped(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const next = value.trim().slice(0, 100);
      if (next === q) return;
      setSearching(true);
      setMore({ busy: false, problem: null });
      router.replace(next ? `?q=${encodeURIComponent(next)}` : "?", { scroll: false });
    }, SEARCH_DELAY_MS);
  };

  const showMore = async () => {
    if (load.kind !== "ready" || !load.list.nextCursor) return;
    setMore({ busy: true, problem: null });
    const result = await api.cancelledStays(businessId, { q, cursor: load.list.nextCursor });
    if (result.ok) {
      setLoad((current) =>
        current.kind === "ready"
          ? { kind: "ready", list: result.data, bookings: [...current.bookings, ...result.data.bookings] }
          : current,
      );
      setMore({ busy: false, problem: null });
    } else {
      setMore({ busy: false, problem: friendly(result as ApiFailure, "cancelled") });
    }
  };

  const back = `/app/${businessId}/bookings`;

  if (!allowed) {
    return (
      <Frame back={back}>
        <EmptyState title="Cancelled stays are for the desk">
          {hasRooms(business.type)
            ? "The Owner and Reception see the cancelled bookings."
            : "This workspace has no rooms, so it has no bookings."}
        </EmptyState>
      </Frame>
    );
  }
  if (load.kind === "loading") return <Frame back={back}><Spinner label="Loading cancelled stays…" /></Frame>;
  if (load.kind === "failed") {
    return (
      <Frame back={back}>
        <LoadFailure
          title="The cancelled stays did not load"
          onRetry={
            load.retryable
              ? () => {
                  setLoad({ kind: "loading" });
                  setAttempt((n) => n + 1);
                }
              : undefined
          }
        >
          {load.message}
        </LoadFailure>
      </Frame>
    );
  }

  const { list, bookings } = load;
  const today = dayOf(new Date().toISOString(), list.timezone);
  const owed = bookings.filter((b) => b.paid > 0).length;

  return (
    <Frame
      back={back}
      meta={list.total === 0 ? undefined : q ? `${list.total} found` : `${list.total} in all`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-sm">
          <label htmlFor={searchId} className="sr-only">
            Search by guest name or confirmation number
          </label>
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-soft"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.7}
            strokeLinecap="round"
          >
            <circle cx="8.8" cy="8.8" r="5.3" />
            <path d="m13 13 3.5 3.5" />
          </svg>
          <input
            id={searchId}
            type="search"
            value={typed}
            maxLength={100}
            onChange={(event) => search(event.target.value)}
            placeholder="Guest name or confirmation number"
            autoComplete="off"
            className="min-h-12 w-full rounded-xl border border-sand-deep bg-porcelain py-3 pr-4 pl-10 text-base text-ink placeholder:text-ink-soft/70 focus-ring"
            data-search
          />
        </div>
        {owed > 0 && (
          <p className="text-sm text-rust" data-owed>
            {owed === 1 ? "1 stay on this page had money paid" : `${owed} stays on this page had money paid`}
          </p>
        )}
      </div>

      <div className={`transition-opacity ${searching ? "opacity-55" : ""}`} aria-busy={searching || undefined} aria-live="polite">
        {bookings.length === 0 ? (
          q ? (
            <EmptyState title={`No cancelled stay matches “${q}”`}>
              Try part of the name, or the confirmation number from the channel.
            </EmptyState>
          ) : (
            <EmptyState title="No cancelled stays">
              A booking that is cancelled is kept here as a record, with who cancelled it and when.
            </EmptyState>
          )
        ) : (
          <ul className="grid gap-3 xl:grid-cols-2" data-cancelled>
            {bookings.map((stay) => (
              <Row key={stay.id} stay={stay} zone={list.timezone} today={today} />
            ))}
          </ul>
        )}

        {list.nextCursor ? (
          <div className="mt-6 flex flex-col items-center gap-2">
            <SmallButton onClick={showMore} pending={more.busy} disabled={more.busy} data-more>
              Show more
            </SmallButton>
            {more.problem && (
              <p role="alert" className="text-sm text-rust">
                {more.problem}
              </p>
            )}
          </div>
        ) : null}
      </div>
    </Frame>
  );
}

function Frame({ children, back, meta }: { children: ReactNode; back: string; meta?: string }) {
  return (
    <div className="space-y-6">
      <div>
        <Link
          href={back}
          className="mb-3 inline-flex items-center gap-1.5 rounded text-sm font-medium text-lagoon hover:underline focus-ring"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M12.5 4.5 7 10l5.5 5.5" />
          </svg>
          Bookings
        </Link>
        <PageHeader
          title="Cancelled stays"
          meta={meta}
          hint="Bookings that were cancelled, latest first. Their nights are free for other guests."
        />
      </div>
      {children}
    </div>
  );
}

function Row({ stay, zone, today }: { stay: CancelledStay; zone: string; today: string }) {
  const paid = paidText(stay);
  return (
    <li
      className="rounded-2xl border border-sand-deep/70 bg-porcelain p-4 sm:p-5"
      data-stay={stay.guestName}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-base font-semibold text-ink break-anywhere">{stay.guestName}</span>
            <span className="inline-flex rounded-full border border-rust/25 bg-rust/5 px-2 py-0.5 text-xs font-medium text-rust">
              Cancelled
            </span>
          </p>
          <p className="mt-1 text-sm text-ink">
            {stay.room.name} · {stayRange(stay.arrival, stay.departure)} · {stay.nights}{" "}
            {stay.nights === 1 ? "night" : "nights"}
          </p>
          <p className="mt-1 text-sm text-ink-soft" data-cancelled-by>
            {cancelledText(stay, zone, today)}
          </p>
          <p className="mt-0.5 text-xs text-ink-soft">
            Booked {shortDay(dayOf(stay.bookedAt, zone), today)}
            {stay.bookedBy ? ` by ${stay.bookedBy.name}` : ""}
            {stay.invoiceNumber ? ` · Invoice ${stay.invoiceNumber}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
              stay.source === "DIRECT" ? "bg-lagoon/10 text-lagoon" : "bg-sand-soft text-ink"
            }`}
          >
            <span className="sr-only">Booked through </span>
            {sourceLabel(stay.source)}
          </span>
          {stay.channelReference && (
            <span className="text-xs text-ink-soft break-anywhere">
              <span className="sr-only">Confirmation number </span>
              {stay.channelReference}
            </span>
          )}
        </div>
      </div>
      {paid && (
        <p className="mt-3 rounded-lg bg-apricot/30 px-3 py-2 text-sm text-ink" data-paid>
          {paid}
        </p>
      )}
    </li>
  );
}
