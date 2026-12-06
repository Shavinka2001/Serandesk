"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { EmptyState, LoadFailure, PageHeader, SmallButton, Spinner } from "../../../components/ui";
import { useWorkspace } from "../../../components/workspace";
import { api, type ActivityEntry, type ActivityKind, type ActivityPage } from "@/lib/api";
import {
  ACTIVITY_KINDS,
  dayHeading,
  dayOf,
  groupByDay,
  KIND_LABEL,
  kindOf,
  sentenceOf,
  sentenceText,
  timeOf,
} from "@/lib/activity";
import { friendly, kindOf as failureKind, type ApiFailure } from "@/lib/messages";

/**
 * Activity: everything done in the workspace, newest first, for the Owner.
 *
 * Each line is a sentence about a person - "Nimal took a payment from Asha
 * Perera · LKR 2,500.50 · Cash" - under the day it happened on the villa's
 * calendar. Two filters above it, what and who, live in the address so a
 * filtered view survives a reload. Older lines come a page at a time.
 */

type Load =
  | { kind: "loading" }
  | { kind: "failed"; message: string; retryable: boolean }
  | { kind: "ready"; page: ActivityPage; entries: ActivityEntry[] };

export default function ActivityPageRoute() {
  return (
    <Suspense fallback={<Spinner label="Loading the activity…" />}>
      <Activity />
    </Suspense>
  );
}

function readKind(value: string | null): ActivityKind | null {
  return value && (ACTIVITY_KINDS as string[]).includes(value) ? (value as ActivityKind) : null;
}

function Activity() {
  const { businessId, role } = useWorkspace();
  const owner = role === "OWNER";
  const params = useSearchParams();
  const router = useRouter();
  const kind = readKind(params.get("kind"));
  const person = params.get("person") || null;

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [switching, setSwitching] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [older, setOlder] = useState<{ busy: boolean; problem: string | null }>({ busy: false, problem: null });

  useEffect(() => {
    if (!owner) return;
    let live = true;
    void api.activity(businessId, { kind, person }).then((result) => {
      if (!live) return;
      setSwitching(false);
      if (result.ok) {
        setLoad({ kind: "ready", page: result.data, entries: result.data.entries });
      } else {
        const failure = result as ApiFailure;
        setLoad({ kind: "failed", message: friendly(failure, "activity"), retryable: failureKind(failure) !== "denied" });
      }
    });
    return () => {
      live = false;
    };
  }, [businessId, kind, person, attempt, owner]);

  const filter = (next: { kind?: ActivityKind | null; person?: string | null }) => {
    const query = new URLSearchParams();
    const k = next.kind === undefined ? kind : next.kind;
    const p = next.person === undefined ? person : next.person;
    if (k) query.set("kind", k);
    if (p) query.set("person", p);
    if (k === kind && p === person) return;
    setSwitching(true);
    setOlder({ busy: false, problem: null });
    router.replace(query.size ? `?${query}` : "?", { scroll: false });
  };

  const showOlder = async () => {
    if (load.kind !== "ready" || !load.page.nextCursor) return;
    setOlder({ busy: true, problem: null });
    const result = await api.activity(businessId, { kind, person, cursor: load.page.nextCursor });
    if (result.ok) {
      setLoad((current) =>
        current.kind === "ready"
          ? { kind: "ready", page: result.data, entries: [...current.entries, ...result.data.entries] }
          : current,
      );
      setOlder({ busy: false, problem: null });
    } else {
      setOlder({ busy: false, problem: friendly(result as ApiFailure, "activity") });
    }
  };

  if (!owner) {
    return (
      <Frame>
        <EmptyState title="The activity log is for the owner">
          It shows everything done in the workspace, money and team changes included.
        </EmptyState>
      </Frame>
    );
  }
  if (load.kind === "loading") return <Frame><Spinner label="Loading the activity…" /></Frame>;
  if (load.kind === "failed") {
    return (
      <Frame>
        <LoadFailure
          title="The activity did not load"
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

  const { page, entries } = load;
  const zone = page.timezone;
  const today = dayOf(new Date().toISOString(), zone);
  const groups = groupByDay(entries, zone);
  const chosen = page.people.find((p) => p.id === person);

  return (
    <Frame>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="What to show">
          <Chip pressed={kind === null} onClick={() => filter({ kind: null })}>
            Everything
          </Chip>
          {ACTIVITY_KINDS.map((k) => (
            <Chip key={k} pressed={kind === k} onClick={() => filter({ kind: k })} data-kind={k}>
              {KIND_LABEL[k]}
            </Chip>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <span>Done by</span>
          <select
            className="min-h-11 rounded-lg border border-sand-deep bg-porcelain px-3 text-sm text-ink focus-ring"
            value={person ?? ""}
            onChange={(event) => filter({ person: event.target.value || null })}
            data-person-filter
          >
            <option value="">Anyone</option>
            {page.people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            {person && !chosen && <option value={person}>A former member</option>}
          </select>
        </label>
      </div>

      <div className={`transition-opacity ${switching ? "opacity-55" : ""}`} aria-busy={switching || undefined} data-activity>
        {entries.length === 0 ? (
          <EmptyState title={kind || person ? "Nothing matches these filters" : "Nothing has happened yet"}>
            {kind || person
              ? `Nothing ${kind ? `under ${KIND_LABEL[kind]} ` : ""}${chosen ? `done by ${chosen.name} ` : ""}so far.`
              : "Bookings, payments and changes will be listed here as they happen."}
          </EmptyState>
        ) : (
          <div className="space-y-6">
            {groups.map((group) => (
              <section key={group.day} aria-labelledby={`day-${group.day}`} data-day={group.day}>
                <h2
                  id={`day-${group.day}`}
                  className="sticky top-0 z-[1] -mx-1 bg-sand/95 px-1 py-2 text-sm font-semibold text-ink backdrop-blur"
                >
                  {dayHeading(group.day, today)}
                </h2>
                <ol className="mt-1 divide-y divide-sand-deep/70 rounded-2xl border border-sand-deep/70 bg-porcelain">
                  {group.entries.map((entry) => (
                    <Line key={entry.id} entry={entry} zone={zone} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}

        {page.nextCursor ? (
          <div className="mt-6 flex flex-col items-center gap-2">
            <SmallButton onClick={showOlder} pending={older.busy} disabled={older.busy} data-older>
              Show older
            </SmallButton>
            {older.problem && (
              <p role="alert" className="text-sm text-rust">
                {older.problem}
              </p>
            )}
          </div>
        ) : (
          entries.length > 0 && (
            <p className="mt-6 text-center text-sm text-ink-soft" data-end>
              {kind || person ? "That is everything that matches." : "That is everything since the workspace was created."}
            </p>
          )
        )}
      </div>
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-6">
      <PageHeader title="Activity" hint="Who did what in the workspace, newest first." />
      {children}
    </div>
  );
}

function Chip({
  pressed,
  children,
  ...props
}: { pressed: boolean; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      {...props}
      className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors focus-ring ${
        pressed ? "border-lagoon bg-lagoon text-porcelain" : "border-sand-deep bg-porcelain text-ink hover:bg-sand-soft"
      }`}
    >
      {children}
    </button>
  );
}

const ICON_STYLE: Record<ActivityKind, string> = {
  bookings: "bg-lagoon/10 text-lagoon",
  money: "bg-apricot/35 text-rust",
  rooms: "bg-sand-soft text-ink",
  team: "bg-lagoon/10 text-lagoon",
  settings: "bg-sand-soft text-ink-soft",
};

function Line({ entry, zone }: { entry: ActivityEntry; zone: string }) {
  const sentence = sentenceOf(entry);
  const kind = kindOf(entry.action);
  const time = timeOf(entry.at, zone);
  return (
    <li className="flex gap-3 px-4 py-3.5 sm:px-5" data-action={entry.action} aria-label={`${time}: ${sentenceText(sentence)}`}>
      <span aria-hidden="true" className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ${ICON_STYLE[kind]}`}>
        <KindIcon kind={kind} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[0.9375rem] leading-snug text-ink break-anywhere">
          <strong className="font-semibold">{sentence.who}</strong> {sentence.what}
          {sentence.subject && (
            <>
              {" "}
              <strong className="font-semibold">{sentence.subject}</strong>
            </>
          )}
          {sentence.after && <> {sentence.after}</>}
          {entry.booking?.status === "CANCELLED" && entry.action !== "booking.cancelled" && (
            <span className="ml-2 inline-flex rounded-full border border-sand-deep px-2 py-0.5 align-middle text-xs text-ink-soft">
              since cancelled
            </span>
          )}
        </p>
        {sentence.extra && <p className="mt-1 text-sm text-ink-soft break-anywhere">{sentence.extra}</p>}
      </div>
      <time dateTime={entry.at} className="shrink-0 pt-0.5 text-sm text-ink-soft tabular-nums">
        {time}
      </time>
    </li>
  );
}

function KindIcon({ kind }: { kind: ActivityKind }) {
  return (
    <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      {kind === "bookings" && (
        <>
          <rect x="3.5" y="4.5" width="13" height="12" rx="2" />
          <path d="M3.5 8.5h13M7 3v3M13 3v3" />
        </>
      )}
      {kind === "money" && (
        <>
          <rect x="2.5" y="5.5" width="15" height="9" rx="1.6" />
          <circle cx="10" cy="10" r="2" />
        </>
      )}
      {kind === "rooms" && <path d="M3.5 16.5V8l6.5-4.5L16.5 8v8.5M8 16.5v-4.5h4v4.5" />}
      {kind === "team" && (
        <>
          <circle cx="8" cy="7.5" r="2.6" />
          <path d="M3.5 16c.6-2.6 2.4-4 4.5-4s3.9 1.4 4.5 4M13 5.2a2.4 2.4 0 0 1 0 4.6M14.5 12.4c1.1.5 1.8 1.7 2 3.6" />
        </>
      )}
      {kind === "settings" && (
        <>
          <circle cx="10" cy="10" r="2.4" />
          <path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" />
        </>
      )}
    </svg>
  );
}
