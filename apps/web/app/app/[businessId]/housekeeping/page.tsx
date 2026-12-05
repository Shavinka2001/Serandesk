"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Sheet } from "../../../components/sheet";
import {
  Button,
  EmptyState,
  LoadFailure,
  Notice,
  PageHeader,
  Spinner,
} from "../../../components/ui";
import { hasRooms, useWorkspace } from "../../../components/workspace";
import { Toast, type ToastMessage } from "../calendar/blocks";
import {
  api,
  type HousekeepingBoard,
  type HousekeepingRoom,
  type HousekeepingStatus,
} from "@/lib/api";
import {
  boardOrder,
  changedText,
  clockText,
  countsOf,
  lastChangeText,
  needsWork,
  nextGuestText,
  NOTE_MAX,
  STATUS_LABEL,
  stepsFor,
  undoneText,
  type Situation,
  type Tone,
} from "@/lib/housekeeping";
import { formatStayDate, friendly, kindOf, type ApiFailure } from "@/lib/messages";

/**
 * Housekeeping: every room, whether it is ready, and what to do next.
 *
 * Built for a phone held in one hand between rooms: the room that matters
 * most is at the top, each card has one big button for the next step, and a
 * tap is shown at once and saved behind it, with Undo. The board reads
 * itself again every half minute and whenever the screen comes back, so a
 * check-out at the desk shows up without anybody pressing anything.
 *
 * It names no guests. Housekeeping may open it and nothing else, and what a
 * room needs is "a guest arrives today", not who.
 */

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string; retryable: boolean }
  | { kind: "ready"; board: HousekeepingBoard; readAt: number };

type Filter = "todo" | "all";

const REFRESH_MS = 30_000;

const STATUS_STYLE: Record<HousekeepingStatus, string> = {
  DIRTY: "border-rust/30 bg-rust/10 text-rust",
  CLEANING: "border-apricot bg-apricot/35 text-ink",
  CLEAN: "border-lagoon/25 bg-lagoon/10 text-lagoon",
};

const TONE_STYLE: Record<Tone, string> = {
  urgent: "text-rust font-semibold",
  todo: "text-ink font-medium",
  wait: "text-ink font-medium",
  lived: "text-ink-soft",
  ready: "text-lagoon font-medium",
  off: "text-ink-soft",
};

const CARD_STYLE: Record<Tone, string> = {
  urgent: "border-rust/45 shadow-[0_0_0_1px_rgba(140,58,30,0.12)]",
  todo: "border-sand-deep",
  wait: "border-apricot",
  lived: "border-sand-deep/70",
  ready: "border-sand-deep/70",
  off: "border-sand-deep/70 bg-porcelain/70",
};

export default function HousekeepingPage() {
  const { businessId, business, role } = useWorkspace();
  const villa = hasRooms(business.type);

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState<Filter>("todo");
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [noting, setNoting] = useState<HousekeepingRoom | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const clearToast = useCallback(() => setToast(null), []);
  const busy = useRef(0);
  /** The latest `move`, for an Undo that runs after this render has gone. */
  const moveRef = useRef<
    ((room: HousekeepingRoom, to: HousekeepingStatus, options?: { undo?: boolean }) => Promise<void>) | null
  >(null);

  const refresh = useCallback(
    async (quiet: boolean) => {
      const result = await api.housekeeping(businessId);
      // A change in flight answers with the board itself; a read that started
      // before it would put the old state back.
      if (busy.current > 0) return;
      if (result.ok) {
        setLoad({ kind: "ready", board: result.data.board, readAt: Date.now() });
      } else if (!quiet) {
        const failure = result as ApiFailure;
        setLoad({
          kind: "failed",
          message: friendly(failure, "housekeeping"),
          retryable: kindOf(failure) !== "denied",
        });
      }
    },
    [businessId],
  );

  useEffect(() => {
    if (!villa) return;
    let live = true;
    void api.housekeeping(businessId).then((result) => {
      if (!live) return;
      if (result.ok) {
        setLoad({ kind: "ready", board: result.data.board, readAt: Date.now() });
      } else {
        const failure = result as ApiFailure;
        setLoad({
          kind: "failed",
          message: friendly(failure, "housekeeping"),
          retryable: kindOf(failure) !== "denied",
        });
      }
    });
    return () => {
      live = false;
    };
  }, [businessId, villa, attempt]);

  // Fresh every half minute while the screen is in front of somebody, and at
  // once when it comes back to the front.
  useEffect(() => {
    if (!villa) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(true);
    }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [villa, refresh]);

  /** Shows the change at once, saves it, and puts the answer on screen. */
  const move = useCallback(
    async (room: HousekeepingRoom, to: HousekeepingStatus, options: { undo?: boolean } = {}) => {
      const from = room.status;
      busy.current += 1;
      setProblem(null);
      setPending((current) => new Set(current).add(room.id));
      setLoad((current) =>
        current.kind === "ready"
          ? {
              ...current,
              board: {
                ...current.board,
                rooms: current.board.rooms.map((entry) =>
                  entry.id === room.id ? { ...entry, status: to } : entry,
                ),
              },
            }
          : current,
      );

      const result = await api.tidyRoom(businessId, room.id, { status: to, from });
      busy.current -= 1;
      setPending((current) => {
        const next = new Set(current);
        next.delete(room.id);
        return next;
      });

      if (result.ok) {
        setLoad({ kind: "ready", board: result.data.board, readAt: Date.now() });
        if (options.undo) {
          setToast({ id: Date.now(), text: undoneText(room.name, to) });
        } else if (result.data.changed) {
          setToast({
            id: Date.now(),
            text: changedText(room.name, to),
            action: {
              label: "Undo",
              run: () => {
                const now = result.data.board.rooms.find((entry) => entry.id === room.id);
                if (now) void moveRef.current?.(now, from, { undo: true });
              },
            },
          });
        }
        return;
      }

      // Refused or failed: say why, and show the room as it really is.
      setProblem(friendly(result as ApiFailure, "tidy-room"));
      void refresh(true);
      setLoad((current) =>
        current.kind === "ready"
          ? {
              ...current,
              board: {
                ...current.board,
                rooms: current.board.rooms.map((entry) =>
                  entry.id === room.id && entry.status === to ? { ...entry, status: from } : entry,
                ),
              },
            }
          : current,
      );
    },
    [businessId, refresh],
  );

  useEffect(() => {
    moveRef.current = move;
  }, [move]);

  if (!villa) {
    return (
      <>
        <PageHeader title="Housekeeping" />
        <EmptyState title="Housekeeping is for villas">This workspace has no rooms to clean.</EmptyState>
      </>
    );
  }

  if (load.kind === "loading") {
    return (
      <>
        <PageHeader title="Housekeeping" />
        <Spinner label="Reading the rooms…" />
      </>
    );
  }

  if (load.kind === "failed") {
    return (
      <>
        <PageHeader title="Housekeeping" />
        <LoadFailure
          title="Couldn’t load the rooms"
          onRetry={load.retryable ? () => setAttempt((count) => count + 1) : undefined}
          retryLabel="Retry"
        >
          {load.message}
        </LoadFailure>
      </>
    );
  }

  const { board } = load;
  const ordered = boardOrder(board.rooms, board.today, board.timezone);
  const todo = ordered.filter(({ room, situation }) => needsWork(situation, room.status));
  const shown = filter === "todo" ? todo : ordered;
  const counts = countsOf(board.rooms);
  const total = board.rooms.length;
  const urgent = ordered.filter(({ situation }) => situation.tone === "urgent").length;

  return (
    <>
      <PageHeader
        title="Housekeeping"
        meta={formatStayDate(board.today, { year: false })}
        hint={
          role === "HOUSEKEEPING"
            ? "The rooms that need you first are at the top. Tap the button on a room as you go."
            : "Which rooms are ready. A check-out marks its room to clean; housekeeping moves it along."
        }
      />

      {total === 0 ? (
        <EmptyState title="No rooms yet">
          {role === "OWNER"
            ? "Add the villa’s rooms under Rooms, and they will appear here."
            : "The owner has not added any rooms yet."}
        </EmptyState>
      ) : (
        <>
          <Progress counts={counts} total={total} urgent={urgent} />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterSwitch filter={filter} todo={todo.length} all={total} onChange={setFilter} />
            <p className="text-xs text-ink-soft" aria-live="off">
              Updated {clockText(new Date(load.readAt).toISOString(), board.timezone, board.today)} ·{" "}
              <button
                type="button"
                onClick={() => void refresh(false)}
                className="rounded font-medium text-lagoon underline decoration-lagoon/40 underline-offset-2 hover:decoration-lagoon focus-ring"
              >
                Refresh
              </button>
            </p>
          </div>

          {problem && (
            <Notice tone="attention" title="That was not saved">
              {problem}
            </Notice>
          )}

          {shown.length === 0 ? (
            <AllDone onShowAll={() => setFilter("all")} />
          ) : (
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" aria-label="Rooms">
              {shown.map(({ room, situation }) => (
                <li key={room.id} className="min-w-0">
                  <RoomCard
                    room={room}
                    situation={situation}
                    today={board.today}
                    timeZone={board.timezone}
                    pending={pending.has(room.id)}
                    onMove={(to) => void move(room, to)}
                    onNote={() => setNoting(room)}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {noting && (
        <NoteSheet
          businessId={businessId}
          room={noting}
          onClose={() => setNoting(null)}
          onSaved={(next, said) => {
            setNoting(null);
            setLoad({ kind: "ready", board: next, readAt: Date.now() });
            setToast({ id: Date.now(), text: said });
          }}
        />
      )}

      <Toast toast={toast} onDone={clearToast} />
    </>
  );
}

/* ------------------------------------------------------------------ */

/** How far through the day the villa is: ready rooms out of all of them. */
function Progress({
  counts,
  total,
  urgent,
}: {
  counts: Record<HousekeepingStatus, number>;
  total: number;
  urgent: number;
}) {
  const percent = Math.round((counts.CLEAN / total) * 100);
  return (
    <section
      aria-label="Rooms ready"
      className="rounded-2xl border border-sand-deep bg-porcelain px-4 py-4 sm:px-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-lg font-semibold text-ink tabular-nums">
          {counts.CLEAN} of {total} {total === 1 ? "room" : "rooms"} ready
        </p>
        {urgent > 0 && (
          <p className="text-sm font-semibold text-rust">
            {urgent === 1 ? "1 room" : `${urgent} rooms`} needed for today’s guests
          </p>
        )}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={counts.CLEAN}
        aria-valuetext={`${counts.CLEAN} of ${total} ready`}
        className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-sand-soft"
      >
        <span className="bg-lagoon transition-[width]" style={{ width: `${percent}%` }} />
        <span
          className="bg-apricot transition-[width]"
          style={{ width: `${(counts.CLEANING / total) * 100}%` }}
        />
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-soft">
        {(["DIRTY", "CLEANING", "CLEAN"] as const).map((status) => (
          <div key={status} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${
                status === "DIRTY" ? "bg-rust" : status === "CLEANING" ? "bg-apricot" : "bg-lagoon"
              }`}
            />
            <dt>{STATUS_LABEL[status]}</dt>
            <dd className="font-semibold text-ink tabular-nums">{counts[status]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function FilterSwitch({
  filter,
  todo,
  all,
  onChange,
}: {
  filter: Filter;
  todo: number;
  all: number;
  onChange: (filter: Filter) => void;
}) {
  const option = (value: Filter, label: string, count: number) => (
    <button
      type="button"
      aria-pressed={filter === value}
      onClick={() => onChange(value)}
      className={`inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors focus-ring sm:flex-none ${
        filter === value ? "bg-porcelain text-ink shadow-sm" : "text-ink-soft hover:text-ink"
      }`}
    >
      {label}
      <span
        className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${
          filter === value ? "bg-sand-soft text-ink" : "bg-sand-deep/60"
        }`}
      >
        {count}
      </span>
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Which rooms"
      className="flex w-full gap-1 rounded-xl bg-sand-soft p-1 sm:w-auto"
    >
      {option("todo", "To do", todo)}
      {option("all", "All rooms", all)}
    </div>
  );
}

function AllDone({ onShowAll }: { onShowAll: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-lagoon/25 bg-lagoon/5 px-6 py-10 text-center">
      <span
        aria-hidden="true"
        className="flex size-12 items-center justify-center rounded-full bg-lagoon text-porcelain"
      >
        <svg viewBox="0 0 20 20" className="size-6" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
      </span>
      <p className="text-lg font-semibold text-ink">Nothing to clean right now</p>
      <p className="max-w-sm text-sm text-ink-soft">
        Every empty room is ready. A room appears here again when its guest checks out.
      </p>
      <button
        type="button"
        onClick={onShowAll}
        className="rounded text-sm font-medium text-lagoon underline decoration-lagoon/40 underline-offset-2 hover:decoration-lagoon focus-ring"
      >
        Show all rooms
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function RoomCard({
  room,
  situation,
  today,
  timeZone,
  pending,
  onMove,
  onNote,
}: {
  room: HousekeepingRoom;
  situation: Situation;
  today: string;
  timeZone: string;
  pending: boolean;
  onMove: (to: HousekeepingStatus) => void;
  onNote: () => void;
}) {
  const steps = stepsFor(room.status);
  const last = lastChangeText(room, today, timeZone);
  const next = situation.tone === "urgent" || situation.tone === "wait" ? null : nextGuestText(room, today);
  // A room somebody lives in, or one that is ready, is not today's work: it
  // gets small buttons, so the rooms that are stand out and a ready room is
  // not marked dirty by a stray thumb.
  const quiet = situation.tone === "lived" || situation.tone === "off" || room.status === "CLEAN";
  const waiting = situation.tone === "wait";
  const small =
    "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-sand-deep bg-porcelain px-3 text-sm font-medium whitespace-nowrap text-ink transition-colors hover:bg-sand-soft focus-ring disabled:opacity-60";

  return (
    <article
      aria-label={`${room.name}: ${STATUS_LABEL[room.status]}`}
      data-room={room.name}
      data-status={room.status}
      className={`flex h-full flex-col gap-3 rounded-2xl border bg-porcelain px-4 py-4 transition-colors ${CARD_STYLE[situation.tone]}`}
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h2 className="min-w-0 text-lg leading-tight font-semibold text-ink break-anywhere">{room.name}</h2>
        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold tracking-[0.04em] uppercase ${STATUS_STYLE[room.status]}`}
        >
          {room.status === "CLEANING" && (
            <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-ink" />
          )}
          {STATUS_LABEL[room.status]}
        </span>
      </div>

      <div className="flex flex-col gap-1">
        <p className={`flex items-center gap-2 text-[0.9375rem] ${TONE_STYLE[situation.tone]}`}>
          <ToneIcon tone={situation.tone} />
          <span className="min-w-0 break-anywhere">{situation.headline}</span>
        </p>
        {(last || next) && (
          <p className="text-sm text-ink-soft">{[last, next].filter(Boolean).join(" · ")}</p>
        )}
      </div>

      {room.note && (
        <button
          type="button"
          onClick={onNote}
          className="flex items-start gap-2 rounded-xl bg-sand-soft px-3 py-2.5 text-left text-sm text-ink transition-colors hover:bg-sand-deep/60 focus-ring"
          aria-label={`Note for ${room.name}: ${room.note}. Change it`}
        >
          <NoteIcon />
          <span className="min-w-0 break-anywhere">{room.note}</span>
        </button>
      )}

      <div className="mt-auto flex flex-col gap-2 pt-1">
        {waiting && (
          <p className="rounded-xl bg-apricot/20 px-3 py-2.5 text-sm text-ink">
            Wait for the desk to check the guest out: the room shows up as to clean then.
          </p>
        )}
        {!waiting && !quiet && (
          <button
            type="button"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={() => onMove(steps.primary.to)}
            aria-label={`${steps.primary.label}: ${room.name}`}
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-lagoon px-4 text-base font-semibold text-porcelain transition-colors hover:bg-lagoon-dark focus-ring disabled:cursor-wait disabled:opacity-70"
          >
            {steps.primary.label}
          </button>
        )}
        <div className="flex gap-2">
          {!waiting && (
            <button
              type="button"
              disabled={pending}
              onClick={() => onMove(quiet ? steps.primary.to : steps.secondary.to)}
              aria-label={`${quiet ? steps.primary.label : steps.secondary.label}: ${room.name}`}
              className={`${small} flex-1`}
            >
              {quiet ? steps.primary.label : steps.secondary.label}
            </button>
          )}
          <button
            type="button"
            onClick={onNote}
            aria-label={`${room.note ? "Change the note" : "Add a note"}: ${room.name}`}
            className={`${small} ${waiting ? "flex-1" : "shrink-0"}`}
          >
            <NoteIcon />
            {room.note ? "Note" : "Add note"}
          </button>
        </div>
      </div>
    </article>
  );
}

function ToneIcon({ tone }: { tone: Tone }) {
  const common = {
    viewBox: "0 0 20 20",
    "aria-hidden": true,
    className: "size-4 shrink-0",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (tone) {
    case "urgent":
      return (
        <svg {...common}>
          <path d="M10 3.5l7 12.5H3z" />
          <path d="M10 8.5v3.2M10 14h.01" />
        </svg>
      );
    case "wait":
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="6.5" />
          <path d="M10 6.5V10l2.3 1.6" />
        </svg>
      );
    case "lived":
      return (
        <svg {...common}>
          <path d="M3.5 15.5v-7h13v7M3.5 12.5h13M6 8.5V6.2A1.2 1.2 0 017.2 5h5.6A1.2 1.2 0 0114 6.2v2.3" />
        </svg>
      );
    case "ready":
      return (
        <svg {...common}>
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
      );
    case "off":
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="6.5" />
          <path d="M5.4 14.6l9.2-9.2" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M6 16.5h8M7.5 16.5l1-9h3l1 9M8.7 7.5V4.2a1.3 1.3 0 012.6 0v3.3" />
        </svg>
      );
  }
}

function NoteIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="mt-0.5 size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 4.5h12v8.5l-3.5 3.5H4z" />
      <path d="M12.5 16.5V13H16M7 8h6M7 11h3.5" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */

function NoteSheet({
  businessId,
  room,
  onClose,
  onSaved,
}: {
  businessId: string;
  room: HousekeepingRoom;
  onClose: () => void;
  onSaved: (board: HousekeepingBoard, said: string) => void;
}) {
  const titleId = useId();
  const fieldId = useId();
  const [note, setNote] = useState(room.note ?? "");
  const [saving, setSaving] = useState<"save" | "clear" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  async function save(next: string | null, kind: "save" | "clear") {
    setSaving(kind);
    setError(null);
    const result = await api.tidyRoom(businessId, room.id, { note: next });
    setSaving(null);
    if (result.ok) {
      onSaved(result.data.board, next ? `Note saved for ${room.name}.` : `Note cleared for ${room.name}.`);
      return;
    }
    const failure = result as ApiFailure;
    const field = (failure.detail as { errors?: { note?: string } } | undefined)?.errors?.note;
    setError(field ?? friendly(failure, "tidy-room"));
  }

  const trimmed = note.trim();
  const unchanged = trimmed === (room.note ?? "");

  return (
    <Sheet eyebrow="Housekeeping note" title={room.name} titleId={titleId} onClose={onClose} width="max-w-lg">
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!unchanged) void save(trimmed === "" ? null : trimmed, "save");
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId} className="text-sm font-medium text-ink">
            What should the next person know?
          </label>
          <textarea
            ref={input}
            id={fieldId}
            rows={3}
            maxLength={NOTE_MAX}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              if (error) setError(null);
            }}
            placeholder="AC remote missing · extra bed needed · tap drips"
            aria-invalid={error ? true : undefined}
            aria-describedby={`${fieldId}-hint${error ? ` ${fieldId}-error` : ""}`}
            className={`w-full min-w-0 resize-y rounded-xl border bg-porcelain px-3.5 py-2.5 text-base text-ink outline-none transition-colors placeholder:text-ink-soft/55 focus-visible:ring-2 ${
              error
                ? "border-rust focus-visible:ring-rust/20"
                : "border-sand-deep focus-visible:border-lagoon focus-visible:ring-lagoon/40"
            }`}
          />
          <div className="flex items-start justify-between gap-3">
            <p id={`${fieldId}-hint`} className="text-xs text-ink-soft">
              Everyone sees it on the room until somebody clears it.
            </p>
            <p className="shrink-0 text-xs text-ink-soft tabular-nums" aria-hidden="true">
              {note.length}/{NOTE_MAX}
            </p>
          </div>
          {error && (
            <p id={`${fieldId}-error`} className="text-sm text-rust" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
          {room.note ? (
            <Button
              type="button"
              variant="danger"
              pending={saving === "clear"}
              pendingLabel="Clearing…"
              disabled={saving !== null}
              onClick={() => void save(null, "clear")}
            >
              Clear note
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-col-reverse gap-3 sm:flex-row">
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving !== null}>
              Cancel
            </Button>
            <Button
              type="submit"
              pending={saving === "save"}
              pendingLabel="Saving…"
              disabled={unchanged || saving !== null}
            >
              Save note
            </Button>
          </div>
        </div>
      </form>
    </Sheet>
  );
}
